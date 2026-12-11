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

import { GraphError, graphGet, graphList, invokeExchange } from '../../integrations/microsoft/onelaAdmin'
import { DL_DYNAMIC_GROUPS, mappingFor, ouihelpGroupName, type DynamicGroupMapping } from './dynamicGroups'
import { entraGroupUsers, loadSourceMembers, onelaGroupUsers, ouihelpGraph, ouihelpGroupUsers } from './entraGroups'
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
  EntraGroupMembersResponse,
  EntraGroupSource,
  EntraToGoogleRequest,
  DistributionListActionResult,
  DistributionListDynamicGroup,
  DistributionListGoogleGroup,
  DistributionListMembersResponse,
  DistributionListsResponse,
  DistributionListSummary,
} from '@dsi-app/shared'
import {
  applyPendingChanges,
  buildGoogleIndex,
  compareMembers,
  feedOf,
  findByGroupName,
  googleGroupForOuihelp,
  matchList,
  memberFromExchange,
  memberFromGraph,
  normalizeOnelaList,
  planMemberCopy,
  resolveMember,
  type GoogleIndex,
  type PendingGroupChange,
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
  /** Groupe dynamique de chaque liste de la table DSI (clé : id de la liste) */
  dynamic: Map<string, DynamicState>
  warnings: string[]
}

interface OuihelpGroup {
  id: string
  displayName: string
  mail: string | null
  membershipRule: string | null
}

interface DynamicState {
  mapping: DynamicGroupMapping
  onela: { found: boolean; membershipRule: string | null; members: RawMember[] | null; error: string | null }
  ouihelp: {
    expectedName: string
    found: OuihelpGroup | null
    membersCount: number | null
    /** Membres lus seulement pour une liste sans groupe ONELA (c'est alors eux qu'on compare à la liste) */
    members: RawMember[] | null
    error: string | null
  }
}

// ── Groupes dynamiques : ONELA (source) et Ouihelp (cible) ──────────────────

/** Tous les groupes `ONELA - SG-DYN-*` du tenant Ouihelp (une seule requête paginée). */
async function loadOuihelpDynamicGroups(): Promise<OuihelpGroup[]> {
  const prefix = `${ouihelpGroupName('SG-DYN-ONELA-X').slice(0, -1)}`
  const filter = encodeURIComponent(`startswith(displayName,'${prefix.replace(/'/g, "''")}')`)
  let url: string | null = `/groups?$filter=${filter}&$select=id,displayName,mail,membershipRule&$top=999`
  const out: OuihelpGroup[] = []
  while (url) {
    const body = (await (await ouihelpGraph(url)).json()) as { value: OuihelpGroup[]; '@odata.nextLink'?: string }
    out.push(...body.value.map((g) => ({ ...g, mail: g.mail ?? null, membershipRule: g.membershipRule ?? null })))
    url = body['@odata.nextLink'] ?? null
  }
  return out
}

async function ouihelpMembersCount(groupId: string): Promise<number> {
  const res = await ouihelpGraph(`/groups/${encodeURIComponent(groupId)}/transitiveMembers/microsoft.graph.user/$count`, {
    ConsistencyLevel: 'eventual',
  })
  return Number((await res.text()).trim())
}

async function loadDynamicStates(lists: OnelaList[], warnings: string[]): Promise<Map<string, DynamicState>> {
  const out = new Map<string, DynamicState>()
  const mapped = lists
    .map((l) => ({ list: l, mapping: mappingFor(l) }))
    .filter((x): x is { list: OnelaList; mapping: DynamicGroupMapping } => !!x.mapping)

  const seen = new Set(mapped.map((x) => x.mapping))
  const orphans = DL_DYNAMIC_GROUPS.filter((m) => !seen.has(m))
  if (orphans.length > 0) {
    warnings.push(`Listes de la table DSI introuvables dans Exchange ONELA : ${orphans.map((m) => m.listEmail).join(', ')}`)
  }

  let ouihelpGroups: OuihelpGroup[] | null = null
  let ouihelpError: string | null = null
  try {
    ouihelpGroups = await loadOuihelpDynamicGroups()
  } catch (err) {
    ouihelpError = errMsg(err)
    warnings.push(`Groupes dynamiques Ouihelp non lus : ${ouihelpError}`)
  }

  await mapLimit(mapped, GRAPH_CONCURRENCY, async ({ list, mapping }) => {
    const state: DynamicState = {
      mapping,
      onela: { found: false, membershipRule: null, members: null, error: null },
      ouihelp: { expectedName: mapping.ouihelpGroup, found: null, membersCount: null, members: null, error: ouihelpError },
    }
    if (mapping.onelaGroupId) {
      try {
        const g = await graphGet<{ membershipRule?: string | null }>(
          `/groups/${encodeURIComponent(mapping.onelaGroupId)}?$select=id,displayName,membershipRule`,
        )
        state.onela.found = true
        state.onela.membershipRule = g.membershipRule ?? null
        state.onela.members = await onelaGroupUsers(mapping.onelaGroupId)
      } catch (err) {
        state.onela.error = err instanceof GraphError && err.status === 404 ? 'Groupe introuvable sur ONELA' : errMsg(err)
      }
    }
    if (ouihelpGroups) {
      state.ouihelp.found = findByGroupName(ouihelpGroups, state.ouihelp.expectedName)
      if (state.ouihelp.found) {
        try {
          if (mapping.onelaGroupId) {
            state.ouihelp.membersCount = await ouihelpMembersCount(state.ouihelp.found.id)
          } else {
            const users = await ouihelpGroupUsers(state.ouihelp.found.id)
            state.ouihelp.members = users
            state.ouihelp.membersCount = users.length
          }
        } catch (err) {
          state.ouihelp.error = errMsg(err)
        }
      }
    }
    out.set(list.id, state)
  })
  return out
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
  const dynamic = await loadDynamicStates(mailLists, warnings)
  return { lists: mailLists, members, membersErrors, dynamic, warnings }
}

// Changements faits par l'app chez Google, réappliqués sur chaque relecture pendant
// 30 min : la liste des groupes Google peut mettre plusieurs minutes à les montrer.
const PENDING_TTL_MS = 30 * 60_000
const pendingChanges = new Map<string, PendingGroupChange>()

function rememberChange(email: string, change: { createdName?: string; aliases?: string[] }): void {
  const key = email.toLowerCase()
  const prev = pendingChanges.get(key)
  pendingChanges.set(key, {
    email: key,
    createdName: change.createdName ?? prev?.createdName ?? null,
    aliases: [...new Set([...(prev?.aliases ?? []), ...(change.aliases ?? []).map((a) => a.toLowerCase())])],
    at: Date.now(),
  })
}

/**
 * Alias et groupes posés par l'app depuis moins de 30 min, pas forcément encore visibles dans
 * la liste des groupes Google. Lu aussi par le contrôle de couverture de la bascule onela.com.
 */
export function pendingGoogleChanges(): PendingGroupChange[] {
  const now = Date.now()
  for (const [k, p] of pendingChanges) if (now - p.at > PENDING_TTL_MS) pendingChanges.delete(k)
  return [...pendingChanges.values()]
}

async function loadGoogleIndex(): Promise<GoogleIndex> {
  const [users, groups] = await Promise.all([listAllGoogleUsers(), listAllGoogleGroups()])
  return buildGoogleIndex(users, applyPendingChanges(groups, pendingGoogleChanges()))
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

/** Groupe Google cible d'une liste alimentée par un groupe dynamique (synchro SCIM du groupe Ouihelp). */
function dynamicTarget(inv: Inventory, list: OnelaList) {
  const dyn = inv.onela.dynamic.get(list.id)
  if (!dyn?.ouihelp.found) return null
  return googleGroupForOuihelp(dyn.ouihelp.found, inv.google)
}

/**
 * Groupe qui alimente la liste, à comparer à ses membres : le groupe dynamique
 * ONELA, sinon (liste rattachée seulement à Ouihelp) le groupe Ouihelp.
 */
function feederOf(dyn: DynamicState): { comparedWith: 'onela' | 'ouihelp'; groupName: string; members: RawMember[] | null; error: string | null } {
  if (dyn.mapping.onelaGroupId) {
    return { comparedWith: 'onela', groupName: dyn.mapping.onelaGroupName!, members: dyn.onela.members, error: dyn.onela.error }
  }
  return {
    comparedWith: 'ouihelp',
    groupName: dyn.ouihelp.found?.displayName ?? dyn.ouihelp.expectedName,
    members: dyn.ouihelp.members,
    error: dyn.ouihelp.error ?? (dyn.ouihelp.found ? null : 'Groupe Ouihelp introuvable'),
  }
}

/**
 * Comparaison par adresse commune, après ajout de l'adresse Google de chaque membre :
 * un compte Ouihelp (prenom.nom@mig.onela.com) et sa boîte ONELA (pnom@onela.com)
 * se rejoignent par l'alias @onela.com porté chez Google.
 */
function compareViaGoogle(inv: Inventory, group: RawMember[], list: RawMember[]) {
  const enrich = (m: RawMember): RawMember => {
    const g = resolveMember(m, inv.google)
    return g && !m.candidates.includes(g.email) ? { ...m, candidates: [...m.candidates, g.email] } : m
  }
  return compareMembers(group.map(enrich), list.map(enrich))
}

function dynamicBlock(inv: Inventory, list: OnelaList, members: RawMember[] | null): DistributionListDynamicGroup | null {
  const dyn = inv.onela.dynamic.get(list.id)
  if (!dyn) return null
  const target = dynamicTarget(inv, list)
  const feeder = feederOf(dyn)
  const cmp = feeder.members && members ? compareViaGoogle(inv, feeder.members, members) : null
  return {
    onela: dyn.mapping.onelaGroupId
      ? {
          id: dyn.mapping.onelaGroupId,
          name: dyn.mapping.onelaGroupName!,
          found: dyn.onela.found,
          membershipRule: dyn.onela.membershipRule,
          membersCount: dyn.onela.members?.length ?? null,
          error: dyn.onela.error,
        }
      : null,
    comparison: cmp
      ? {
          comparedWith: feeder.comparedWith,
          groupName: feeder.groupName,
          both: cmp.both,
          onlyInGroup: cmp.onlyInGroup.length,
          onlyInList: cmp.onlyInList.length,
        }
      : null,
    ouihelp: {
      expectedName: dyn.ouihelp.expectedName,
      found: dyn.ouihelp.found,
      membersCount: dyn.ouihelp.membersCount,
      error: dyn.ouihelp.error,
    },
    google: target?.entry.group ? { ...target.entry.group, matchedBy: target.matchedBy } : null,
  }
}

function summarize(inv: Inventory, list: OnelaList): DistributionListSummary {
  const members = list.dynamic ? null : (inv.onela.members.get(list.id) ?? null)
  // « Alimentée par un groupe dynamique » seulement s'il y a un groupe ONELA : sinon la liste
  // est remplie à la main côté ONELA, même si sa cible est un groupe dynamique Ouihelp.
  const hasDyn = !!inv.onela.dynamic.get(list.id)?.mapping.onelaGroupId
  return {
    id: list.id,
    displayName: list.displayName,
    primarySmtpAddress: list.primarySmtpAddress,
    onelaAddresses: list.onelaAddresses,
    recipientType: list.recipientType,
    feed: feedOf(list, members, hasDyn),
    directMembersCount: members ? members.filter((m) => m.kind !== 'groupe').length : null,
    nestedGroups: members ? members.filter((m) => m.kind === 'groupe').map((m) => m.displayName) : [],
    recipientFilter: list.recipientFilter,
    acceptsExternalSenders: list.acceptsExternalSenders,
    hiddenFromAddressLists: list.hiddenFromAddressLists,
    managedBy: list.managedBy,
    membersError: inv.onela.membersErrors.get(list.id) ?? null,
    dynamicGroup: dynamicBlock(inv, list, members),
    google: matchList(list, inv.google, dynamicTarget(inv, list)?.entry ?? null),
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
    return { listId, members: [], dynamicSnapshot: list.dynamic, googleMembers: null, comparison: null, error: errMsg(err) }
  }
  const match = matchList(list, inv.google, dynamicTarget(inv, list)?.entry ?? null)
  const dyn = inv.onela.dynamic.get(list.id)
  let comparison: DistributionListMembersResponse['comparison'] = null
  if (dyn) {
    const ref = (m: RawMember) => ({ displayName: m.displayName, email: m.email })
    const feeder = feederOf(dyn)
    const head = { comparedWith: feeder.comparedWith, groupName: feeder.groupName }
    if (feeder.members) {
      const cmp = compareViaGoogle(inv, feeder.members, members)
      comparison = { ...head, both: cmp.both, onlyInGroup: cmp.onlyInGroup.map(ref), onlyInList: cmp.onlyInList.map(ref), error: null }
    } else {
      comparison = { ...head, both: 0, onlyInGroup: [], onlyInList: [], error: feeder.error ?? 'Membres du groupe non lus' }
    }
  }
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
    comparison,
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

/** « Qui peut écrire » et visibilité dans l'annuaire, calqués sur la liste Exchange. */
function sendSettingsOf(list: OnelaList): Partial<GroupSettings> {
  return {
    whoCanPostMessage: list.acceptsExternalSenders ? 'ANYONE_CAN_POST' : 'ALL_IN_DOMAIN_CAN_POST',
    messageModerationLevel: 'MODERATE_NONE',
    includeInGlobalAddressList: list.hiddenFromAddressLists ? 'false' : 'true',
  }
}

/**
 * Une liste alimentée par un groupe dynamique se migre sur le groupe Google issu
 * de la synchro SCIM du groupe Ouihelp : pas de groupe créé à la main (doublon),
 * pas de membres recopiés (la synchro gère les membres).
 */
function assertNotDynamicFed(inv: Inventory, list: OnelaList): void {
  const dyn = inv.onela.dynamic.get(list.id)
  if (!dyn) return
  throw new BadRequestError(
    `${list.primarySmtpAddress} est rattachée au groupe dynamique Ouihelp « ${dyn.ouihelp.expectedName} » : ` +
      `ses membres arrivent dans Google par la synchro de ce groupe. ` +
      `Associez la liste à ce groupe Google (alias) au lieu d'en créer un autre.`,
  )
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
    rememberChange(group.email, { aliases: [address] })
  }
}

/** Ajoute au groupe Google les membres résolus chez Google (idempotent : les membres déjà présents sont comptés à part). */
async function addMembersInto(
  inv: Inventory,
  members: RawMember[],
  groupEmail: string,
  result: DistributionListActionResult,
): Promise<void> {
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
}

/**
 * Membres à recopier : ceux des groupes Entra choisis, sinon ceux de la liste.
 * Les groupes choisis donnent un instantané : le groupe Google ne suit pas leurs changements.
 */
async function copyMembersInto(
  inv: Inventory,
  list: OnelaList,
  groupEmail: string,
  result: DistributionListActionResult,
  sourceGroups?: EntraGroupSource[],
): Promise<void> {
  if (sourceGroups?.length) {
    const { members, names } = await loadSourceMembers(sourceGroups)
    await addMembersInto(inv, members, groupEmail, result)
    result.warnings.push(snapshotWarning(names))
    return
  }
  await addMembersInto(inv, await currentMembers(inv, list), groupEmail, result)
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
  sourceGroups?: EntraGroupSource[]
}): Promise<{ list: OnelaList; result: DistributionListActionResult }> {
  const { inv, list } = await findList(params.listId)
  assertNotDynamicFed(inv, list)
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
  rememberChange(groupEmail, { createdName: params.name.trim() })

  // Qui peut écrire : comme dans Exchange. Une erreur ici ne défait pas la création.
  try {
    await withCreationRetry(() => updateGroupSettings(groupEmail, sendSettingsOf(list)))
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
      await copyMembersInto(inv, list, groupEmail, result, params.sourceGroups)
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
  applySendSettings?: boolean
}): Promise<{ list: OnelaList; result: DistributionListActionResult }> {
  const { inv, list } = await findList(params.listId)
  const groupEmail = params.groupEmail.trim().toLowerCase()
  const group = await getGoogleGroup(groupEmail)
  if (!group) throw new NotFoundError(`Aucun groupe Google ${groupEmail}`)
  const result = emptyResult(group.email.toLowerCase())
  try {
    await addOnelaAliases(inv, list, group.email, result)
    if (params.applySendSettings !== false) {
      try {
        await updateGroupSettings(group.email, sendSettingsOf(list))
      } catch (err) {
        result.warnings.push(`Réglages d'envoi non appliqués : ${errMsg(err)}`)
      }
    }
  } finally {
    await refreshGoogle().catch(() => undefined)
  }
  return { list, result }
}

export async function copyMembersToGroup(params: {
  listId: string
  groupEmail: string
  sourceGroups?: EntraGroupSource[]
}): Promise<{ list: OnelaList; result: DistributionListActionResult }> {
  const { inv, list } = await findList(params.listId)
  assertNotDynamicFed(inv, list)
  const groupEmail = params.groupEmail.trim().toLowerCase()
  const group = await getGoogleGroup(groupEmail)
  if (!group) throw new NotFoundError(`Aucun groupe Google ${groupEmail}`)
  const result = emptyResult(group.email.toLowerCase())
  try {
    await copyMembersInto(inv, list, group.email, result, params.sourceGroups)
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

// ── Groupes Entra (ONELA / Ouihelp) → groupe Google, hors liste de diffusion ──

function snapshotWarning(names: string[]): string {
  return (
    `Membres copiés depuis ${names.join(', ')} : c'est un instantané. ` +
    'Le groupe Google ne suivra pas les arrivées et départs de ces groupes.'
  )
}

/** Membres d'un groupe Entra, avec le compte Google de chacun (aperçu avant création). */
export async function getEntraGroupMembers(source: EntraGroupSource): Promise<EntraGroupMembersResponse> {
  const inv = await getInventory()
  try {
    const members = await entraGroupUsers(source)
    return {
      members: members
        .map((m) => ({ displayName: m.displayName, email: m.email, kind: m.kind, google: resolveMember(m, inv.google) }))
        .sort((a, b) => a.displayName.localeCompare(b.displayName, 'fr')),
      error: null,
    }
  } catch (err) {
    return { members: [], error: errMsg(err) }
  }
}

/**
 * Crée un groupe Google (ou reprend un groupe existant) et y ajoute les membres
 * des groupes Entra choisis. Les doublons entre groupes sont écartés.
 */
export async function entraGroupsToGoogle(
  req: EntraToGoogleRequest & { sourceGroups: EntraGroupSource[] },
): Promise<{ names: string[]; result: DistributionListActionResult }> {
  const inv = await getInventory()
  const groupEmail = req.groupEmail.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(groupEmail)) throw new BadRequestError(`Adresse de groupe invalide : ${groupEmail}`)

  // Lecture des membres d'abord : un groupe illisible ne doit pas laisser un groupe Google vide derrière lui
  const { members, names } = await loadSourceMembers(req.sourceGroups)

  let target = groupEmail
  const result = emptyResult(groupEmail)
  if (req.createGroup) {
    if (!req.name?.trim()) throw new BadRequestError('Nom du groupe manquant')
    const taken = inv.google.byAddress.get(groupEmail)
    if (taken) {
      throw new BadRequestError(
        `${groupEmail} est déjà portée par ${taken.type === 'user' ? "l'utilisateur" : 'le groupe'} Google ${taken.email}. ` +
          (taken.type === 'group' ? 'Choisissez « Ajouter à un groupe existant ».' : 'Choisissez une autre adresse.'),
      )
    }
    await createGoogleGroup({
      email: groupEmail,
      name: req.name.trim(),
      description: req.description?.trim() || `Membres repris de ${names.join(', ')}`.slice(0, 300),
    })
    result.created = true
    rememberChange(groupEmail, { createdName: req.name.trim() })
    try {
      await withCreationRetry(() =>
        updateGroupSettings(groupEmail, {
          whoCanPostMessage: req.whoCanPost === 'tout-le-monde' ? 'ANYONE_CAN_POST' : 'ALL_IN_DOMAIN_CAN_POST',
          messageModerationLevel: 'MODERATE_NONE',
        }),
      )
    } catch (err) {
      result.warnings.push(`Réglages d'envoi non appliqués : ${errMsg(err)}`)
    }
  } else {
    const group = await getGoogleGroup(groupEmail)
    if (!group) throw new NotFoundError(`Aucun groupe Google ${groupEmail}`)
    target = group.email.toLowerCase()
    result.groupEmail = target
  }

  try {
    try {
      await addMembersInto(inv, members, target, result)
    } catch (err) {
      if (!result.created) throw err
      // Le groupe existe : l'ajout se relance avec « Ajouter à un groupe existant »
      result.warnings.push(`Membres non ajoutés (relancer avec « Ajouter à un groupe existant ») : ${errMsg(err)}`)
    }
    result.warnings.push(snapshotWarning(names))
  } finally {
    await refreshGoogle().catch(() => undefined)
  }
  return { names, result }
}
