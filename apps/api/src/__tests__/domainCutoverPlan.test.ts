// Module « Bascule onela.com » : calcul du plan objet par objet (sans réseau).
//   pnpm --filter @dsi-app/api test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { DomainCutoverInventory } from '@dsi-app/shared'
import {
  normalizeRecipient,
  planRecipient,
  planUser,
  type CutoverContext,
  type ExoRecipient,
} from '../modules/domain-cutover/plan'

const ctx: CutoverContext = {
  domain: 'onela.com',
  initialDomain: 'onelaservices.onmicrosoft.com',
  routingDomain: 'mig.onela.com',
  previewSynced: false,
}

const mailbox = (over: Partial<ExoRecipient> = {}): ExoRecipient => ({
  id: 'mbx-1',
  entraId: 'user-1',
  displayName: 'Audrey REGOUFFRE',
  primarySmtpAddress: 'AREGOUFFRE@onela.com',
  type: 'UserMailbox',
  emailAddresses: [
    'SMTP:AREGOUFFRE@onela.com',
    'smtp:audrey.regouffre@onela.com',
    'smtp:AREGOUFFRE@onelaservices.onmicrosoft.com',
    'smtp:audrey.regouffre@onela.fr',
    'X500:/o=ExchangeLabs/ou=x/cn=Recipients/cn=abc',
    'SPO:SPO_1234@SPO_tenant',
  ],
  isDirSynced: false,
  externalEmailAddress: null,
  ...over,
})

test('boîte : adresse principale promue sur onmicrosoft, toutes les adresses onela.com retirées', () => {
  const p = planRecipient(mailbox(), ctx, new Map())!
  assert.equal(p.status, 'planned')
  // L'adresse onmicrosoft existante est réutilisée telle quelle (pas de doublon de casse)
  assert.equal(p.after, 'AREGOUFFRE@onelaservices.onmicrosoft.com')
  assert.ok(p.exec && p.exec.kind === 'exchange')
  assert.equal(p.exec.cmdlet, 'Set-Mailbox')
  assert.deepEqual(p.exec.params['EmailAddresses'], [
    'SMTP:AREGOUFFRE@onelaservices.onmicrosoft.com',
    'smtp:audrey.regouffre@onela.fr',
    'X500:/o=ExchangeLabs/ou=x/cn=Recipients/cn=abc',
    'SPO:SPO_1234@SPO_tenant',
  ])
  assert.equal(p.exec.params['Identity'], 'mbx-1')
})

test('boîte sans adresse onmicrosoft : nouvelle adresse en minuscules', () => {
  const p = planRecipient(
    mailbox({ emailAddresses: ['SMTP:JGLAB@onela.com', 'smtp:joanna.glab@onela.com'], primarySmtpAddress: 'JGLAB@onela.com' }),
    ctx,
    new Map()
  )!
  assert.equal(p.after, 'jglab@onelaservices.onmicrosoft.com')
  assert.ok(p.exec && p.exec.kind === 'exchange')
  assert.deepEqual(p.exec.params['EmailAddresses'], ['SMTP:jglab@onelaservices.onmicrosoft.com'])
})

test('objet sans adresse onela.com : rien à faire', () => {
  const r = mailbox({ primarySmtpAddress: 'x@onela.fr', emailAddresses: ['SMTP:x@onela.fr', 'smtp:x@test-mig.onela.com'] })
  assert.equal(planRecipient(r, ctx, new Map()), null)
})

test('principale hors domaine : seuls les alias onela.com sont retirés', () => {
  const r = mailbox({ primarySmtpAddress: 'boite@onela.fr', emailAddresses: ['SMTP:boite@onela.fr', 'smtp:boite@onela.com'] })
  const p = planRecipient(r, ctx, new Map())!
  assert.equal(p.after, 'boite@onela.fr')
  assert.ok(p.exec && p.exec.kind === 'exchange')
  assert.deepEqual(p.exec.params['EmailAddresses'], ['SMTP:boite@onela.fr'])
})

test('conflit : nouvelle adresse déjà portée par un autre objet', () => {
  const r = mailbox({ emailAddresses: ['SMTP:AREGOUFFRE@onela.com'] })
  const p = planRecipient(r, ctx, new Map([['aregouffre@onelaservices.onmicrosoft.com', 'autre']]))!
  assert.equal(p.status, 'manual')
  assert.equal(p.exec, undefined)
})

test('MailUser de routage vers mig.onela.com : supprimé', () => {
  const r = mailbox({
    type: 'MailUser',
    primarySmtpAddress: 'nouveau.arrivant@onela.com',
    emailAddresses: ['SMTP:nouveau.arrivant@onela.com'],
    externalEmailAddress: 'nouveau.arrivant@mig.onela.com',
  })
  const p = planRecipient(r, ctx, new Map())!
  assert.ok(p.exec && p.exec.kind === 'exchange')
  assert.equal(p.exec.cmdlet, 'Remove-MailUser')
})

test('objet synchronisé : ignoré en exécution, montré en simulation pendant la synchro', () => {
  const r = mailbox({ isDirSynced: true })
  assert.equal(planRecipient(r, ctx, new Map())!.status, 'skipped')
  assert.equal(planRecipient(r, { ...ctx, previewSynced: true }, new Map())!.status, 'planned')
})

test('groupe de distribution : Set-DistributionGroup sans contrôle du gestionnaire', () => {
  const r = mailbox({ type: 'MailUniversalDistributionGroup', primarySmtpAddress: 'direction@onela.com', emailAddresses: ['SMTP:direction@onela.com'] })
  const p = planRecipient(r, ctx, new Map())!
  assert.ok(p.exec && p.exec.kind === 'exchange')
  assert.equal(p.exec.cmdlet, 'Set-DistributionGroup')
  assert.equal(p.exec.params['BypassSecurityGroupManagerCheck'], true)
})

test('contact dont la principale est sur le domaine : à la main', () => {
  const r = mailbox({ type: 'MailContact', primarySmtpAddress: 'c@onela.com', emailAddresses: ['SMTP:c@onela.com'] })
  assert.equal(planRecipient(r, ctx, new Map())!.status, 'manual')
})

test('normalizeRecipient : ExternalEmailAddress débarrassé du préfixe SMTP', () => {
  const r = normalizeRecipient({
    ExchangeObjectId: 'abc',
    PrimarySmtpAddress: 'a@onela.com',
    RecipientTypeDetails: 'MailUser',
    EmailAddresses: ['SMTP:a@onela.com'],
    ExternalEmailAddress: 'SMTP:a@mig.onela.com',
    IsDirSynced: false,
  })!
  assert.equal(r.externalEmailAddress, 'a@mig.onela.com')
  assert.equal(normalizeRecipient({ DisplayName: 'sans id' }), null)
})

test('UPN : renommé en minuscules sur le domaine initial, conflits et routage écartés', () => {
  const u = { id: 'u1', displayName: 'A', userPrincipalName: 'AREGOUFFRE@onela.com', onPremisesSyncEnabled: null }
  const p = planUser(u, ctx, new Map(), new Set())!
  assert.equal(p.after, 'aregouffre@onelaservices.onmicrosoft.com')
  assert.ok(p.exec && p.exec.kind === 'graph-patch')
  assert.deepEqual(p.exec.body, { userPrincipalName: 'aregouffre@onelaservices.onmicrosoft.com' })

  assert.equal(planUser(u, ctx, new Map([['aregouffre@onelaservices.onmicrosoft.com', 'u2']]), new Set())!.status, 'manual')
  assert.equal(planUser(u, ctx, new Map(), new Set(['u1']))!.status, 'skipped')
  assert.equal(planUser({ ...u, userPrincipalName: 'a@onela.fr' }, ctx, new Map(), new Set()), null)
})

test('check-list : identifiants uniques et compatibles avec la colonne item_id', async () => {
  const { DOMAIN_CUTOVER_CHECKLIST, DOMAIN_CUTOVER_CHECKLIST_IDS } = await import('@dsi-app/shared')
  const ids = DOMAIN_CUTOVER_CHECKLIST.flatMap((p) => p.items.map((i) => i.id))
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(DOMAIN_CUTOVER_CHECKLIST_IDS.size, ids.length)
  for (const id of ids) assert.ok(id.length <= 64 && /^[a-z0-9-]+$/.test(id), id)
})

test('check-list : coche ce que l’inventaire prouve, ne retire jamais une coche manuelle', async () => {
  const { planChecklistAutoUpdates, CHECKLIST_AUTO_BY } = await import('@dsi-app/shared')
  const inv = (over: Partial<DomainCutoverInventory>): DomainCutoverInventory => ({
    generatedAt: '2026-12-08T00:00:00Z',
    tenant: { displayName: 'ONELA', initialDomain: 'onelaservices.onmicrosoft.com' },
    domain: 'onela.com',
    domainPresent: true,
    sync: { enabled: false, lastSyncAt: null },
    subdomains: [],
    references: [],
    referencesRead: true,
    recipients: [],
    upnUsers: { total: 0, dirSynced: 0 },
    deletedUsers: 0,
    sipAddresses: 0,
    applications: [],
    warnings: [],
    blockers: ['x'],
    ...over,
  })

  const ticks = planChecklistAutoUpdates([], inv({}), undefined)
  const ids = ticks.map((u) => u.itemId).sort()
  assert.deepEqual(ids, ['domain-inventory', 'prep-subdomain', 'prep-sync'])
  assert.ok(ticks.every((u) => u.done))

  // Synchro réactivée : la coche auto saute, la coche manuelle reste
  const states = [
    { itemId: 'prep-sync', done: true, doneBy: CHECKLIST_AUTO_BY },
    { itemId: 'domain-inventory', done: true, doneBy: 'khalid' },
  ]
  const back = planChecklistAutoUpdates(states, inv({ sync: { enabled: true, lastSyncAt: null } }), undefined)
  assert.deepEqual(back.filter((u) => !u.done).map((u) => u.itemId), ['prep-sync'])

  // Couverture avec avertissement : pas de coche
  const cov = { generatedAt: '', totals: { total: 3, entra: 3, google: 0, manquante: 0, erreur: 0, addresses: 3, mxOk: 3, mxToConfirm: 0, mxRefused: 0, misDeCote: 0, aliasFixable: 0 }, warnings: ['Groupes Ouihelp non lus'], rows: [] }
  assert.deepEqual(planChecklistAutoUpdates([], undefined, cov), [])
  assert.deepEqual(planChecklistAutoUpdates([], undefined, { ...cov, warnings: [] }), [{ itemId: 'prep-coverage', done: true }])
})

test('check-list : la couverture ne coche pas si Gmail refusera ou si c’est à confirmer', async () => {
  const { planChecklistAutoUpdates } = await import('@dsi-app/shared')
  const base = { total: 3, entra: 3, google: 0, manquante: 0, erreur: 0, addresses: 3, mxOk: 2, mxToConfirm: 0, mxRefused: 1, misDeCote: 0, aliasFixable: 0 }
  const cov = (totals: typeof base) => ({ generatedAt: '', totals, warnings: [], rows: [] })
  assert.deepEqual(planChecklistAutoUpdates([], undefined, cov(base)), [])
  assert.deepEqual(planChecklistAutoUpdates([], undefined, cov({ ...base, mxRefused: 0, mxToConfirm: 1 })), [])
})

test('renommage : les adresses SIP @onela.com sont retirées, les autres gardées', () => {
  const r = mailbox({
    primarySmtpAddress: 'jdupont@onela.com',
    emailAddresses: ['SMTP:jdupont@onela.com', 'SIP:jdupont@onela.com', 'SIP:jdupont@onela.fr', 'X500:/o=ExchangeLabs/cn=x'],
  })
  const plan = planRecipient(r, ctx, new Map())
  assert.equal(plan?.status, 'planned')
  assert.ok(plan?.exec?.kind === 'exchange')
  const list = (plan.exec.params as { EmailAddresses: string[] }).EmailAddresses
  assert.ok(!list.some((p) => /^sip:.*@onela\.com$/i.test(p)))
  assert.ok(list.includes('SIP:jdupont@onela.fr'))
  assert.ok(list.includes('X500:/o=ExchangeLabs/cn=x'))
  assert.match(plan!.before!, /SIP:jdupont@onela\.com/)

  // Objet dont seule l'adresse SIP est sur le domaine : il est quand même traité
  const sipOnly = planRecipient(
    mailbox({ primarySmtpAddress: 'a@onela.fr', emailAddresses: ['SMTP:a@onela.fr', 'sip:a@onela.com'] }),
    ctx,
    new Map()
  )
  assert.equal(sipOnly?.action, 'adresses SIP du domaine retirées')
  assert.ok(sipOnly?.exec?.kind === 'exchange')
  assert.deepEqual((sipOnly.exec.params as { EmailAddresses: string[] }).EmailAddresses, ['SMTP:a@onela.fr'])
})

test('check-list : la vérification rapide ne touche que synchro, sous-domaines et retrait du domaine', async () => {
  const { planChecklistQuickUpdates, CHECKLIST_AUTO_BY } = await import('@dsi-app/shared')
  const quick = { sync: { enabled: false, lastSyncAt: null }, subdomains: [], domainPresent: true }
  const ticks = planChecklistQuickUpdates([], quick).map((u) => u.itemId).sort()
  assert.deepEqual(ticks, ['prep-subdomain', 'prep-sync'])
  // Une coche auto de l'inventaire complet n'est pas retirée par la vérification rapide
  const states = [{ itemId: 'domain-inventory', done: true, doneBy: CHECKLIST_AUTO_BY }]
  assert.ok(!planChecklistQuickUpdates(states, quick).some((u) => u.itemId === 'domain-inventory'))
  // Synchro réactivée : la coche auto est retirée, une coche manuelle reste
  const back = { ...quick, sync: { enabled: true, lastSyncAt: null } }
  const syncOf = (u: Array<{ itemId: string; done: boolean }>) => u.filter((x) => x.itemId === 'prep-sync')
  assert.deepEqual(syncOf(planChecklistQuickUpdates([{ itemId: 'prep-sync', done: true, doneBy: CHECKLIST_AUTO_BY }], back)), [
    { itemId: 'prep-sync', done: false },
  ])
  assert.deepEqual(syncOf(planChecklistQuickUpdates([{ itemId: 'prep-sync', done: true, doneBy: 'khalid' }], back)), [])
})
