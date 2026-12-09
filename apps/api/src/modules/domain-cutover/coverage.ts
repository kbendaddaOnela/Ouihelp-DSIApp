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
// Indépendamment, chaque adresse @onela.com est cherchée telle quelle dans l'annuaire Google
// (comptes, groupes, alias, alias de domaine) : c'est ce que Gmail acceptera une fois le MX
// basculé (champ mx). L'annuaire Google est chargé en entier (quelques pages), pas adresse par
// adresse : rapide, et sans risque de quota.
//
// Lecture seule partout. Les droits Graph ONELA manquants (Group.Read.All, OrgContact.Read.All)
// ne font pas échouer le contrôle : la source concernée est signalée en avertissement.
import type { DomainCoverage, DomainCoverageRow } from '@dsi-app/shared'
import { getMsToken, getOnelaToken, ouihelpCreds } from '../../integrations/microsoft/auth'
import { getGoogleAccessTokenForUser } from '../../integrations/google/directory'
import { fetchWithTimeout } from '../../lib/httpClient'

const GRAPH = 'https://graph.microsoft.com/v1.0'
const DOMAIN = 'onela.com'
const MIG_DOMAIN = `${process.env['TRANSITION_DOMAIN_PREFIX'] ?? 'mig'}.${DOMAIN}`
const SCOPE_DIRECTORY_GROUP = 'https://www.googleapis.com/auth/admin.directory.group'
const SCOPE_DIRECTORY_USER = 'https://www.googleapis.com/auth/admin.directory.user'

type SourceKind = DomainCoverageRow['sourceKind']
type AddressRole = 'principale' | 'secondaire' | 'upn'

interface DirectoryObject {
  id: string
  displayName?: string | null
  userPrincipalName?: string | null
  mail?: string | null
  proxyAddresses?: string[] | null
  accountEnabled?: boolean | null
}

const domainOf = (a: string) => a.slice(a.lastIndexOf('@') + 1).toLowerCase()
const localOf = (a: string) => a.slice(0, a.lastIndexOf('@')).toLowerCase()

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
  const domains = new Set([MIG_DOMAIN, DOMAIN])
  for (const o of objects) {
    const label = o.userPrincipalName ?? o.mail ?? o.displayName ?? o.id
    const addrs = [o.userPrincipalName, o.mail, ...(o.proxyAddresses ?? []).map((p) => p.replace(/^smtp:/i, ''))]
    for (const a of addrs) {
      if (!a || !a.includes('@') || !domains.has(domainOf(a))) continue
      if (!index.has(localOf(a))) index.set(localOf(a), label)
    }
  }
  return index
}

/** Premier objet Ouihelp qui porte la partie locale d'une des adresses ONELA. */
export function matchOuihelp(addresses: string[], index: Map<string, string>): string | null {
  for (const a of addresses) {
    const hit = index.get(localOf(a))
    if (hit) return hit
  }
  return null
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

// ── Annuaire Google : ce que Gmail acceptera ────────────────────────────────

export interface GoogleDirectoryEntry {
  /** Adresse principale du compte ou du groupe */
  email: string
  aliases?: string[] | null
  /** Adresses dans les domaines alias (gérées par Google) */
  nonEditableAliases?: string[] | null
  suspended?: boolean | null
}

export interface GoogleRecipient {
  target: string
  suspended: boolean
}

/** Index adresse (minuscules) → compte ou groupe Google qui la reçoit. */
export function buildGoogleIndex(entries: GoogleDirectoryEntry[]): Map<string, GoogleRecipient> {
  const index = new Map<string, GoogleRecipient>()
  for (const e of entries) {
    const target = e.email.toLowerCase()
    const value = { target, suspended: e.suspended === true }
    for (const a of [e.email, ...(e.aliases ?? []), ...(e.nonEditableAliases ?? [])]) {
      const key = a.trim().toLowerCase()
      // Un compte actif l'emporte sur un compte suspendu qui porterait la même adresse
      if (!index.has(key) || index.get(key)!.suspended) index.set(key, value)
    }
  }
  return index
}

/**
 * Acceptation par Gmail des adresses @onela.com d'un objet. Une adresse absente telle quelle mais
 * présente en @mig.onela.com n'est acceptée que si onela.com est un domaine alias de mig.onela.com
 * chez Google : « à confirmer ».
 */
export function evaluateMx(
  addresses: string[],
  index: Map<string, GoogleRecipient>
): Pick<DomainCoverageRow, 'mx' | 'mxTarget' | 'mxRefused'> {
  let target: string | null = null
  let toConfirm = false
  const refused: string[] = []
  for (const a of addresses) {
    const exact = index.get(a.toLowerCase())
    if (exact && !exact.suspended) {
      target ??= exact.target
      continue
    }
    const viaMig = index.get(`${localOf(a)}@${MIG_DOMAIN}`)
    if (!exact && viaMig && !viaMig.suspended) {
      target ??= viaMig.target
      toConfirm = true
      continue
    }
    refused.push(a)
  }
  return { mx: refused.length > 0 ? 'refusee' : toConfirm ? 'a-confirmer' : 'ok', mxTarget: target, mxRefused: refused }
}

async function listGoogle<T>(scope: string, url: string, key: 'users' | 'groups'): Promise<T[]> {
  const admin = process.env['GOOGLE_ADMIN_EMAIL']
  if (!admin) throw new Error('GOOGLE_ADMIN_EMAIL manquant')
  const token = await getGoogleAccessTokenForUser(admin, scope)
  const out: T[] = []
  let pageToken: string | undefined
  do {
    const u = new URL(url)
    if (pageToken) u.searchParams.set('pageToken', pageToken)
    const res = await fetchWithTimeout(u.toString(), { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) throw new Error(`Annuaire Google (${key}) : HTTP ${res.status} ${(await res.text()).slice(0, 200)}`)
    const body = (await res.json()) as Partial<Record<'users' | 'groups', T[]>> & { nextPageToken?: string }
    out.push(...(body[key] ?? []))
    pageToken = body.nextPageToken
  } while (pageToken)
  return out
}

/** Tous les comptes et groupes Google du client, avec leurs alias. */
async function loadGoogleDirectory(): Promise<GoogleDirectoryEntry[]> {
  const base = 'https://admin.googleapis.com/admin/directory/v1'
  const [users, groups] = await Promise.all([
    listGoogle<{ primaryEmail: string; aliases?: string[]; nonEditableAliases?: string[]; suspended?: boolean }>(
      SCOPE_DIRECTORY_USER,
      `${base}/users?customer=my_customer&maxResults=500&fields=nextPageToken,users(primaryEmail,aliases,nonEditableAliases,suspended)`,
      'users'
    ),
    listGoogle<GoogleDirectoryEntry>(
      SCOPE_DIRECTORY_GROUP,
      `${base}/groups?customer=my_customer&maxResults=200&fields=nextPageToken,groups(email,aliases,nonEditableAliases)`,
      'groups'
    ),
  ])
  return [...users.map((u) => ({ ...u, email: u.primaryEmail })), ...groups]
}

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

  const [ouihelpObjects, googleEntries] = await Promise.all([loadOuihelpObjects(warnings), loadGoogleDirectory()])
  const index = buildOuihelpIndex(ouihelpObjects)
  const googleIndex = buildGoogleIndex(googleEntries)

  const pending: Array<Omit<DomainCoverageRow, 'status' | 'target' | 'detail' | 'mx' | 'mxTarget' | 'mxRefused'>> = []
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

  const rows: DomainCoverageRow[] = pending.map((p): DomainCoverageRow => {
    const mx = evaluateMx(p.addresses, googleIndex)
    const entra = matchOuihelp(p.addresses, index)
    if (entra) return { ...p, ...mx, status: 'entra', target: entra, detail: null }
    if (mx.mxTarget) return { ...p, ...mx, status: 'google', target: mx.mxTarget, detail: null }
    return { ...p, ...mx, status: 'manquante', target: null, detail: null }
  })

  const mxOk = rows.filter((r) => r.mx === 'ok').length
  if (rows.length > 0 && mxOk === 0) {
    warnings.push(
      'Aucune adresse @onela.com n’existe telle quelle chez Google : onela.com ne semble pas encore déclaré dans la console Google (domaine alias ou secondaire). Ne pas basculer le MX.'
    )
  } else if (rows.some((r) => r.mx === 'a-confirmer')) {
    warnings.push(
      'Certaines adresses n’existent chez Google qu’en @mig.onela.com : elles ne seront acceptées que si onela.com est domaine alias de mig.onela.com (console Google → Domaines).'
    )
  }

  // Ce que Gmail refusera d'abord, puis les manquants Entra, puis le reste
  const rank = (r: DomainCoverageRow) =>
    (r.mx === 'refusee' ? 0 : r.mx === 'a-confirmer' ? 2 : 4) + (r.status === 'manquante' || r.status === 'erreur' ? 0 : 1)
  rows.sort((a, b) => rank(a) - rank(b) || a.addresses[0]!.localeCompare(b.addresses[0]!))

  const totals = {
    total: rows.length,
    entra: 0,
    google: 0,
    manquante: 0,
    erreur: 0,
    addresses: 0,
    mxOk,
    mxToConfirm: rows.filter((r) => r.mx === 'a-confirmer').length,
    mxRefused: rows.filter((r) => r.mx === 'refusee').length,
  }
  for (const r of rows) {
    totals[r.status]++
    totals.addresses += r.addresses.length
  }
  return { generatedAt: new Date().toISOString(), totals, warnings: [...new Set(warnings)], rows }
}
