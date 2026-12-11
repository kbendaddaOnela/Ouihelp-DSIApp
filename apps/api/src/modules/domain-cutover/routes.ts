// Module « Bascule onela.com » (/api/domain-cutover).
//
// Lecture (inventaire, couverture Google, historique) : migration:read.
// Exécution réelle et retrait du domaine : domain-cutover:execute (admin), avec le nom du
// domaine tapé à la main en confirmation. Une simulation ne modifie rien : migration:write.
import { Hono } from 'hono'
import type { StartDomainCutoverRunRequest, RemoveDomainRequest, UpdateChecklistItemRequest } from '@dsi-app/shared'
import { hasPermission, DOMAIN_CUTOVER_CHECKLIST_IDS } from '@dsi-app/shared'
import { authMiddleware } from '../../middleware/auth'
import { loadUserRole, requirePermission } from '../../middleware/rbac'
import type { RbacVariables } from '../../middleware/rbac'
import { computeCoverage, fixCoverageAliases } from './coverage'
import { applyAutoChecks, applyQuickAutoChecks, getChecklist, updateChecklistItem } from './checklist'
import { CUTOVER_DOMAIN, CutoverError, getInventory, getRun, listRuns, removeDomain, startRun } from './service'

export const domainCutoverRouter = new Hono<{ Variables: RbacVariables }>()

domainCutoverRouter.use('*', authMiddleware, loadUserRole)

domainCutoverRouter.onError((err, c) => {
  if (err instanceof CutoverError) return c.json({ error: 'Bad Request', message: err.message }, err.httpStatus)
  console.error('[domain-cutover]', err)
  return c.json({ error: 'Internal Server Error', message: err.message }, 500)
})

const sameDomain = (v: unknown) => typeof v === 'string' && v.trim().toLowerCase() === CUTOVER_DOMAIN

// Chaque inventaire ou contrôle coche dans la check-list les étapes qu'il prouve.
domainCutoverRouter.get('/inventory', requirePermission('migration:read'), async (c) => {
  const inventory = await getInventory()
  await applyAutoChecks({ inventory })
  return c.json(inventory)
})

// Lent (une lecture Google par adresse) : appelé à la demande.
domainCutoverRouter.get('/coverage', requirePermission('migration:read'), async (c) => {
  const coverage = await computeCoverage()
  await applyAutoChecks({ coverage })
  return c.json(coverage)
})

// Pose en alias Google des adresses refusées : { dryRun: true } pour le plan seul.
domainCutoverRouter.post('/coverage/aliases', requirePermission('migration:write'), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { dryRun?: unknown }
  const result = await fixCoverageAliases(body.dryRun !== false, c.get('dbUser').email)
  return c.json(result)
})

domainCutoverRouter.get('/runs', requirePermission('migration:read'), async (c) => c.json({ runs: await listRuns() }))

domainCutoverRouter.get('/runs/:id', requirePermission('migration:read'), async (c) => {
  const detail = await getRun(c.req.param('id'))
  if (!detail) return c.json({ error: 'Not Found', message: 'Exécution introuvable' }, 404)
  return c.json(detail)
})

domainCutoverRouter.post('/runs', requirePermission('migration:write'), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Partial<StartDomainCutoverRunRequest>
  const kind = body.kind === 'execution' ? 'execution' : 'simulation'
  if (kind === 'execution') {
    if (!hasPermission(c.get('userRole'), 'domain-cutover:execute')) {
      return c.json({ error: 'Forbidden', message: 'Permission manquante : domain-cutover:execute' }, 403)
    }
    if (!sameDomain(body.confirm)) {
      return c.json({ error: 'Bad Request', message: `Confirmation invalide : taper ${CUTOVER_DOMAIN}` }, 400)
    }
  }
  const id = await startRun(kind, c.get('dbUser').email)
  return c.json({ id }, 202)
})

domainCutoverRouter.post('/remove-domain', requirePermission('domain-cutover:execute'), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Partial<RemoveDomainRequest>
  if (!sameDomain(body.confirm)) {
    return c.json({ error: 'Bad Request', message: `Confirmation invalide : taper ${CUTOVER_DOMAIN}` }, 400)
  }
  await removeDomain(c.get('dbUser').email)
  await updateChecklistItem('domain-remove', true, undefined, c.get('dbUser').email).catch((e) =>
    console.error('[domain-cutover] coche du retrait impossible', e)
  )
  return c.json({
    ok: true,
    message: `${CUTOVER_DOMAIN} retiré du tenant ONELA. Il peut être ajouté au tenant Ouihelp (la libération peut prendre quelques minutes).`,
  })
})

// ── Check-list de bascule (état partagé par l'équipe) ──

domainCutoverRouter.get('/checklist', requirePermission('migration:read'), async (c) => {
  await applyQuickAutoChecks()
  return c.json({ items: await getChecklist() })
})

domainCutoverRouter.put('/checklist/:itemId', requirePermission('migration:write'), async (c) => {
  const itemId = c.req.param('itemId')
  if (!DOMAIN_CUTOVER_CHECKLIST_IDS.has(itemId)) {
    return c.json({ error: 'Not Found', message: 'Étape inconnue' }, 404)
  }
  const body = (await c.req.json().catch(() => ({}))) as Partial<UpdateChecklistItemRequest>
  if (typeof body.done !== 'boolean') return c.json({ error: 'Bad Request', message: 'done (booléen) attendu' }, 400)
  const note = typeof body.note === 'string' ? body.note.slice(0, 2000) : body.note === null ? null : undefined
  return c.json(await updateChecklistItem(itemId, body.done, note, c.get('dbUser').email))
})
