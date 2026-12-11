// Accès réseau du module « Listes de diffusion ».
//
// Source (tenant ONELA) :
//   - Exchange (InvokeCommand) : Get-DistributionGroup + Get-DynamicDistributionGroup
//     → toutes les listes, statiques et dynamiques ; membres d'une liste dynamique
//     avec Get-DynamicDistributionGroupMember (liste précalculée par Exchange).
//   - Graph : membres des listes statiques (`/groups/{id}/members`, bien plus rapide
//     qu'un cmdlet par liste). Droit Group.Read.All / GroupMember.Read.All.
// Cible (Google) : annuaire complet (utilisateurs + groupes avec leurs alias), lu
// en une fois pour rapprocher listes et membres en mémoire.
//
// L'inventaire est gardé en mémoire 10 min (bouton « Actualiser » pour forcer).
// Après une action, seul l'annuaire Google est relu.

import { graphList, invokeExchange } from '../../integrations/microsoft/onelaAdmin'
import {
  addGroupAlias,
  addGroupMember,
  createGoogleGroup,
  getGoogleGroup,
  listAllGoogleGroups,
  listAllGoogleUsers,
  listGroupMembers,
  updateGroupSettings,
  type GroupSettings,
} from '../../integrations/google/groups'
import { mapLimit } from '../../lib/mapLimit'
import type {
  DistributionListActionResult,
  DistributionListGoogleGroup,
  DistributionListMembersResponse,
  DistributionListsResponse,
  DistributionListSummary,
} from '@dsi-app/shared'
import {
  buildGoogleIndex,
  feedOf,
  matchList,
  memberFromExchange,
  memberFromGraph,
  normalizeOnelaList,
  planMemberCopy,
  resolveMember,
  type GoogleIndex,
  type OnelaList,
  type RawMember,
} from './matching'

const CACHE_TTL_MS = 10 * 60 * 1000
const GRAPH_CONCURRENCY = 6
const GOOGLE_CONCURRENCY = 4

/** Domaine proposé pour l'adresse principale des groupes créés. */
export function googleGroupDomain(): string {
  return (process.env['GOOGLE_GROUP_DOMAIN'] || 'mig.onela.com').toLowerCase()
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

// ── Lecture ONELA ────────────────────────────────────────────────────────────

interface OnelaData {
  lists: OnelaList[]
  /** Membres des listes statiques (null = lecture en échec) */
  members: Map<string, RawMember[] | null>
  membersErrors: Map<string, string>
  warnings: string[]
}

async function loadStaticMembers(list: OnelaList): Promise<RawMember[]> {
  if (list.entraId) {
    const rows = await graphList<Record<string, unknown>>(
      `/groups/${encodeURIComponent(list.entraId)}/members?$select=id,displayName,mail,userPrincipalName,proxyAddresses&$top=999`,
    )
    return rows.map(memberFromGraph)
  }
  // Liste sans objet Entra (rare) : repli sur le cmdlet Exchange
  const rows = await invokeExchange('Get-DistributionGroupMember', { Identity: list.id, ResultSize: 'Unlimited' })
  return rows.map(memberFromExchange)
}

async function loadOnelaData(): Promise<OnelaData> {
  const warnings: string[] = []
  const [staticRows, dynamicRows] = await Promise.all([
    invokeExchange('Get-DistributionGroup', { ResultSize: 'Unlimited' }),
    invokeExchange('Get-DynamicDistributionGroup', { ResultSize: 'Unlimited' }).catch((err) => {
      warnings.push(`Listes dynamiques non lues : ${errMsg(err)}`)
      return [] as Record<string, unknown>[]
    }),
  ])
  const lists = [
    ...staticRows.map((r) => normalizeOnelaList(r, false)),
    ...dynamicRows.map((r) => normalizeOnelaList(r, true)),
  ].filter((l): l is OnelaList => !!l)
  // Les listes de salles (RoomList) servent à la réservation, pas à la diffusion
  const mailLists = lists.filter((l) => l.recipientType !== 'RoomList')
  mailLists.sort((a, b) => a.displayName.localeCompare(b.displayName, 'fr'))

  const members = new Map<string, RawMember[] | null>()
  const membersErrors = new Map<string, string>()
  await mapLimit(
    mailLists.filter((l) => !l.dynamic),
    GRAPH_CONCURRENCY,
    async (l) => {
      try {
        members.set(l.id, await loadStaticMembers(l))
      } catch (err) {
        members.set(l.id, null)
        membersErrors.set(l.id, errMsg(err))
      }
    },
  )
  if (membersErrors.size > 0) warnings.push(`Membres non lus pour ${membersErrors.size} liste(s) (détail sur la ligne).`)
  return { lists: mailLists, members, membersErrors, warnings }
}

async function loadGoogleIndex(): Promise<GoogleIndex> {
  const [users, groups] = await Promise.all([listAllGoogleUsers(), listAllGoogleGroups()])
  return buildGoogleIndex(users, groups)
}

// ── Cache d'inventaire ───────────────────────────────────────────────────────

interface Inventory {
  onela: OnelaData
  google: GoogleIndex
  generatedAt: Date
}

let cached: Inventory | null = null
let loading: Promise<Inventory> | null = null

export async function getInventory(refresh = false): Promise<Inventory> {
  if (!refresh && cached && Date.now() - cached.generatedAt.getTime() < CACHE_TTL_MS) return cached
  if (loading) return loading
  loading = (async () => {
    const [onela, google] = await Promise.all([loadOnelaData(), loadGoogleIndex()])
    cached = { onela, google, generatedAt: new Date() }
    return cached
  })()
  try {
    return await loading
  } finally {
    loading = null
  }
}

/** Relit l'annuaire Google seul (après une création, un alias, un ajout de membres). */
async function refreshGoogle(): Promise<void> {
  const google = await loadGoogleIndex()
  if (cached) cached = { ...cached, google }
}

function summarize(inv: Inventory, list: OnelaList): DistributionListSummary {
  const members = list.dynamic ? null : (inv.onela.members.get(list.id) ?? null)
  return {
    id: list.id,
    displayName: list.displayName,
    primarySmtpAddress: list.primarySmtpAddress,
    onelaAddresses: list.onelaAddresses,
    recipientType: list.recipientType,
    feed: feedOf(list, members),
    directMembersCount: members ? members.filter((m) => m.kind !== 'groupe').length : null,
    nestedGroups: members ? members.filter((m) => m.kind === 'groupe').map((m) => m.displayName) : [],
    recipientFilter: list.recipientFilter,
    acceptsExternalSenders: list.acceptsExternalSenders,
    hiddenFromAddressLists: list.hiddenFromAddressLists,
    managedBy: list.managedBy,
    membersError: inv.onela.membersErrors.get(list.id) ?? null,
    google: matchList(list, inv.google),
  }
}

export async function listDistributionLists(refresh: boolean): Promise<DistributionListsResponse> {
  const inv = await getInventory(refresh)
  return {
    lists: inv.onela.lists.map((l) => summarize(inv, l)),
    googleDomain: googleGroupDomain(),
    generatedAt: inv.generatedAt.toISOString(),
    warnings: inv.onela.warnings,
  }
}

export async function findList(listId: string): Promise<{ inv: Inventory; list: OnelaList }> {
  const inv = await getInventory()
  const list = inv.onela.lists.find((l) => l.id === listId)
  if (!list) throw new NotFoundError(`Liste ${listId} introuvable (actualiser l'inventaire ?)`)
  return { inv, list }
}

export class NotFoundError extends Error {}
export class BadRequestError extends Error {}

/** Membres actuels de la liste (statique : inventaire ; dynamique : calculés par Exchange). */
async function currentMembers(inv: Inventory, list: OnelaList): Promise<RawMember[]> {
  if (list.dynamic) {
    const rows = await invokeExchange('Get-DynamicDistributionGroupMember', { Identity: list.id, ResultSize: 'Unlimited' })
    return rows.map(memberFromExchange)
  }
  const members = inv.onela.members.get(list.id)
  if (members) return members
  // Lecture en échec lors de l'inventaire : nouvel essai
  const fresh = await loadStaticMembers(list)
  inv.onela.members.set(list.id, fresh)
  inv.onela.membersErrors.delete(list.id)
  return fresh
}

export async function getListMembers(listId: string): Promise<DistributionListMembersResponse> {
  const { inv, list } = await findList(listId)
  let members: RawMember[]
  try {
    members = await currentMembers(inv, list)
  } catch (err) {
    return { listId, members: [], dynamicSnapshot: list.dynamic, googleMembers: null, error: errMsg(err) }
  }
  const match = matchList(list, inv.google)
  let googleMembers: string[] | null = null
  if (match.group) {
    try {
      googleMembers = (await listGroupMembers(match.group.email)).map((m) => m.email.toLowerCase())
    } catch {
      /* facultatif : la colonne « déjà dans le groupe » reste vide */
    }
  }
  return {
    listId,
    members: members.map((m) => ({ displayName: m.displayName, email: m.email, kind: m.kind, google: resolveMember(m, inv.google) })),
    dynamicSnapshot: list.dynamic,
    googleMembers,
    error: null,
  }
}

// ── Actions ──────────────────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Juste après sa création, un groupe peut répondre 404 quelques secondes : on réessaie. */
async function withCreationRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (err) {
      if (attempt >= 5 || !/\(404\)|notFound|Resource Not Found/i.test(errMsg(err))) throw err
      await sleep(2000 * (attempt + 1))
    }
  }
}

function emptyResult(groupEmail: string): DistributionListActionResult {
  return {
    groupEmail,
    created: false,
    aliasesAdded: [],
    aliasesAlreadyPresent: [],
    membersAdded: 0,
    membersAlreadyPresent: 0,
    membersSkipped: [],
    warnings: [],
  }
}

/** Pose les adresses @onela.com de la liste en alias du groupe (celles qu'il ne porte pas déjà). */
async function addOnelaAliases(
  inv: Inventory,
  list: OnelaList,
  groupEmail: string,
  result: DistributionListActionResult,
): Promise<void> {
  const group = await withCreationRetry(async () => {
    const g = await getGoogleGroup(groupEmail)
    if (!g) throw new Error(`Groupe Google ${groupEmail} introuvable (404)`)
    return g
  })
  const carried = new Set(
    [group.email, ...(group.aliases ?? []), ...(group.nonEditableAliases ?? [])].map((a) => a.toLowerCase()),
  )
  for (const address of list.onelaAddresses) {
    if (carried.has(address)) {
      result.aliasesAlreadyPresent.push(address)
      continue
    }
    const owner = inv.google.byAddress.get(address)
    if (owner && owner.email !== group.email.toLowerCase()) {
      result.warnings.push(
        `${address} est déjà portée par ${owner.type === 'user' ? "l'utilisateur" : 'le groupe'} Google ${owner.email} : alias non posé.`,
      )
      continue
    }
    const res = await withCreationRetry(() => addGroupAlias(group.email, address))
    ;(res.added ? result.aliasesAdded : result.aliasesAlreadyPresent).push(address)
  }
}

/** Recopie les membres résolus chez Google (idempotent : les membres déjà présents sont comptés à part). */
async function copyMembersInto(
  inv: Inventory,
  list: OnelaList,
  groupEmail: string,
  result: DistributionListActionResult,
): Promise<void> {
  const members = await currentMembers(inv, list)
  const plan = planMemberCopy(members, inv.google, groupEmail, googleGroupDomain())
  for (const p of plan) if (p.action === 'skip') result.membersSkipped.push({ email: p.email, reason: p.reason })
  const toAdd = plan.filter((p): p is Extract<typeof p, { action: 'add' }> => p.action === 'add')

  if (toAdd.some((p) => p.external)) {
    try {
      await updateGroupSettings(groupEmail, { allowExternalMembers: 'true' })
    } catch (err) {
      result.warnings.push(`Membres externes non autorisés sur le groupe : ${errMsg(err)}`)
    }
  }
  await mapLimit(toAdd, GOOGLE_CONCURRENCY, async (p) => {
    try {
      const res = await withCreationRetry(() => addGroupMember(groupEmail, p.email))
      if (res.added) result.membersAdded++
      else result.membersAlreadyPresent++
    } catch (err) {
      result.membersSkipped.push({ email: p.email, reason: errMsg(err) })
    }
  })
  if (list.dynamic) {
    result.warnings.push(
      'Liste dynamique : les membres copiés sont un instantané. Le groupe Google ne suivra pas le filtre Exchange, ' +
        'les arrivées et départs seront à gérer à la main.',
    )
  }
}

export async function createGroupForList(params: {
  listId: string
  groupEmail: string
  name: string
  description?: string
  copyMembers: boolean
}): Promise<{ list: OnelaList; result: DistributionListActionResult }> {
  const { inv, list } = await findList(params.listId)
  const groupEmail = params.groupEmail.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(groupEmail)) throw new BadRequestError(`Adresse de groupe invalide : ${groupEmail}`)
  if (!params.name.trim()) throw new BadRequestError('Nom du groupe manquant')
  const taken = inv.google.byAddress.get(groupEmail)
  if (taken) {
    throw new BadRequestError(
      `${groupEmail} est déjà portée par ${taken.type === 'user' ? "l'utilisateur" : 'le groupe'} Google ${taken.email}. ` +
        (taken.type === 'group' ? 'Utilisez « Associer » pour lui ajouter les alias ONELA.' : 'Choisissez une autre adresse.'),
    )
  }

  const result = emptyResult(groupEmail)
  await createGoogleGroup({
    email: groupEmail,
    name: params.name.trim(),
    description: params.description?.trim() || `Liste de diffusion ONELA migrée (${list.primarySmtpAddress})`,
  })
  result.created = true

  // Qui peut écrire : comme dans Exchange. Une erreur ici ne défait pas la création.
  const settings: Partial<GroupSettings> = {
    whoCanPostMessage: list.acceptsExternalSenders ? 'ANYONE_CAN_POST' : 'ALL_IN_DOMAIN_CAN_POST',
    messageModerationLevel: 'MODERATE_NONE',
    includeInGlobalAddressList: list.hiddenFromAddressLists ? 'false' : 'true',
  }
  try {
    await withCreationRetry(() => updateGroupSettings(groupEmail, settings))
  } catch (err) {
    result.warnings.push(`Réglages d'envoi non appliqués : ${errMsg(err)}`)
  }

  // Le groupe existe désormais : une erreur sur les alias ou les membres est
  // rapportée en avertissement (l'action se relance depuis la ligne de la liste).
  try {
    await addOnelaAliases(inv, list, groupEmail, result)
  } catch (err) {
    result.warnings.push(`Alias ONELA non posés (bouton « Associer » pour réessayer) : ${errMsg(err)}`)
  }
  if (params.copyMembers) {
    try {
      await copyMembersInto(inv, list, groupEmail, result)
    } catch (err) {
      result.warnings.push(`Membres non recopiés (bouton « Copier les membres » pour réessayer) : ${errMsg(err)}`)
    }
  }
  await refreshGoogle().catch(() => undefined)
  return { list, result }
}

export async function linkGroupToList(params: {
  listId: string
  groupEmail: string
}): Promise<{ list: OnelaList; result: DistributionListActionResult }> {
  const { inv, list } = await findList(params.listId)
  const groupEmail = params.groupEmail.trim().toLowerCase()
  const group = await getGoogleGroup(groupEmail)
  if (!group) throw new NotFoundError(`Aucun groupe Google ${groupEmail}`)
  const result = emptyResult(group.email.toLowerCase())
  try {
    await addOnelaAliases(inv, list, group.email, result)
  } finally {
    await refreshGoogle().catch(() => undefined)
  }
  return { list, result }
}

export async function copyMembersToGroup(params: {
  listId: string
  groupEmail: string
}): Promise<{ list: OnelaList; result: DistributionListActionResult }> {
  const { inv, list } = await findList(params.listId)
  const groupEmail = params.groupEmail.trim().toLowerCase()
  const group = await getGoogleGroup(groupEmail)
  if (!group) throw new NotFoundError(`Aucun groupe Google ${groupEmail}`)
  const result = emptyResult(group.email.toLowerCase())
  try {
    await copyMembersInto(inv, list, group.email, result)
  } finally {
    await refreshGoogle().catch(() => undefined)
  }
  return { list, result }
}

/** Recherche de groupes Google (dans l'annuaire chargé), pour associer une liste à un groupe existant. */
export async function searchGoogleGroups(q: string): Promise<DistributionListGoogleGroup[]> {
  const inv = await getInventory()
  const needle = q.trim().toLowerCase()
  return inv.google.groups
    .filter((g) => g.email.includes(needle) || g.name.toLowerCase().includes(needle) || (g.group?.aliases ?? []).some((a) => a.includes(needle)))
    .map((g) => g.group)
    .filter((g): g is DistributionListGoogleGroup => !!g)
    .slice(0, 20)
}
