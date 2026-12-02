// Module « Bascule onela.com » : contrôle de couverture avant de passer le MX sur Google.
//
// Une fois le MX d'onela.com pointé sur Google, toute adresse @onela.com qui n'existe pas chez
// Google (compte, alias ou groupe) est rejetée à l'expéditeur. Ce contrôle lit TOUTES les adresses
// @onela.com du tenant ONELA (utilisateurs et BAL — les BAL partagées et les MailUsers sont des
// objets utilisateur dans Graph —, groupes, contacts de messagerie, y compris les adresses
// secondaires des proxyAddresses) et cherche chacune chez Google.
//
// Lecture seule des deux côtés. Les droits Graph manquants (Group.Read.All, OrgContact.Read.All)
// ne font pas échouer le contrôle : la source concernée est signalée en avertissement.
import type { DomainCoverage, DomainCoverageRow } from '@dsi-app/shared'
import { getOnelaToken } from '../../integrations/microsoft/auth'
import { getGoogleAccessTokenForUser } from '../../integrations/google/directory'
import { getGoogleUser } from '../../integrations/google/users'
import { fetchWithTimeout } from '../../lib/httpClient'
import { mapLimit } from '../../lib/mapLimit'

const GRAPH = 'https://graph.microsoft.com/v1.0'
const DOMAIN = 'onela.com'
const SCOPE_DIRECTORY_GROUP = 'https://www.googleapis.com/auth/admin.directory.group'

type SourceKind = 'user' | 'group' | 'contact'

interface OnelaObject {
  id: string
  displayName?: string | null
  userPrincipalName?: string | null
  mail?: string | null
  proxyAddresses?: string[] | null
  accountEnabled?: boolean | null
}

type CoverageRow = DomainCoverageRow

/** L'adresse est-elle exactement sur onela.com (pas mig.onela.com, pas un autre domaine) ? */
export function isOnelaComAddress(address: string): boolean {
  const at = address.lastIndexOf('@')
  return at > 0 && address.slice(at + 1).toLowerCase() === DOMAIN
}

/**
 * Adresses @onela.com d'un objet, avec leur rôle. `SMTP:` en majuscules = adresse principale
 * Exchange, `smtp:` = secondaire ; les autres types (X500, SIP, SPO…) sont ignorés.
 */
export function onelaComAddressesOf(
  o: Pick<OnelaObject, 'mail' | 'proxyAddresses' | 'userPrincipalName'>
): Array<{ address: string; role: CoverageRow['role'] }> {
  const out = new Map<string, CoverageRow['role']>()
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
  return [...out].map(([address, role]) => ({ address, role }))
}

async function listAll(token: string, path: string): Promise<OnelaObject[]> {
  const out: OnelaObject[] = []
  let url: string | null = `${GRAPH}${path}`
  while (url) {
    const res = await fetchWithTimeout(url, { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) throw new Error(`Graph ONELA ${path.split('?')[0]} : HTTP ${res.status}`)
    const body = (await res.json()) as { value: OnelaObject[]; '@odata.nextLink'?: string }
    out.push(...body.value)
    url = body['@odata.nextLink'] ?? null
  }
  return out
}

async function googleGroupEmail(address: string): Promise<string | null> {
  const admin = process.env['GOOGLE_ADMIN_EMAIL']
  if (!admin) throw new Error('GOOGLE_ADMIN_EMAIL manquant')
  const token = await getGoogleAccessTokenForUser(admin, SCOPE_DIRECTORY_GROUP)
  const res = await fetchWithTimeout(
    `https://admin.googleapis.com/admin/directory/v1/groups/${encodeURIComponent(address)}`,
    { headers: { Authorization: `Bearer ${token}` } }
  )
  // 404 : pas de groupe. 403 : l'adresse appartient à un compte (cas déjà traité avant).
  if (res.status === 404 || res.status === 403) return null
  if (!res.ok) throw new Error(`Google groupe ${address} : HTTP ${res.status}`)
  return ((await res.json()) as { email: string }).email.toLowerCase()
}

async function lookupGoogle(
  address: string
): Promise<Pick<CoverageRow, 'status' | 'googleTarget' | 'detail'>> {
  try {
    const user = await getGoogleUser(address)
    if (user) {
      const primary = user.primaryEmail.toLowerCase()
      return {
        status: primary === address ? 'compte' : 'alias',
        googleTarget: primary,
        detail: user.suspended ? 'compte Google suspendu' : null,
      }
    }
    const group = await googleGroupEmail(address)
    if (group) return { status: 'groupe', googleTarget: group, detail: null }
    return { status: 'manquante', googleTarget: null, detail: null }
  } catch (err) {
    return {
      status: 'erreur',
      googleTarget: null,
      detail: err instanceof Error ? err.message.slice(0, 200) : String(err),
    }
  }
}

/** Contrôle complet : toutes les adresses @onela.com du tenant ONELA, cherchées chez Google. */
export async function computeCoverage(): Promise<DomainCoverage> {
  const token = await getOnelaToken()
  const warnings: string[] = []
  const sources: Array<{ kind: SourceKind; path: string; label: string }> = [
    {
      kind: 'user',
      label: 'utilisateurs et BAL',
      path: '/users?$select=id,displayName,userPrincipalName,mail,proxyAddresses,accountEnabled&$top=999',
    },
    {
      kind: 'group',
      label: 'groupes (Group.Read.All)',
      path: '/groups?$select=id,displayName,mail,proxyAddresses&$top=999',
    },
    {
      kind: 'contact',
      label: 'contacts de messagerie (OrgContact.Read.All)',
      path: '/contacts?$select=id,displayName,mail,proxyAddresses&$top=999',
    },
  ]

  const seen = new Set<string>()
  const pending: Array<Omit<CoverageRow, 'status' | 'googleTarget' | 'detail'>> = []
  for (const s of sources) {
    let objects: OnelaObject[]
    try {
      objects = await listAll(token, s.path)
    } catch (err) {
      // Les utilisateurs sont indispensables : sans eux le contrôle ne dit rien
      if (s.kind === 'user') throw err
      warnings.push(`${s.label} non lus : ${err instanceof Error ? err.message : String(err)}`)
      continue
    }
    for (const o of objects) {
      for (const { address, role } of onelaComAddressesOf(o)) {
        if (seen.has(address)) continue
        seen.add(address)
        pending.push({
          address,
          role,
          sourceKind: s.kind,
          sourceName: o.displayName ?? o.mail ?? o.id,
          sourceUpn: o.userPrincipalName ?? null,
          sourceEnabled: s.kind === 'user' ? (o.accountEnabled ?? null) : null,
        })
      }
    }
  }

  const rows: CoverageRow[] = await mapLimit(pending, 8, async (p) => ({
    ...p,
    ...(await lookupGoogle(p.address)),
  }))
  // Manquantes d'abord (ce qu'il faut traiter), puis erreurs, puis le reste
  const rank: Record<CoverageRow['status'], number> = {
    manquante: 0,
    erreur: 1,
    alias: 2,
    groupe: 2,
    compte: 2,
  }
  rows.sort((a, b) => rank[a.status] - rank[b.status] || a.address.localeCompare(b.address))

  const totals = { total: rows.length, compte: 0, alias: 0, groupe: 0, manquante: 0, erreur: 0 }
  for (const r of rows) totals[r.status]++
  return { generatedAt: new Date().toISOString(), totals, warnings, rows }
}
