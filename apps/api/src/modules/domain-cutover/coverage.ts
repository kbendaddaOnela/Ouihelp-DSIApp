// Module « Bascule onela.com » : contrôle de couverture avant de passer le MX sur Google.
//
// Une fois le MX d'onela.com pointé sur Google, une adresse @onela.com qui n'existe pas chez
// Google est rejetée à l'expéditeur. Google est alimenté par le SCIM depuis Entra Ouihelp : un
// collaborateur ONELA y existe en prenom.nom@mig.onela.com, et passera en prenom.nom@onela.com
// quand le domaine sera déclaré chez Ouihelp. Le contrôle se fait donc PAR OBJET ONELA :
//
//   1. Entra Ouihelp : une de ses adresses @onela.com (pnom ou prenom.nom) existe-t-elle en
//      <même partie locale>@mig.onela.com (ou déjà @onela.com) sur un utilisateur ou un groupe ?
//   2. Sinon Google : une de ses adresses y existe-t-elle (compte, alias ou groupe) ? C'est le cas
//      des BAL partagées et des listes, migrées en groupes Google hors SCIM.
//   3. Sinon : manquant.
//
// Indépendamment, on vérifie que l'objet a un compte Google (champ mx) : une de ses adresses
// @onela.com existe chez Google, telle quelle ou en @mig.onela.com. L'annuaire Google est chargé
// en entier (quelques pages), pas adresse par adresse : rapide, et sans risque de quota.
//
// Listes de diffusion : le module « Migration des listes de diffusion » pose les adresses
// @onela.com en alias des groupes Google (groupe dynamique Ouihelp synchronisé, ou groupe créé).
// Le contrôle relit les alias que ce module vient de poser (la liste Google met plusieurs minutes
// à les montrer), et pour un groupe ONELA encore refusé, cherche le groupe Google qui lui
// correspond (groupe dynamique de la table, même partie locale, même nom) : la liste est alors
// couverte et son compte Google existe ; la ligne signale l'alias encore à poser.
//
// Comptes ONELA de salariés Ouihelp : certains collaborateurs Ouihelp ont un compte ONELA, créé
// pour leur donner accès à SharePoint ou à Ximi. Un objet ONELA manquant dont la partie locale ou
// le nom se retrouve dans Entra Ouihelp sur un autre domaine que mig.onela.com est « mis de côté » :
// il sera supprimé, il ne compte ni dans les manquants ni dans les refus Gmail.
//
// Alias : une adresse refusée d'un objet dont le compte ou groupe Google est connu peut y être
// posée en alias (fixCoverageAliases, simulation puis exécution). C'est la seule écriture du
// contrôle ; le reste est en lecture seule. Les droits Graph ONELA manquants (Group.Read.All, OrgContact.Read.All)
// ne font pas échouer le contrôle : la source concernée est signalée en avertissement.
import type {
  DomainCoverage,
  DomainCoverageAliasAction,
  DomainCoverageAliasResult,
  DomainCoverageRow,
} from '@dsi-app/shared'
import { getMsToken, getOnelaToken, ouihelpCreds } from '../../integrations/microsoft/auth'
import { addGoogleAlias } from '../../integrations/google/directory'
import { addGroupAlias, listAllGoogleGroups, listAllGoogleUsers } from '../../integrations/google/groups'
import { mapLimit } from '../../lib/mapLimit'
import { fetchWithTimeout } from '../../lib/httpClient'
import { DL_DYNAMIC_GROUPS } from '../distribution-lists/dynamicGroups'
import {
  applyPendingChanges,
  buildGoogleIndex as buildListIndex,
  normalizeName,
  type GoogleIndex as ListIndex,
} from '../distribution-lists/matching'
import { pendingGoogleChanges } from '../distribution-lists/service'

const GRAPH = 'https://graph.microsoft.com/v1.0'
const DOMAIN = 'onela.com'
const MIG_DOMAIN = `${process.env['TRANSITION_DOMAIN_PREFIX'] ?? 'mig'}.${DOMAIN}`

type SourceKind = DomainCoverageRow['sourceKind']
type AddressRole = 'principale' | 'secondaire' | 'upn'

interface DirectoryObject {
  id: string
  displayName?: string | null
  userPrincipalName?: string | null
  mail?: string | null
  proxyAddresses?: string[] | null
  accountEnabled?: boolean | null
  userType?: string | null
}

const domainOf = (a: string) => a.slice(a.lastIndexOf('@') + 1).toLowerCase()
const localOf = (a: string) => a.slice(0, a.lastIndexOf('@')).toLowerCase()
/**
 * Clé de rapprochement tolérante : partie locale sans accents ni séparateurs. ONELA écrit
 * mahamat.lamine.ahmed, Ouihelp mahamat-lamine.ahmed : même personne, même clé.
 */
export const looseKey = (a: string) =>
  '~' +
  localOf(a)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '')

/**
 * Clé de nom complet, ordre des mots ignoré (« Grace KOLOKO » = « KOLOKO Grace »). Dernier recours
 * quand aucune adresse ne correspond : ONELA gkoloko@, Google grace.koloko@. Null si moins de
 * deux mots (un nom seul rapprocherait n'importe qui).
 */
export function nameKey(name: string | null | undefined): string | null {
  if (!name) return null
  const words = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  return words.length < 2 ? null : `=${words.sort().join(' ')}`
}

/** Ajoute une clé à un index ; deux valeurs différentes sur la même clé la rendent ambiguë (retirée). */
function setUnique<T>(index: Map<string, T>, ambiguous: Set<string>, key: string, value: T, same: (a: T, b: T) => boolean): void {
  if (ambiguous.has(key)) return
  const prev = index.get(key)
  if (prev === undefined) index.set(key, value)
  else if (!same(prev, value)) {
    ambiguous.add(key)
    index.delete(key)
  }
}

/** L'adresse est-elle exactement sur onela.com (pas mig.onela.com, pas un autre domaine) ? */
export function isOnelaComAddress(address: string): boolean {
  const at = address.lastIndexOf('@')
  return at > 0 && domainOf(address) === DOMAIN
}

/**
 * Adresses @onela.com d'un objet, avec leur rôle. `SMTP:` en majuscules = adresse principale
 * Exchange, `smtp:` = secondaire ; les autres types (X500, SIP, SPO…) sont ignorés.
 */
export function onelaComAddressesOf(
  o: Pick<DirectoryObject, 'mail' | 'proxyAddresses' | 'userPrincipalName'>
): Array<{ address: string; role: AddressRole }> {
  const out = new Map<string, AddressRole>()
  for (const p of o.proxyAddresses ?? []) {
    const m = /^(smtp):(.+)$/i.exec(p)
    if (!m) continue
    const address = m[2]!.trim().toLowerCase()
    if (!isOnelaComAddress(address)) continue
    const role = m[1] === 'SMTP' ? 'principale' : 'secondaire'
    if (out.get(address) !== 'principale') out.set(address, role)
  }
  const mail = o.mail?.trim().toLowerCase()
  if (mail && isOnelaComAddress(mail) && !out.has(mail)) out.set(mail, 'principale')
  const upn = o.userPrincipalName?.trim().toLowerCase()
  if (upn && isOnelaComAddress(upn) && !out.has(upn)) out.set(upn, 'upn')
  // Principale d'abord
  return [...out]
    .map(([address, role]) => ({ address, role }))
    .sort((a, b) => Number(a.role !== 'principale') - Number(b.role !== 'principale'))
}

/**
 * Index Entra Ouihelp : partie locale → objet qui porte <locale>@mig.onela.com ou @onela.com
 * (UPN, mail ou adresse secondaire).
 */
export function buildOuihelpIndex(objects: DirectoryObject[]): Map<string, string> {
  const index = new Map<string, string>()
  const ambiguous = new Set<string>()
  const domains = new Set([MIG_DOMAIN, DOMAIN])
  for (const o of objects) {
    const label = o.userPrincipalName ?? o.mail ?? o.displayName ?? o.id
    const addrs = [o.userPrincipalName, o.mail, ...(o.proxyAddresses ?? []).map((p) => p.replace(/^smtp:/i, ''))]
    for (const a of addrs) {
      if (!a || !a.includes('@') || !domains.has(domainOf(a))) continue
      if (!index.has(localOf(a))) index.set(localOf(a), label)
      // Clé tolérante : deux objets différents sur la même clé → ambiguë, ignorée
      setUnique(index, ambiguous, looseKey(a), label, (x, y) => x === y)
    }
    // Nom complet, utilisateurs seulement (les groupes ont leur propre rapprochement)
    const nk = o.userPrincipalName ? nameKey(o.displayName) : null
    if (nk) setUnique(index, ambiguous, nk, label, (x, y) => x === y)
  }
  return index
}

/** Premier objet Ouihelp qui porte la partie locale d'une des adresses ONELA (exacte, sinon tolérante), sinon même nom (utilisateurs). */
export function matchOuihelp(addresses: string[], index: Map<string, string>, name?: string | null): string | null {
  for (const key of [localOf, looseKey]) {
    for (const a of addresses) {
      const hit = index.get(key(a))
      if (hit) return hit
    }
  }
  const nk = nameKey(name)
  return (nk && index.get(nk)) || null
}

async function listAll(token: string, path: string, headers?: Record<string, string>): Promise<DirectoryObject[]> {
  const out: DirectoryObject[] = []
  let url: string | null = `${GRAPH}${path}`
  while (url) {
    const res = await fetchWithTimeout(url, { headers: { Authorization: `Bearer ${token}`, ...headers } })
    if (!res.ok) throw new Error(`Graph ${path.split('?')[0]} : HTTP ${res.status} ${(await res.text()).slice(0, 200)}`)
    const body = (await res.json()) as { value: DirectoryObject[]; '@odata.nextLink'?: string }
    out.push(...body.value)
    url = body['@odata.nextLink'] ?? null
  }
  return out
}

/** Utilisateurs et groupes Ouihelp sur mig.onela.com ou onela.com (requêtes avancées Graph). */
async function loadOuihelpObjects(warnings: string[]): Promise<DirectoryObject[]> {
  const { tid, cid, sec } = ouihelpCreds()
  const token = await getMsToken(tid, cid, sec)
  const eventual = { ConsistencyLevel: 'eventual' }
  const select = 'id,displayName,userPrincipalName,mail,proxyAddresses'
  const queries: string[] = []
  for (const d of [MIG_DOMAIN, DOMAIN]) {
    queries.push(`/users?$select=${select}&$count=true&$top=999&$filter=endswith(userPrincipalName,'@${d}')`)
    queries.push(`/users?$select=${select}&$count=true&$top=999&$filter=endswith(mail,'@${d}')`)
    queries.push(`/groups?$select=id,displayName,mail,proxyAddresses&$count=true&$top=999&$filter=endswith(mail,'@${d}')`)
  }
  const results = await Promise.all(
    queries.map((q) =>
      listAll(token, q, eventual).catch((err: unknown) => {
        // Les utilisateurs sont indispensables ; les groupes (Group.Read.All) seulement utiles
        if (q.startsWith('/users')) throw err
        warnings.push(`Groupes Ouihelp non lus : ${err instanceof Error ? err.message : String(err)}`)
        return [] as DirectoryObject[]
      })
    )
  )
  return results.flat()
}

// ── Salariés Ouihelp qui ont aussi un compte ONELA ──────────────────────────

export interface OuihelpStaffIndex {
  /** Partie locale → adresse Ouihelp (hors mig.onela.com / onela.com) */
  byLocal: Map<string, string>
  /** Nom normalisé → adresse Ouihelp */
  byName: Map<string, string>
}

/** Index des comptes Ouihelp membres (pas invités) sur un autre domaine que mig.onela.com / onela.com. */
export function buildOuihelpStaffIndex(users: DirectoryObject[]): OuihelpStaffIndex {
  const index: OuihelpStaffIndex = { byLocal: new Map(), byName: new Map() }
  const ignored = new Set([MIG_DOMAIN, DOMAIN])
  for (const u of users) {
    if (u.userType && u.userType !== 'Member') continue
    const addrs = [u.mail, u.userPrincipalName]
      .filter((a): a is string => !!a && a.includes('@') && !a.includes('#EXT#'))
      .map((a) => a.toLowerCase())
    const foreign = addrs.filter((a) => !ignored.has(domainOf(a)) && !domainOf(a).endsWith('.onmicrosoft.com'))
    if (foreign.length === 0 || addrs.some((a) => ignored.has(domainOf(a)))) continue
    const label = foreign[0]!
    for (const a of foreign) if (!index.byLocal.has(localOf(a))) index.byLocal.set(localOf(a), label)
    const name = u.displayName ? normalizeName(u.displayName) : ''
    if (name && !index.byName.has(name)) index.byName.set(name, label)
  }
  return index
}

/** Compte Ouihelp d'un objet ONELA : même partie locale qu'une de ses adresses, sinon même nom. */
export function matchOuihelpStaff(row: { sourceName: string; addresses: string[] }, index: OuihelpStaffIndex): string | null {
  for (const a of row.addresses) {
    const hit = index.byLocal.get(localOf(a))
    if (hit) return hit
  }
  return index.byName.get(normalizeName(row.sourceName)) ?? null
}

async function loadOuihelpStaff(warnings: string[]): Promise<OuihelpStaffIndex> {
  try {
    const { tid, cid, sec } = ouihelpCreds()
    const token = await getMsToken(tid, cid, sec)
    const users = await listAll(token, '/users?$select=id,displayName,userPrincipalName,mail,userType&$top=999')
    return buildOuihelpStaffIndex(users)
  } catch (err) {
    warnings.push(`Comptes Ouihelp non lus (mise de côté impossible) : ${err instanceof Error ? err.message : String(err)}`)
    return { byLocal: new Map(), byName: new Map() }
  }
}

// ── Annuaire Google : ce que Gmail acceptera ────────────────────────────────

export interface GoogleDirectoryEntry {
  /** Adresse principale du compte ou du groupe */
  email: string
  aliases?: string[] | null
  /** Adresses dans les domaines alias (gérées par Google) */
  nonEditableAliases?: string[] | null
  suspended?: boolean | null
  kind?: 'user' | 'group'
  /** Nom complet (comptes utilisateurs) */
  fullName?: string | null
}

export interface GoogleRecipient {
  target: string
  suspended: boolean
  kind: 'user' | 'group'
}

/** Index adresse (minuscules) → compte ou groupe Google qui la reçoit. */
export function buildGoogleIndex(entries: GoogleDirectoryEntry[]): Map<string, GoogleRecipient> {
  const index = new Map<string, GoogleRecipient>()
  for (const e of entries) {
    const target = e.email.toLowerCase()
    const value: GoogleRecipient = { target, suspended: e.suspended === true, kind: e.kind ?? 'user' }
    for (const a of [e.email, ...(e.aliases ?? []), ...(e.nonEditableAliases ?? [])]) {
      const key = a.trim().toLowerCase()
      // Un compte actif l'emporte sur un compte suspendu qui porterait la même adresse
      if (!index.has(key) || index.get(key)!.suspended) index.set(key, value)
    }
  }
  // Clés tolérantes (onela.com et mig.onela.com) : un compte actif l'emporte sur un suspendu,
  // deux comptes actifs différents rendent la clé ambiguë (ignorée)
  const ambiguous = new Set<string>()
  for (const e of entries) {
    const target = e.email.toLowerCase()
    const suspended = e.suspended === true
    for (const a of [e.email, ...(e.aliases ?? []), ...(e.nonEditableAliases ?? [])]) {
      if (domainOf(a) !== DOMAIN && domainOf(a) !== MIG_DOMAIN) continue
      const k = looseKey(a)
      if (ambiguous.has(k)) continue
      const prev = index.get(k)
      if (!prev || (prev.suspended && !suspended)) index.set(k, { target, suspended, kind: e.kind ?? 'user' })
      else if (prev.target !== target && !prev.suspended && !suspended) {
        ambiguous.add(k)
        index.delete(k)
      }
    }
    const nk = e.kind !== 'group' ? nameKey(e.fullName) : null
    if (nk && !suspended) setUnique(index, ambiguous, nk, { target, suspended, kind: 'user' }, (x, y) => x.target === y.target)
  }
  return index
}

/**
 * Compte Google de l'objet : une de ses adresses @onela.com existe chez Google (compte, alias ou
 * groupe actif), telle quelle, en @mig.onela.com, ou à tirets et points près ; sinon un compte
 * Google actif au même nom (utilisateurs). Seule l'existence compte : depuis la bascule,
 * le SCIM pousse prenom.nom@onela.com et les anciennes adresses pnom@onela.com sont prises en
 * charge par une règle de routage Google, pas par des alias. `mxRefused` ne liste les adresses
 * que si aucun compte n'est trouvé.
 */
export function evaluateMx(
  addresses: string[],
  index: Map<string, GoogleRecipient>,
  name?: string | null
): Pick<DomainCoverageRow, 'mx' | 'mxTarget' | 'mxRefused'> {
  for (const keyOf of [(a: string) => a.toLowerCase(), (a: string) => `${localOf(a)}@${MIG_DOMAIN}`, looseKey]) {
    for (const a of addresses) {
      const hit = index.get(keyOf(a))
      if (hit && !hit.suspended) return { mx: 'ok', mxTarget: hit.target, mxRefused: [] }
    }
  }
  const nk = nameKey(name)
  const byName = nk ? index.get(nk) : undefined
  if (byName && !byName.suspended) return { mx: 'ok', mxTarget: byName.target, mxRefused: [] }
  return { mx: 'refusee', mxTarget: null, mxRefused: [...addresses] }
}

/**
 * Groupe Google d'une liste ONELA dont une adresse est refusée : groupe dynamique Ouihelp de la
 * table (synchronisé par SCIM), sinon même partie locale, sinon même nom. Null si rien ou ambigu.
 */
export function findListGroup(
  row: { sourceName: string; addresses: string[] },
  index: ListIndex
): { email: string; matchedBy: 'groupe-dynamique' | 'partie-locale' | 'nom' } | null {
  const unique = (entries: ListIndex['groups'] | undefined) => (entries?.length === 1 ? entries[0]!.email : null)
  const dyn = DL_DYNAMIC_GROUPS.find((m) => row.addresses.includes(m.listEmail.toLowerCase()))
  if (dyn) {
    const email = unique(index.groupsByName.get(normalizeName(dyn.ouihelpGroup)))
    if (email) return { email, matchedBy: 'groupe-dynamique' }
  }
  for (const a of row.addresses) {
    const email = unique(index.groupsByLocalPart.get(localOf(a)))
    if (email) return { email, matchedBy: 'partie-locale' }
  }
  const email = unique(index.groupsByName.get(normalizeName(row.sourceName)))
  return email ? { email, matchedBy: 'nom' } : null
}

const MATCHED_BY: Record<NonNullable<ReturnType<typeof findListGroup>>['matchedBy'], string> = {
  'groupe-dynamique': 'groupe dynamique Ouihelp',
  'partie-locale': 'même partie locale',
  nom: 'même nom',
}

/** Tous les comptes et groupes Google du client, avec leurs alias et ceux posés à l'instant par l'app. */
async function loadGoogleDirectory(): Promise<{ entries: GoogleDirectoryEntry[]; lists: ListIndex }> {
  const [users, rawGroups] = await Promise.all([listAllGoogleUsers(), listAllGoogleGroups()])
  const groups = applyPendingChanges(rawGroups, pendingGoogleChanges())
  return {
    entries: [
      ...users.map((u) => ({ ...u, email: u.primaryEmail, kind: 'user' as const, fullName: u.name?.fullName ?? null })),
      ...groups.map((g) => ({ ...g, kind: 'group' as const })),
    ],
    lists: buildListIndex(users, groups),
  }
}

// Alias posés par le contrôle, réappliqués 30 min : la liste Google met plusieurs minutes à les montrer.
const PENDING_TTL_MS = 30 * 60_000
const pendingAliases = new Map<string, { recipient: GoogleRecipient; at: number }>()

function applyPendingAliases(index: Map<string, GoogleRecipient>): void {
  const now = Date.now()
  for (const [address, p] of pendingAliases) {
    if (now - p.at > PENDING_TTL_MS) pendingAliases.delete(address)
    else if (!index.get(address) || index.get(address)!.suspended) index.set(address, p.recipient)
  }
}

/**
 * Compte ou groupe Google qui peut recevoir les adresses refusées d'une ligne : celui qui accepte
 * déjà une de ses adresses, sinon son compte Ouihelp (synchronisé chez Google par SCIM), sinon le
 * groupe Google retrouvé pour une liste.
 */
export function aliasTargetOf(
  row: Pick<DomainCoverageRow, 'status' | 'target' | 'mxTarget' | 'mxRefused'>,
  index: Map<string, GoogleRecipient>
): string | null {
  if (row.mxRefused.length === 0 || row.status === 'mis-de-cote') return null
  for (const candidate of [row.mxTarget, row.status === 'entra' || row.status === 'google' ? row.target : null]) {
    if (!candidate) continue
    const hit = index.get(candidate.toLowerCase())
    if (hit && !hit.suspended && hit.target === candidate.toLowerCase()) return hit.target
  }
  return null
}

/** Alias à poser pour les lignes dont la cible Google est connue. */
export function planAliasFixes(rows: DomainCoverageRow[], index: Map<string, GoogleRecipient>): DomainCoverageAliasAction[] {
  const actions: DomainCoverageAliasAction[] = []
  for (const r of rows) {
    if (!r.aliasTarget) continue
    const target = index.get(r.aliasTarget)
    if (!target) continue
    for (const address of r.mxRefused) {
      const holder = index.get(address)
      const base = { address, target: target.target, targetKind: target.kind, sourceName: r.sourceName }
      if (holder && holder.target !== target.target) {
        actions.push({
          ...base,
          status: 'ignoree',
          detail: `Déjà portée par ${holder.kind === 'group' ? 'le groupe' : 'le compte'} ${holder.target}${holder.suspended ? ' (suspendu)' : ''} : une adresse ne peut être qu'à un seul objet Google.`,
        })
      } else {
        actions.push({ ...base, status: 'a-poser', detail: null })
      }
    }
  }
  return actions
}

// Dernier contrôle, pour que la pose d'alias s'appuie sur ce que l'utilisateur vient de voir
const LAST_RUN_TTL_MS = 15 * 60_000
let lastRun: { coverage: DomainCoverage; index: Map<string, GoogleRecipient>; at: number } | null = null

/** Contrôle complet, un résultat par objet ONELA qui porte au moins une adresse @onela.com. */
export async function computeCoverage(): Promise<DomainCoverage> {
  const onelaToken = await getOnelaToken()
  const warnings: string[] = []
  const sources: Array<{ kind: SourceKind; path: string; label: string }> = [
    {
      kind: 'user',
      label: 'utilisateurs et BAL',
      path: '/users?$select=id,displayName,userPrincipalName,mail,proxyAddresses,accountEnabled&$top=999',
    },
    { kind: 'group', label: 'groupes (Group.Read.All)', path: '/groups?$select=id,displayName,mail,proxyAddresses&$top=999' },
    {
      kind: 'contact',
      label: 'contacts de messagerie (OrgContact.Read.All)',
      path: '/contacts?$select=id,displayName,mail,proxyAddresses&$top=999',
    },
  ]

  const [ouihelpObjects, google, staff] = await Promise.all([
    loadOuihelpObjects(warnings),
    loadGoogleDirectory(),
    loadOuihelpStaff(warnings),
  ])
  const index = buildOuihelpIndex(ouihelpObjects)
  const googleIndex = buildGoogleIndex(google.entries)
  applyPendingAliases(googleIndex)

  const pending: Array<
    Omit<DomainCoverageRow, 'status' | 'target' | 'detail' | 'mx' | 'mxTarget' | 'mxRefused' | 'aliasTarget'>
  > = []
  const seen = new Set<string>()
  for (const s of sources) {
    let objects: DirectoryObject[]
    try {
      objects = await listAll(onelaToken, s.path)
    } catch (err) {
      // Les utilisateurs sont indispensables : sans eux le contrôle ne dit rien
      if (s.kind === 'user') throw err
      warnings.push(`${s.label} non lus : ${err instanceof Error ? err.message : String(err)}`)
      continue
    }
    for (const o of objects) {
      const addrs = onelaComAddressesOf(o)
        .map((a) => a.address)
        .filter((a) => !seen.has(a))
      if (addrs.length === 0) continue
      addrs.forEach((a) => seen.add(a))
      pending.push({
        sourceKind: s.kind,
        sourceName: o.displayName ?? o.mail ?? o.id,
        sourceUpn: o.userPrincipalName ?? null,
        sourceEnabled: s.kind === 'user' ? (o.accountEnabled ?? null) : null,
        addresses: addrs,
      })
    }
  }

  const classify = (p: (typeof pending)[number]): Omit<DomainCoverageRow, 'aliasTarget'> => {
    // Nom : utilisateurs seulement (un groupe ONELA et un compte Google homonymes ne sont pas le même objet)
    const name = p.sourceKind === 'user' ? p.sourceName : null
    const mx = evaluateMx(p.addresses, googleIndex, name)
    const entra = matchOuihelp(p.addresses, index, name)
    if (entra) return { ...p, ...mx, status: 'entra', target: entra, detail: null }
    if (mx.mx === 'refusee' && p.sourceKind === 'group') {
      const list = findListGroup(p, google.lists)
      if (list) {
        return {
          ...p,
          mx: 'ok',
          mxTarget: list.email,
          mxRefused: [],
          status: 'google',
          target: list.email,
          detail: `Groupe Google trouvé (${MATCHED_BY[list.matchedBy]}), sans l’adresse @onela.com en alias : à poser dans « Migration listes de diffusion ».`,
        }
      }
    }
    if (mx.mxTarget) return { ...p, ...mx, status: 'google', target: mx.mxTarget, detail: null }
    const ouihelp = p.sourceKind === 'user' ? matchOuihelpStaff(p, staff) : null
    if (ouihelp) {
      return {
        ...p,
        ...mx,
        status: 'mis-de-cote',
        target: ouihelp,
        detail: 'Compte ONELA d’un salarié Ouihelp (accès SharePoint / Ximi) : à supprimer, hors décompte.',
      }
    }
    return { ...p, ...mx, status: 'manquante', target: null, detail: null }
  }
  const rows: DomainCoverageRow[] = pending.map((p) => {
    const row = classify(p)
    return { ...row, aliasTarget: aliasTargetOf(row, googleIndex) }
  })
  const counted = rows.filter((r) => r.status !== 'mis-de-cote')

  const mxOk = counted.filter((r) => r.mx === 'ok').length
  if (counted.length > 0 && mxOk === 0) {
    warnings.push('Aucun objet ONELA n’a de compte Google : annuaire Google mal lu ou onela.com absent de la console Google.')
  }

  // Sans compte Google d'abord, puis les manquants Entra, puis le reste
  const rank = (r: DomainCoverageRow) =>
    r.status === 'mis-de-cote'
      ? 10
      : (r.mx === 'refusee' ? 0 : 4) + (r.status === 'manquante' || r.status === 'erreur' ? 0 : 1)
  rows.sort((a, b) => rank(a) - rank(b) || a.addresses[0]!.localeCompare(b.addresses[0]!))

  const totals = {
    total: rows.length,
    entra: 0,
    google: 0,
    manquante: 0,
    erreur: 0,
    addresses: 0,
    mxOk,
    mxToConfirm: counted.filter((r) => r.mx === 'a-confirmer').length,
    mxRefused: counted.filter((r) => r.mx === 'refusee').length,
    misDeCote: 0,
    aliasFixable: planAliasFixes(rows, googleIndex).filter((a) => a.status === 'a-poser').length,
  }
  for (const r of rows) {
    if (r.status === 'mis-de-cote') totals.misDeCote++
    else totals[r.status]++
    totals.addresses += r.addresses.length
  }
  const coverage = { generatedAt: new Date().toISOString(), totals, warnings: [...new Set(warnings)], rows }
  lastRun = { coverage, index: googleIndex, at: Date.now() }
  return coverage
}

/**
 * Pose en alias Google les adresses refusées dont la cible est connue. Plan calculé sur le dernier
 * contrôle (moins de 15 min), sinon sur un contrôle relancé. `dryRun` : plan seul, rien n'est écrit.
 */
export async function fixCoverageAliases(dryRun: boolean, by: string): Promise<DomainCoverageAliasResult> {
  if (!lastRun || Date.now() - lastRun.at > LAST_RUN_TTL_MS) await computeCoverage()
  const run = lastRun!
  const actions = planAliasFixes(run.coverage.rows, run.index)
  if (!dryRun) {
    await mapLimit(
      actions.filter((a) => a.status === 'a-poser'),
      4,
      async (a) => {
        try {
          if (a.targetKind === 'group') {
            const res = await addGroupAlias(a.target, a.address)
            a.status = res.added ? 'posee' : 'deja-presente'
          } else {
            await addGoogleAlias(a.target, a.address)
            a.status = 'posee'
          }
          const recipient: GoogleRecipient = { target: a.target, suspended: false, kind: a.targetKind }
          pendingAliases.set(a.address, { recipient, at: Date.now() })
          run.index.set(a.address, recipient)
          console.log(`[domain-cutover] alias ${a.address} → ${a.target} (${a.status}) par ${by}`)
        } catch (err) {
          a.status = 'erreur'
          a.detail = err instanceof Error ? err.message : String(err)
          console.error(`[domain-cutover] alias ${a.address} → ${a.target} en erreur (${by})`, err)
        }
      }
    )
  }
  return { dryRun, coverageAt: run.coverage.generatedAt, actions }
}
