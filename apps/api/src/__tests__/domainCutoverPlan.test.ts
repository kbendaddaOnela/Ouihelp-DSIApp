// Module « Bascule onela.com » : calcul du plan objet par objet (sans réseau).
//   pnpm --filter @dsi-app/api test
import { test } from 'node:test'
import assert from 'node:assert/strict'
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
