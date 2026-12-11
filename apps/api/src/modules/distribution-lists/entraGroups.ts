// Groupes Entra des tenants ONELA et Ouihelp : parcours / recherche, membres
// (utilisateurs, groupes imbriqués aplatis). Servent de source de membres pour
// les groupes Google, en plus des membres des listes de diffusion.
//
// Droits Graph : Group.Read.All (ou GroupMember.Read.All) sur les deux applications.

import { graphGet, graphList, graphPage } from '../../integrations/microsoft/onelaAdmin'
import { getMsToken, ouihelpCreds } from '../../integrations/microsoft/auth'
import { fetchWithTimeout } from '../../lib/httpClient'
import { mapLimit } from '../../lib/mapLimit'
import type { EntraGroupSource, EntraGroupSummary, EntraGroupsResponse, EntraTenant } from '@dsi-app/shared'
import { memberFromGraph, type RawMember } from './matching'

const GRAPH = 'https://graph.microsoft.com/v1.0'

export async function ouihelpGraph(path: string, headers: Record<string, string> = {}): Promise<Response> {
  const { tid, cid, sec } = ouihelpCreds()
  const token = await getMsToken(tid, cid, sec)
  const res = await fetchWithTimeout(path.startsWith('http') ? path : `https://graph.microsoft.com/v1.0${path}`, {
    headers: { Authorization: `Bearer ${token}`, ...headers },
    timeoutMs: 60_000,
  })
  if (!res.ok) throw new Error(`Graph Ouihelp ${res.status} : ${(await res.text()).slice(0, 300)}`)
  return res
}

/** Utilisateurs (membres transitifs) d'un groupe Ouihelp. */
export async function ouihelpGroupUsers(groupId: string): Promise<RawMember[]> {
  let url: string | null =
    `/groups/${encodeURIComponent(groupId)}/transitiveMembers/microsoft.graph.user` +
    `?$select=displayName,mail,userPrincipalName,proxyAddresses&$count=true&$top=999`
  const out: RawMember[] = []
  while (url) {
    const body = (await (await ouihelpGraph(url, { ConsistencyLevel: 'eventual' })).json()) as {
      value: Record<string, unknown>[]
      '@odata.nextLink'?: string
    }
    out.push(...body.value.map((r) => ({ ...memberFromGraph(r), kind: 'utilisateur' as const })))
    url = body['@odata.nextLink'] ?? null
  }
  return out
}

/** Utilisateurs (membres transitifs) d'un groupe ONELA. */
export async function onelaGroupUsers(groupId: string): Promise<RawMember[]> {
  const rows = await graphList<Record<string, unknown>>(
    `/groups/${encodeURIComponent(groupId)}/transitiveMembers/microsoft.graph.user` +
      `?$select=displayName,mail,userPrincipalName,proxyAddresses&$count=true&$top=999`,
    { ConsistencyLevel: 'eventual' },
  )
  return rows.map((r) => ({ ...memberFromGraph(r), kind: 'utilisateur' as const }))
}

// ── Parcours ─────────────────────────────────────────────────────────────────

const SELECT = 'id,displayName,mail,description,groupTypes,membershipRule,securityEnabled,mailEnabled'
const PAGE = 50

interface RawGroup {
  id: string
  displayName: string | null
  mail?: string | null
  description?: string | null
  groupTypes?: string[]
  membershipRule?: string | null
  securityEnabled?: boolean
  mailEnabled?: boolean
}

function toSummary(tenant: EntraTenant, g: RawGroup): EntraGroupSummary {
  const types = g.groupTypes ?? []
  const kind: EntraGroupSummary['kind'] = types.includes('Unified')
    ? 'microsoft365'
    : g.mailEnabled
      ? g.securityEnabled
        ? 'securite-messagerie'
        : 'distribution'
      : 'securite'
  return {
    tenant,
    id: g.id,
    displayName: g.displayName ?? g.id,
    mail: g.mail ?? null,
    description: g.description ?? null,
    dynamic: types.includes('DynamicMembership'),
    membershipRule: g.membershipRule ?? null,
    kind,
  }
}

/**
 * Le curseur est le lien « page suivante » de Graph, renvoyé au navigateur puis
 * rejoué avec le jeton de l'application : on n'accepte qu'une URL Graph de la
 * collection des groupes, sinon le jeton partirait vers l'adresse fournie.
 */
export function isSafeGroupsCursor(cursor: string): boolean {
  try {
    const u = new URL(cursor)
    return u.protocol === 'https:' && u.host === 'graph.microsoft.com' && u.pathname === '/v1.0/groups'
  } catch {
    return false
  }
}

/** Groupes d'un tenant : recherche sur le nom (`q`), sinon tous par ordre alphabétique, par pages de 50. */
export async function listEntraGroups(tenant: EntraTenant, q: string, cursor: string | null): Promise<EntraGroupsResponse> {
  let path: string
  if (cursor) {
    if (!isSafeGroupsCursor(cursor)) throw new Error('Curseur de pagination invalide')
    path = cursor
  } else {
    const term = q.replace(/["\\]/g, ' ').trim()
    path =
      `${GRAPH}/groups?$select=${SELECT}&$top=${PAGE}&$count=true` +
      (term ? `&$search=${encodeURIComponent(`"displayName:${term}"`)}` : '&$orderby=displayName')
  }
  const headers = { ConsistencyLevel: 'eventual' }
  const body =
    tenant === 'onela'
      ? await graphPage<RawGroup>(path, headers)
      : ((await (await ouihelpGraph(path, headers)).json()) as { value: RawGroup[]; '@odata.nextLink'?: string })
  const groups = body.value.map((g) => toSummary(tenant, g))
  // $search ne se combine pas avec $orderby : tri ici (page par page)
  if (!cursor && q.trim()) groups.sort((a, b) => a.displayName.localeCompare(b.displayName, 'fr'))
  return { groups, nextCursor: body['@odata.nextLink'] ?? null }
}

export function entraGroupUsers(source: EntraGroupSource): Promise<RawMember[]> {
  return source.tenant === 'onela' ? onelaGroupUsers(source.id) : ouihelpGroupUsers(source.id)
}

async function entraGroupName(source: EntraGroupSource): Promise<string> {
  const path = `/groups/${encodeURIComponent(source.id)}?$select=displayName`
  const g =
    source.tenant === 'onela'
      ? await graphGet<{ displayName?: string }>(path)
      : ((await (await ouihelpGraph(path)).json()) as { displayName?: string })
  return g.displayName ?? source.id
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Contrôle d'entrée : tenant connu, identifiant au format GUID, 20 groupes au plus. */
export function validSources(sources: unknown): EntraGroupSource[] | null {
  if (!Array.isArray(sources) || sources.length === 0 || sources.length > 20) return null
  const out: EntraGroupSource[] = []
  for (const s of sources as Array<Partial<EntraGroupSource>>) {
    if ((s?.tenant !== 'onela' && s?.tenant !== 'ouihelp') || typeof s.id !== 'string' || !GUID.test(s.id)) return null
    out.push({ tenant: s.tenant, id: s.id })
  }
  return out
}

/** Membres réunis de plusieurs groupes (les doublons sont écartés au moment de l'ajout chez Google). */
export async function loadSourceMembers(sources: EntraGroupSource[]): Promise<{ members: RawMember[]; names: string[] }> {
  const parts = await mapLimit(sources, 4, async (s) => {
    const [name, members] = await Promise.all([entraGroupName(s), entraGroupUsers(s)])
    return { name: `${name} (${s.tenant === 'onela' ? 'ONELA' : 'Ouihelp'})`, members }
  })
  return { members: parts.flatMap((p) => p.members), names: parts.map((p) => p.name) }
}
