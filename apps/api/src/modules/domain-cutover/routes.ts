// Module « Bascule onela.com » (/api/domain-cutover).
//
// Lecture (inventaire, couverture Google, historique) : migration:read.
// Exécution réelle et retrait du domaine : domain-cutover:execute (admin), avec le nom du
// domaine tapé à la main en confirmation. Une simulation ne modifie rien : migration:write.
import { Hono } from 'hono'
import type { StartDomainCutoverRunRequest, RemoveDomainRequest } from '@dsi-app/shared'
import { hasPermission } from '@dsi-app/shared'
import { authMiddleware } from '../../middleware/auth'
import { loadUserRole, requirePermission } from '../../middleware/rbac'
import type { RbacVariables } from '../../middleware/rbac'
import { computeCoverage } from './coverage'
import { CUTOVER_DOMAIN, CutoverError, getInventory, getRun, listRuns, removeDomain, startRun } from './service'

export const domainCutoverRouter = new Hono<{ Variables: RbacVariables }>()

domainCutoverRouter.use('*', authMiddleware, loadUserRole)

domainCutoverRouter.onError((err, c) => {
  if (err instanceof CutoverError) return c.json({ error: 'Bad Request', message: err.message }, err.httpStatus)
  console.error('[domain-cutover]', err)
  return c.json({ error: 'Internal Server Error', message: err.message }, 500)
})

const sameDomain = (v: unknown) => typeof v === 'string' && v.trim().toLowerCase() === CUTOVER_DOMAIN

domainCutoverRouter.get('/inventory', requirePermission('migration:read'), async (c) => c.json(await getInventory()))

// Lent (une lecture Google par adresse) : appelé à la demande.
domainCutoverRouter.get('/coverage', requirePermission('migration:read'), async (c) => c.json(await computeCoverage()))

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
  return c.json({
    ok: true,
    message: `${CUTOVER_DOMAIN} retiré du tenant ONELA. Il peut être ajouté au tenant Ouihelp (la libération peut prendre quelques minutes).`,
  })
})
