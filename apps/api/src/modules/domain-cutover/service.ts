// Module « Bascule onela.com » : inventaire, simulation / exécution du renommage, retrait du domaine.
//
// Ordre d'exécution (et pourquoi) :
//   1. UPN des comptes Entra → domaine initial. EN PREMIER : Exchange refuse de retirer d'une
//      boîte l'adresse qui est aussi son identifiant de connexion (WindowsLiveID = UPN).
//   2. Destinataires Exchange : nouvelle adresse principale, toutes les adresses du domaine
//      retirées ; MailUsers de routage vers Google supprimés.
//   3. Comptes supprimés encore sur le domaine (corbeille Entra) : purgés, sinon ils bloquent
//      le retrait du domaine.
// Le plan est recalculé à partir de l'état réel à chaque lancement : relancer une exécution
// interrompue ou partiellement en échec ne refait que ce qui reste.
import { randomUUID } from 'crypto'
import { and, desc, eq, sql } from 'drizzle-orm'
import type {
  ChecklistQuickState,
  DomainCutoverInventory,
  DomainCutoverRunKind,
  DomainCutoverRunRecord,
  DomainCutoverActionRecord,
  DomainCutoverObjectKind,
} from '@dsi-app/shared'
import { getDb } from '../../db/index'
import { mapLimit } from '../../lib/mapLimit'
import { domainCutoverRuns, domainCutoverActions, type DomainCutoverRun } from './schema'
import { graphGet, graphList, graphPatch, graphDelete, invokeExchange } from '../../integrations/microsoft/onelaAdmin'
import {
  isOnDomain,
  normalizeRecipient,
  domainAddressesOf,
  domainSipAddressesOf,
  planRecipient,
  planUser,
  type CutoverContext,
  type EntraUser,
  type ExoRecipient,
  type PlannedChange,
} from './plan'

export const CUTOVER_DOMAIN = (process.env['CUTOVER_DOMAIN'] ?? 'onela.com').toLowerCase()
const ROUTING_DOMAIN = `${process.env['TRANSITION_DOMAIN_PREFIX'] ?? 'mig'}.${CUTOVER_DOMAIN}`
/** Une exécution sans battement depuis ce délai a été coupée (redémarrage du conteneur). */
const STALE_MS = 5 * 60_000
/** Pause entre les UPN et Exchange : le temps que le nouvel UPN arrive dans Exchange. */
const REPLICATION_WAIT_MS = 2 * 60_000

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class CutoverError extends Error {
  constructor(
    message: string,
    readonly httpStatus: 400 | 409 = 400
  ) {
    super(message)
  }
}

// ── Lecture du tenant ONELA ──────────────────────────────────────────────────

interface Org {
  id: string
  displayName: string
  onPremisesSyncEnabled: boolean | null
  onPremisesLastSyncDateTime: string | null
  verifiedDomains: Array<{ name: string; isInitial: boolean }>
}

async function loadOrg(): Promise<Org & { initialDomain: string }> {
  const { value } = await graphGet<{ value: Org[] }>(
    '/organization?$select=id,displayName,onPremisesSyncEnabled,onPremisesLastSyncDateTime,verifiedDomains'
  )
  const org = value[0]
  if (!org) throw new Error('Organisation ONELA introuvable')
  const initialDomain = org.verifiedDomains.find((d) => d.isInitial)?.name.toLowerCase()
  if (!initialDomain) throw new Error('Domaine initial du tenant ONELA introuvable')
  // Garde-fou : ces identifiants doivent viser le tenant ONELA, jamais Ouihelp.
  const expected = (process.env['ONELA_INITIAL_DOMAIN'] ?? 'onelaservices.onmicrosoft.com').toLowerCase()
  if (initialDomain !== expected) {
    throw new Error(`Le domaine initial du tenant est ${initialDomain}, pas ${expected} : mauvais tenant`)
  }
  return { ...org, initialDomain }
}

async function loadRecipients(): Promise<ExoRecipient[]> {
  const raw = await invokeExchange('Get-Recipient', { ResultSize: 'Unlimited' })
  return raw.map((r) => normalizeRecipient(r)).filter((r): r is ExoRecipient => r !== null)
}

async function loadUsers(): Promise<EntraUser[]> {
  return graphList<EntraUser>('/users?$select=id,displayName,userPrincipalName,onPremisesSyncEnabled&$top=999')
}

interface DeletedUser {
  id: string
  displayName: string | null
  userPrincipalName: string | null
}

async function loadDeletedUsers(): Promise<DeletedUser[]> {
  const all = await graphList<DeletedUser>(
    '/directory/deletedItems/microsoft.graph.user?$select=id,displayName,userPrincipalName&$top=999'
  )
  // L'UPN d'un compte supprimé est préfixé de son id, le domaine ne change pas
  return all.filter((u) => isOnDomain(u.userPrincipalName, CUTOVER_DOMAIN))
}

interface App {
  displayName: string
  appId: string
  identifierUris: string[]
}

async function loadApps(): Promise<App[]> {
  const all = await graphList<App>('/applications?$select=displayName,appId,identifierUris&$top=999')
  const needle = CUTOVER_DOMAIN.toLowerCase()
  return all.filter((a) => (a.identifierUris ?? []).some((u) => u.toLowerCase().includes(needle)))
}

const recipientConcerned = (r: ExoRecipient) =>
  isOnDomain(r.primarySmtpAddress, CUTOVER_DOMAIN) ||
  domainAddressesOf(r, CUTOVER_DOMAIN).length > 0 ||
  domainSipAddressesOf(r, CUTOVER_DOMAIN).length > 0

// ── Inventaire / vérification ────────────────────────────────────────────────

/** État léger pour la coche automatique à l'ouverture de la check-list : synchro et domaines seulement. */
export async function getQuickState(): Promise<ChecklistQuickState> {
  const [org, domains] = await Promise.all([loadOrg(), graphList<{ id: string }>('/domains?$select=id')])
  const ids = domains.map((d) => d.id.toLowerCase())
  return {
    sync: { enabled: org.onPremisesSyncEnabled === true, lastSyncAt: org.onPremisesLastSyncDateTime },
    subdomains: ids.filter((d) => d.endsWith(`.${CUTOVER_DOMAIN}`)),
    domainPresent: ids.includes(CUTOVER_DOMAIN),
  }
}

export async function getInventory(): Promise<DomainCutoverInventory> {
  const org = await loadOrg()
  const warnings: string[] = []

  const domains = await graphList<{ id: string }>('/domains?$select=id')
  const ids = domains.map((d) => d.id.toLowerCase())
  const domainPresent = ids.includes(CUTOVER_DOMAIN)
  const subdomains = ids.filter((d) => d.endsWith(`.${CUTOVER_DOMAIN}`))

  const references = new Map<string, number>()
  let referencesRead = true
  if (domainPresent) {
    try {
      const refs = await graphList<{ '@odata.type'?: string }>(`/domains/${CUTOVER_DOMAIN}/domainNameReferences`)
      for (const r of refs) {
        const type = (r['@odata.type'] ?? 'objet').replace('#microsoft.graph.', '')
        references.set(type, (references.get(type) ?? 0) + 1)
      }
    } catch (e) {
      referencesRead = false
      warnings.push(`Références du domaine non lues : ${errMsg(e)}`)
    }
  }

  const recipients = new Map<string, { count: number; dirSynced: number }>()
  let sipAddresses = 0
  try {
    for (const r of (await loadRecipients()).filter(recipientConcerned)) {
      sipAddresses += domainSipAddressesOf(r, CUTOVER_DOMAIN).length
      const cur = recipients.get(r.type) ?? { count: 0, dirSynced: 0 }
      cur.count++
      if (r.isDirSynced) cur.dirSynced++
      recipients.set(r.type, cur)
    }
  } catch (e) {
    warnings.push(`Destinataires Exchange non lus : ${errMsg(e)}`)
  }

  const users = (await loadUsers()).filter((u) => isOnDomain(u.userPrincipalName, CUTOVER_DOMAIN))
  let deletedUsers = 0
  try {
    deletedUsers = (await loadDeletedUsers()).length
  } catch (e) {
    warnings.push(`Corbeille Entra non lue : ${errMsg(e)}`)
  }
  let applications: App[] = []
  try {
    applications = await loadApps()
  } catch (e) {
    warnings.push(`Applications non lues (Application.Read.All) : ${errMsg(e)}`)
  }

  const refTotal = [...references.values()].reduce((a, b) => a + b, 0)
  const recTotal = [...recipients.values()].reduce((a, b) => a + b.count, 0)
  const blockers: string[] = []
  if (domainPresent) {
    if (org.onPremisesSyncEnabled) blockers.push('Synchro Entra Connect encore active')
    for (const s of subdomains) blockers.push(`Sous-domaine ${s} encore déclaré : à retirer avant ${CUTOVER_DOMAIN}`)
    if (refTotal > 0) blockers.push(`${refTotal} objet(s) Entra référencent encore ${CUTOVER_DOMAIN}`)
    if (recTotal > 0) blockers.push(`${recTotal} destinataire(s) Exchange portent encore une adresse @${CUTOVER_DOMAIN}`)
    if (deletedUsers > 0) blockers.push(`${deletedUsers} compte(s) supprimé(s) encore sur le domaine dans la corbeille Entra`)
    if (applications.length > 0) blockers.push(`${applications.length} application(s) utilisent le domaine dans un URI d’identifiant`)
  }

  return {
    generatedAt: new Date().toISOString(),
    tenant: { displayName: org.displayName, initialDomain: org.initialDomain },
    domain: CUTOVER_DOMAIN,
    domainPresent,
    sync: { enabled: org.onPremisesSyncEnabled === true, lastSyncAt: org.onPremisesLastSyncDateTime },
    subdomains,
    references: [...references].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count),
    referencesRead,
    recipients: [...recipients].map(([type, v]) => ({ type, ...v })).sort((a, b) => b.count - a.count),
    upnUsers: { total: users.length, dirSynced: users.filter((u) => u.onPremisesSyncEnabled).length },
    deletedUsers,
    sipAddresses,
    applications,
    warnings,
    blockers,
  }
}

// ── Exécutions ───────────────────────────────────────────────────────────────

interface PlanItem {
  objectKind: DomainCutoverObjectKind
  objectType: string | null
  objectId: string | null
  objectName: string
  change: PlannedChange
}

/** Plan complet, dans l'ordre d'exécution (UPN, Exchange, corbeille, applications). */
async function buildPlan(kind: DomainCutoverRunKind, setPhase: (p: string) => Promise<void>) {
  await setPhase('Lecture du tenant ONELA')
  const org = await loadOrg()
  const ctx: CutoverContext = {
    domain: CUTOVER_DOMAIN,
    initialDomain: org.initialDomain,
    routingDomain: ROUTING_DOMAIN,
    previewSynced: kind === 'simulation' && org.onPremisesSyncEnabled === true,
  }
  const [recipients, users] = await Promise.all([loadRecipients(), loadUsers()])
  const deleted = await loadDeletedUsers().catch(() => [] as DeletedUser[])
  const apps = await loadApps().catch(() => [] as App[])

  const takenAddresses = new Map<string, string>()
  for (const r of recipients) {
    for (const p of r.emailAddresses) {
      const m = /^smtp:(.+)$/i.exec(p)
      if (m) takenAddresses.set(m[1]!.trim().toLowerCase(), r.id)
    }
  }
  const takenUpns = new Map(users.map((u) => [u.userPrincipalName.toLowerCase(), u.id]))
  const routingIds = new Set(
    recipients
      .filter((r) => r.entraId && r.externalEmailAddress && isOnDomain(r.externalEmailAddress, ROUTING_DOMAIN))
      .map((r) => r.entraId!)
  )

  const userItems: PlanItem[] = []
  for (const u of users) {
    const change = planUser(u, ctx, takenUpns, routingIds)
    if (change) userItems.push({ objectKind: 'user', objectType: 'User', objectId: u.id, objectName: `${u.displayName ?? ''} <${u.userPrincipalName}>`, change })
  }
  const recipientItems: PlanItem[] = []
  for (const r of recipients) {
    const change = planRecipient(r, ctx, takenAddresses)
    if (change) recipientItems.push({ objectKind: 'recipient', objectType: r.type, objectId: r.id, objectName: `${r.displayName} <${r.primarySmtpAddress}>`, change })
  }
  const otherItems: PlanItem[] = [
    ...deleted.map((d) => ({
      objectKind: 'deleted_user' as const,
      objectType: 'DeletedUser',
      objectId: d.id,
      objectName: `${d.displayName ?? ''} <${d.userPrincipalName}>`,
      change: {
        status: 'planned' as const,
        action: 'suppression définitive (corbeille Entra)',
        before: d.userPrincipalName,
        after: null,
        detail: 'compte supprimé qui bloque le retrait du domaine',
        exec: { kind: 'graph-delete' as const, path: `/directory/deletedItems/${d.id}` },
      },
    })),
    ...apps.map((a) => ({
      objectKind: 'application' as const,
      objectType: 'Application',
      objectId: a.appId,
      objectName: a.displayName,
      change: {
        status: 'manual' as const,
        action: 'URI d’identifiant à modifier à la main',
        before: a.identifierUris.join(' '),
        after: null,
        detail: null,
      },
    })),
  ]
  return { org, userItems, recipientItems, otherItems }
}

let activeRunId: string | null = null

function toRecord(r: DomainCutoverRun): DomainCutoverRunRecord {
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    phase: r.phase,
    total: r.total,
    processed: r.processed,
    success: r.success,
    errors: r.errors,
    skipped: r.skipped,
    manual: r.manual,
    initiatedBy: r.initiatedBy,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
    errorDetails: r.errorDetails,
  }
}

/** Une exécution « running » qui ne bat plus (conteneur redémarré) passe en « interrupted ». */
async function markStale(run: DomainCutoverRun): Promise<DomainCutoverRun> {
  if (run.status !== 'running' || run.id === activeRunId) return run
  if (Date.now() - run.heartbeatAt.getTime() < STALE_MS) return run
  const db = getDb()
  await db
    .update(domainCutoverRuns)
    .set({ status: 'interrupted', finishedAt: new Date(), errorDetails: 'Interrompue (redémarrage de l’application). Relancer reprend ce qui reste.' })
    .where(and(eq(domainCutoverRuns.id, run.id), eq(domainCutoverRuns.status, 'running')))
  return { ...run, status: 'interrupted' }
}

export async function listRuns(): Promise<DomainCutoverRunRecord[]> {
  const db = getDb()
  const rows = await db.select().from(domainCutoverRuns).orderBy(desc(domainCutoverRuns.startedAt)).limit(30)
  return (await Promise.all(rows.map(markStale))).map(toRecord)
}

export async function getRun(id: string): Promise<{ run: DomainCutoverRunRecord; actions: DomainCutoverActionRecord[] } | null> {
  const db = getDb()
  const [row] = await db.select().from(domainCutoverRuns).where(eq(domainCutoverRuns.id, id))
  if (!row) return null
  const actions = await db
    .select()
    .from(domainCutoverActions)
    .where(eq(domainCutoverActions.runId, id))
    .orderBy(domainCutoverActions.createdAt)
  return {
    run: toRecord(await markStale(row)),
    actions: actions.map((a) => ({
      id: a.id,
      objectKind: a.objectKind,
      objectType: a.objectType,
      objectName: a.objectName,
      action: a.action,
      before: a.before,
      after: a.after,
      status: a.status,
      detail: a.detail,
      createdAt: a.createdAt.toISOString(),
    })),
  }
}

async function assertNoActiveRun() {
  if (activeRunId) throw new CutoverError('Une exécution est déjà en cours', 409)
  const db = getDb()
  const running = await db.select().from(domainCutoverRuns).where(eq(domainCutoverRuns.status, 'running'))
  for (const r of running) {
    if ((await markStale(r)).status === 'running') throw new CutoverError('Une exécution est déjà en cours', 409)
  }
}

export async function startRun(kind: DomainCutoverRunKind, initiatedBy: string): Promise<string> {
  await assertNoActiveRun()
  if (kind === 'execution') {
    const org = await loadOrg()
    if (org.onPremisesSyncEnabled) {
      throw new CutoverError('Synchro Entra Connect encore active : la désactiver et attendre la conversion des objets avant d’exécuter.')
    }
  }
  const id = randomUUID()
  await getDb().insert(domainCutoverRuns).values({ id, kind, status: 'running', initiatedBy, phase: 'Démarrage' })
  activeRunId = id
  console.log(`[domain-cutover] ${kind} ${id} lancée par ${initiatedBy}`)
  void runInBackground(id, kind).finally(() => {
    if (activeRunId === id) activeRunId = null
  })
  return id
}

async function runInBackground(runId: string, kind: DomainCutoverRunKind) {
  const db = getDb()
  const counters = { processed: 0, success: 0, errors: 0, skipped: 0, manual: 0 }
  const setPhase = async (phase: string) => {
    await db.update(domainCutoverRuns).set({ phase, heartbeatAt: new Date() }).where(eq(domainCutoverRuns.id, runId))
  }
  const flush = async () => {
    await db.update(domainCutoverRuns).set({ ...counters, heartbeatAt: new Date() }).where(eq(domainCutoverRuns.id, runId))
  }

  const record = async (item: PlanItem, status: DomainCutoverActionRecord['status'], detail: string | null) => {
    await db.insert(domainCutoverActions).values({
      id: randomUUID(),
      runId,
      objectKind: item.objectKind,
      objectType: item.objectType,
      objectId: item.objectId,
      objectName: item.objectName.slice(0, 500),
      action: item.change.action.slice(0, 120),
      before: item.change.before,
      after: item.change.after,
      status,
      detail,
    })
    counters.processed++
    if (status === 'success') counters.success++
    else if (status === 'error') counters.errors++
    else if (status === 'skipped') counters.skipped++
    else if (status === 'manual') counters.manual++
    if (counters.processed % 5 === 0) await flush()
  }

  const apply = async (item: PlanItem) => {
    const { change } = item
    if (kind === 'simulation' || !change.exec || change.status !== 'planned') {
      await record(item, change.status, change.detail)
      return
    }
    try {
      const ex = change.exec
      if (ex.kind === 'exchange') await invokeExchange(ex.cmdlet, ex.params)
      else if (ex.kind === 'graph-patch') await graphPatch(ex.path, ex.body)
      else await graphDelete(ex.path)
      await record(item, 'success', change.detail)
    } catch (e) {
      let msg = errMsg(e).slice(0, 1000)
      if (/privileg|Insufficient privileges/i.test(msg) && item.objectKind === 'user') {
        msg += ' — compte avec un rôle d’administration : attribuer le rôle « Administrateur de rôle privilégié » à l’application ONELA, ou le renommer à la main.'
      }
      await record(item, 'error', msg)
    }
  }

  try {
    const plan = await buildPlan(kind, setPhase)
    const total = plan.userItems.length + plan.recipientItems.length + plan.otherItems.length
    await db.update(domainCutoverRuns).set({ total }).where(eq(domainCutoverRuns.id, runId))

    await setPhase('1/3 UPN des comptes Entra')
    await mapLimit(plan.userItems, 4, apply)
    await flush()

    if (kind === 'execution' && plan.userItems.some((i) => i.change.status === 'planned') && plan.recipientItems.length > 0) {
      await setPhase('Attente de la réplication Entra → Exchange (2 min)')
      await sleep(REPLICATION_WAIT_MS)
    }

    await setPhase('2/3 Destinataires Exchange')
    await mapLimit(plan.recipientItems, 3, apply)
    await flush()

    await setPhase('3/3 Corbeille Entra et applications')
    await mapLimit(plan.otherItems, 4, apply)

    await db
      .update(domainCutoverRuns)
      .set({ ...counters, status: 'done', phase: 'Terminé', finishedAt: new Date(), heartbeatAt: new Date() })
      .where(eq(domainCutoverRuns.id, runId))
    console.log(`[domain-cutover] ${kind} ${runId} terminée : ${JSON.stringify(counters)}`)
  } catch (e) {
    console.error(`[domain-cutover] ${kind} ${runId} en échec :`, errMsg(e))
    await db
      .update(domainCutoverRuns)
      .set({ ...counters, status: 'error', errorDetails: errMsg(e).slice(0, 2000), finishedAt: new Date(), heartbeatAt: new Date() })
      .where(eq(domainCutoverRuns.id, runId))
  }
}

// ── Retrait du domaine ───────────────────────────────────────────────────────

export async function removeDomain(initiatedBy: string): Promise<string> {
  await assertNoActiveRun()
  const inv = await getInventory()
  if (!inv.domainPresent) throw new CutoverError(`${CUTOVER_DOMAIN} n’est plus déclaré dans le tenant ONELA`)
  if (inv.warnings.length > 0) {
    throw new CutoverError(`Vérification incomplète, retrait refusé : ${inv.warnings.join(' ; ')}`)
  }
  if (inv.blockers.length > 0) throw new CutoverError(`Retrait impossible : ${inv.blockers.join(' ; ')}`)

  const db = getDb()
  const runId = randomUUID()
  await db.insert(domainCutoverRuns).values({ id: runId, kind: 'execution', status: 'running', initiatedBy, phase: 'Retrait du domaine', total: 1 })
  let status: 'success' | 'error' = 'success'
  let detail: string | null = null
  try {
    await graphDelete(`/domains/${CUTOVER_DOMAIN}`)
  } catch (e) {
    status = 'error'
    detail = errMsg(e).slice(0, 1000)
  }
  await db.insert(domainCutoverActions).values({
    id: randomUUID(),
    runId,
    objectKind: 'domain',
    objectType: 'Domain',
    objectId: CUTOVER_DOMAIN,
    objectName: CUTOVER_DOMAIN,
    action: 'retrait du domaine du tenant ONELA',
    before: inv.tenant.displayName,
    after: null,
    status,
    detail,
  })
  await db
    .update(domainCutoverRuns)
    .set({
      status: status === 'success' ? 'done' : 'error',
      phase: 'Terminé',
      processed: 1,
      success: status === 'success' ? 1 : 0,
      errors: status === 'error' ? 1 : 0,
      errorDetails: detail,
      finishedAt: new Date(),
      heartbeatAt: sql`now()`,
    })
    .where(eq(domainCutoverRuns.id, runId))
  console.log(`[domain-cutover] retrait de ${CUTOVER_DOMAIN} par ${initiatedBy} : ${status}${detail ? ` (${detail})` : ''}`)
  if (status === 'error') throw new CutoverError(`Microsoft a refusé le retrait : ${detail}`)
  return runId
}
