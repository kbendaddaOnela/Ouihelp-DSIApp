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
// Lecture seule partout. Les droits Graph ONELA manquants (Group.Read.All, OrgContact.Read.All)
// ne font pas échouer le contrôle : la source concernée est signalée en avertissement.
import type { DomainCoverage, DomainCoverageRow } from '@dsi-app/shared'
import { getMsToken, getOnelaToken, ouihelpCreds } from '../../integrations/microsoft/auth'
import { getGoogleAccessTokenForUser } from '../../integrations/google/directory'
import { getGoogleUser } from '../../integrations/google/users'
import { fetchWithTimeout } from '../../lib/httpClient'
import { mapLimit } from '../../lib/mapLimit'

const GRAPH = 'https://graph.microsoft.com/v1.0'
const DOMAIN = 'onela.com'
const MIG_DOMAIN = `${process.env['TRANSITION_DOMAIN_PREFIX'] ?? 'mig'}.${DOMAIN}`
const SCOPE_DIRECTORY_GROUP = 'https://www.googleapis.com/auth/admin.directory.group'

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

async function googleGroupEmail(address: string): Promise<string | null> {
  const admin = process.env['GOOGLE_ADMIN_EMAIL']
  if (!admin) throw new Error('GOOGLE_ADMIN_EMAIL manquant')
  const token = await getGoogleAccessTokenForUser(admin, SCOPE_DIRECTORY_GROUP)
  const res = await fetchWithTimeout(
    `https://admin.googleapis.com/admin/directory/v1/groups/${encodeURIComponent(address)}`,
    { headers: { Authorization: `Bearer ${token}` } }
  )
  // 404 : pas de groupe. 403 / 400 : l'adresse appartient à un compte, pas à un groupe.
  if (res.status === 404 || res.status === 403 || res.status === 400) return null
  if (!res.ok) throw new Error(`Google groupe ${address} : HTTP ${res.status}`)
  return ((await res.json()) as { email: string }).email.toLowerCase()
}

/**
 * Google : compte, alias ou groupe. Les API utilisateur répondent 400 « Type not supported:
 * userKey » quand l'adresse est celle d'un GROUPE : ce n'est pas une erreur, on passe aux groupes.
 */
async function lookupGoogle(address: string): Promise<string | null> {
  try {
    const user = await getGoogleUser(address)
    if (user) return user.primaryEmail.toLowerCase()
  } catch (err) {
    if (!/Type not supported|\(400\)/i.test(err instanceof Error ? err.message : String(err))) throw err
  }
  return googleGroupEmail(address)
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

  const index = buildOuihelpIndex(await loadOuihelpObjects(warnings))

  const pending: Array<Omit<DomainCoverageRow, 'status' | 'target' | 'detail'>> = []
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

  const rows: DomainCoverageRow[] = await mapLimit(pending, 8, async (p): Promise<DomainCoverageRow> => {
    const entra = matchOuihelp(p.addresses, index)
    if (entra) return { ...p, status: 'entra', target: entra, detail: null }
    try {
      for (const a of p.addresses) {
        const g = await lookupGoogle(a)
        if (g) return { ...p, status: 'google', target: g, detail: a === p.addresses[0] ? null : `via ${a}` }
      }
      return { ...p, status: 'manquante', target: null, detail: null }
    } catch (err) {
      return { ...p, status: 'erreur', target: null, detail: err instanceof Error ? err.message.slice(0, 200) : String(err) }
    }
  })

  // Manquants d'abord (ce qu'il faut traiter), puis erreurs, puis le reste
  const rank: Record<DomainCoverageRow['status'], number> = { manquante: 0, erreur: 1, google: 2, entra: 2 }
  rows.sort((a, b) => rank[a.status] - rank[b.status] || a.addresses[0]!.localeCompare(b.addresses[0]!))

  const totals = { total: rows.length, entra: 0, google: 0, manquante: 0, erreur: 0, addresses: 0 }
  for (const r of rows) {
    totals[r.status]++
    totals.addresses += r.addresses.length
  }
  return { generatedAt: new Date().toISOString(), totals, warnings: [...new Set(warnings)], rows }
}
