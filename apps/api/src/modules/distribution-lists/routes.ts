// Listes de diffusion ONELA → Google Groups.
//
// Inventaire des listes Exchange du tenant ONELA (statiques et dynamiques), mode
// d'alimentation (filtre dynamique, membres directs, groupes imbriqués) et
// rapprochement avec l'annuaire Google. Pour une liste sans groupe Google : création
// du groupe depuis l'app, avec les adresses @onela.com de la liste en alias et, au
// choix, recopie des membres. Chaque action est tracée dans `distribution_list_actions`.

import { Hono } from 'hono'
import { desc } from 'drizzle-orm'
import { randomUUID } from 'crypto'
import { authMiddleware } from '../../middleware/auth'
import { loadUserRole, requirePermission } from '../../middleware/rbac'
import type { RbacVariables } from '../../middleware/rbac'
import { getDb } from '../../db/index'
import { distributionListActions } from './schema'
import {
  BadRequestError,
  NotFoundError,
  copyMembersToGroup,
  createGroupForList,
  entraGroupsToGoogle,
  findList,
  getEntraGroupMembers,
  getListMembers,
  linkGroupToList,
  listDistributionLists,
  searchGoogleGroups,
} from './service'
import type { OnelaList } from './matching'
import { listEntraGroups, validSources } from './entraGroups'
import type {
  CopyDistributionMembersRequest,
  CreateDistributionGroupRequest,
  DistributionListActionResult,
  DistributionListActionType,
  DistributionListGoogleGroupsResponse,
  DistributionListHistoryResponse,
  DistributionListMembersResponse,
  DistributionListsResponse,
  EntraGroupMembersResponse,
  EntraGroupsResponse,
  EntraToGoogleRequest,
  LinkDistributionGroupRequest,
} from '@dsi-app/shared'

export const distributionListsRouter = new Hono<{ Variables: RbacVariables }>()

distributionListsRouter.use('*', authMiddleware, loadUserRole)

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function statusOf(err: unknown): 400 | 404 | 502 {
  if (err instanceof BadRequestError) return 400
  if (err instanceof NotFoundError) return 404
  return 502
}

function describe(result: DistributionListActionResult): string {
  const parts: string[] = []
  if (result.created) parts.push('groupe créé')
  if (result.aliasesAdded.length) parts.push(`alias ${result.aliasesAdded.join(', ')}`)
  if (result.membersAdded || result.membersAlreadyPresent || result.membersSkipped.length) {
    parts.push(`${result.membersAdded} membre(s) ajouté(s), ${result.membersSkipped.length} non ajouté(s)`)
  }
  if (result.warnings.length) parts.push(`${result.warnings.length} avertissement(s)`)
  return parts.join(' · ').slice(0, 500) || 'aucun changement'
}

async function logAction(params: {
  list: Pick<OnelaList, 'primarySmtpAddress' | 'displayName'> | null
  listId: string
  action: DistributionListActionType
  googleGroupEmail: string
  status: 'success' | 'error'
  detail?: string | null
  errorDetails?: string | null
  initiatedBy: string
}): Promise<void> {
  try {
    await getDb()
      .insert(distributionListActions)
      .values({
        id: randomUUID(),
        listEmail: params.list?.primarySmtpAddress ?? params.listId,
        listName: params.list?.displayName ?? null,
        action: params.action,
        googleGroupEmail: params.googleGroupEmail,
        detail: params.detail ?? null,
        status: params.status,
        errorDetails: params.errorDetails ?? null,
        initiatedBy: params.initiatedBy,
      })
  } catch (err) {
    // Le journal ne doit jamais faire échouer l'action elle-même
    console.error('[distribution-lists] écriture du journal échouée:', errMsg(err))
  }
}

/** Exécute une action, la journalise (succès ou échec) et renvoie son résultat. */
async function runAction(
  action: DistributionListActionType,
  listId: string,
  groupEmail: string,
  initiatedBy: string,
  fn: () => Promise<{ list: OnelaList; result: DistributionListActionResult }>,
) {
  try {
    const { list, result } = await fn()
    await logAction({
      list,
      listId,
      action,
      googleGroupEmail: result.groupEmail,
      status: 'success',
      detail: describe(result),
      initiatedBy,
    })
    console.log(`[distribution-lists] ${action} ${list.primarySmtpAddress} → ${result.groupEmail} par ${initiatedBy}`)
    return { ok: true as const, result }
  } catch (err) {
    const list = await findList(listId).then((r) => r.list).catch(() => null)
    await logAction({ list, listId, action, googleGroupEmail: groupEmail, status: 'error', errorDetails: errMsg(err), initiatedBy })
    return { ok: false as const, err }
  }
}

// ── Inventaire ───────────────────────────────────────────────────────────────
distributionListsRouter.get('/lists', requirePermission('migration:read'), async (c) => {
  try {
    return c.json<DistributionListsResponse>(await listDistributionLists(c.req.query('refresh') === '1'))
  } catch (err) {
    console.error('[distribution-lists/lists]', errMsg(err))
    return c.json({ error: 'Inventory failed', message: errMsg(err) }, 502)
  }
})

distributionListsRouter.get('/lists/:id/members', requirePermission('migration:read'), async (c) => {
  try {
    return c.json<DistributionListMembersResponse>(await getListMembers(c.req.param('id')))
  } catch (err) {
    return c.json({ error: 'Members failed', message: errMsg(err) }, statusOf(err))
  }
})

distributionListsRouter.get('/google-groups', requirePermission('migration:read'), async (c) => {
  const q = c.req.query('q')?.trim() ?? ''
  if (q.length < 2) return c.json<DistributionListGoogleGroupsResponse>({ groups: [] })
  try {
    return c.json<DistributionListGoogleGroupsResponse>({ groups: await searchGoogleGroups(q) })
  } catch (err) {
    return c.json({ error: 'Google error', message: errMsg(err) }, 502)
  }
})

// ── Actions ──────────────────────────────────────────────────────────────────
distributionListsRouter.post('/create', requirePermission('migration:write'), async (c) => {
  const body = await c.req.json<CreateDistributionGroupRequest>()
  if (!body.listId || !body.groupEmail?.trim() || !body.name?.trim()) {
    return c.json({ error: 'Bad Request', message: 'listId, groupEmail et name sont requis' }, 400)
  }
  const sourceGroups = body.sourceGroups?.length ? validSources(body.sourceGroups) : undefined
  if (sourceGroups === null) return c.json({ error: 'Bad Request', message: 'sourceGroups invalide (1 à 20 groupes)' }, 400)
  const out = await runAction('create_group', body.listId, body.groupEmail.trim(), c.get('dbUser').email, () =>
    createGroupForList({ ...body, copyMembers: body.copyMembers === true, sourceGroups }),
  )
  if (out.ok) return c.json<DistributionListActionResult>(out.result)
  return c.json({ error: 'Creation failed', message: errMsg(out.err) }, statusOf(out.err))
})

distributionListsRouter.post('/link', requirePermission('migration:write'), async (c) => {
  const body = await c.req.json<LinkDistributionGroupRequest>()
  if (!body.listId || !body.groupEmail?.trim()) {
    return c.json({ error: 'Bad Request', message: 'listId et groupEmail sont requis' }, 400)
  }
  const out = await runAction('add_alias', body.listId, body.groupEmail.trim(), c.get('dbUser').email, () =>
    linkGroupToList(body),
  )
  if (out.ok) return c.json<DistributionListActionResult>(out.result)
  return c.json({ error: 'Alias failed', message: errMsg(out.err) }, statusOf(out.err))
})

distributionListsRouter.post('/copy-members', requirePermission('migration:write'), async (c) => {
  const body = await c.req.json<CopyDistributionMembersRequest>()
  if (!body.listId || !body.groupEmail?.trim()) {
    return c.json({ error: 'Bad Request', message: 'listId et groupEmail sont requis' }, 400)
  }
  const sourceGroups = body.sourceGroups?.length ? validSources(body.sourceGroups) : undefined
  if (sourceGroups === null) return c.json({ error: 'Bad Request', message: 'sourceGroups invalide (1 à 20 groupes)' }, 400)
  const out = await runAction('copy_members', body.listId, body.groupEmail.trim(), c.get('dbUser').email, () =>
    copyMembersToGroup({ ...body, sourceGroups }),
  )
  if (out.ok) return c.json<DistributionListActionResult>(out.result)
  return c.json({ error: 'Copy failed', message: errMsg(out.err) }, statusOf(out.err))
})

// ── Groupes Entra ONELA / Ouihelp ────────────────────────────────────────────
distributionListsRouter.get('/entra-groups', requirePermission('migration:read'), async (c) => {
  const tenant = c.req.query('tenant')
  if (tenant !== 'onela' && tenant !== 'ouihelp') return c.json({ error: 'Bad Request', message: 'tenant : onela ou ouihelp' }, 400)
  try {
    return c.json<EntraGroupsResponse>(
      await listEntraGroups(tenant, c.req.query('q') ?? '', c.req.query('cursor') || null),
    )
  } catch (err) {
    return c.json({ error: 'Graph error', message: errMsg(err) }, 502)
  }
})

distributionListsRouter.get('/entra-groups/:tenant/:id/members', requirePermission('migration:read'), async (c) => {
  const sources = validSources([{ tenant: c.req.param('tenant'), id: c.req.param('id') }])
  if (!sources) return c.json({ error: 'Bad Request', message: 'Groupe invalide' }, 400)
  return c.json<EntraGroupMembersResponse>(await getEntraGroupMembers(sources[0]!))
})

distributionListsRouter.post('/entra-to-google', requirePermission('migration:write'), async (c) => {
  const body = await c.req.json<EntraToGoogleRequest>()
  const sourceGroups = validSources(body.sourceGroups)
  if (!sourceGroups) return c.json({ error: 'Bad Request', message: 'Choisissez de 1 à 20 groupes' }, 400)
  if (!body.groupEmail?.trim() || (body.createGroup && !body.name?.trim())) {
    return c.json({ error: 'Bad Request', message: 'groupEmail (et name pour une création) requis' }, 400)
  }
  const initiatedBy = c.get('dbUser').email
  const action: DistributionListActionType = body.createGroup ? 'create_group' : 'copy_members'
  const groupEmail = body.groupEmail.trim().toLowerCase()
  // Pas de liste ici : le journal porte l'adresse du groupe et les groupes source
  const sourceLabel = `Groupes : ${sourceGroups.map((s) => `${s.tenant}/${s.id}`).join(', ')}`.slice(0, 255)
  try {
    const { names, result } = await entraGroupsToGoogle({ ...body, createGroup: body.createGroup === true, sourceGroups })
    await logAction({
      list: { primarySmtpAddress: result.groupEmail, displayName: `Groupes : ${names.join(', ')}`.slice(0, 255) },
      listId: result.groupEmail,
      action,
      googleGroupEmail: result.groupEmail,
      status: 'success',
      detail: describe(result),
      initiatedBy,
    })
    console.log(`[distribution-lists] ${action} groupes Entra → ${result.groupEmail} par ${initiatedBy}`)
    return c.json<DistributionListActionResult>(result)
  } catch (err) {
    await logAction({
      list: { primarySmtpAddress: groupEmail, displayName: sourceLabel },
      listId: groupEmail,
      action,
      googleGroupEmail: groupEmail,
      status: 'error',
      errorDetails: errMsg(err),
      initiatedBy,
    })
    return c.json({ error: 'Action failed', message: errMsg(err) }, statusOf(err))
  }
})

// ── Journal ──────────────────────────────────────────────────────────────────
distributionListsRouter.get('/history', requirePermission('migration:read'), async (c) => {
  const rows = await getDb()
    .select()
    .from(distributionListActions)
    .orderBy(desc(distributionListActions.createdAt))
    .limit(200)
  return c.json<DistributionListHistoryResponse>({
    actions: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
  })
})
