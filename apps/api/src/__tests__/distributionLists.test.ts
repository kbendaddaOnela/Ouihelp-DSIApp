// Logique pure du module « Listes de diffusion » — sans réseau.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildGoogleIndex,
  feedOf,
  matchList,
  memberFromExchange,
  memberFromGraph,
  normalizeOnelaList,
  planMemberCopy,
  type OnelaList,
} from '../modules/distribution-lists/matching'

function list(raw: Record<string, unknown>, dynamic = false): OnelaList {
  const l = normalizeOnelaList({ Guid: 'g-1', DisplayName: 'Comptabilité', ...raw }, dynamic)
  assert.ok(l)
  return l
}

test('adresses ONELA : principale d’abord, autres domaines ignorés', () => {
  const l = list({
    PrimarySmtpAddress: 'Compta@onela.com',
    EmailAddresses: ['SMTP:compta@onela.com', 'smtp:comptabilite@onela.com', 'smtp:compta@onelaservices.onmicrosoft.com', 'X500:/o=x'],
  })
  assert.deepEqual(l.onelaAddresses, ['compta@onela.com', 'comptabilite@onela.com'])
})

test('après le renommage de la bascule, l’adresse ONELA est retrouvée par la partie locale', () => {
  const l = list({ PrimarySmtpAddress: 'compta@onelaservices.onmicrosoft.com', EmailAddresses: ['SMTP:compta@onelaservices.onmicrosoft.com'] })
  assert.deepEqual(l.onelaAddresses, ['compta@onela.com'])
})

test('expéditeurs externes et liste dynamique', () => {
  const l = list({ PrimarySmtpAddress: 'tous@onela.com', RequireSenderAuthenticationEnabled: false, RecipientFilter: "Department -eq 'Siège'" }, true)
  assert.equal(l.acceptsExternalSenders, true)
  assert.equal(l.recipientFilter, "Department -eq 'Siège'")
  assert.equal(l.entraId, null)
  assert.equal(feedOf(l, null), 'dynamique')
})

test('alimentation : membres directs, groupes imbriqués, mixte, vide', () => {
  const l = list({ PrimarySmtpAddress: 'compta@onela.com' })
  const user = memberFromGraph({ '@odata.type': '#microsoft.graph.user', displayName: 'A', mail: 'a@onela.com' })
  const group = memberFromGraph({ '@odata.type': '#microsoft.graph.group', displayName: 'G', mail: 'g@onela.com' })
  assert.equal(feedOf(l, [user]), 'directs')
  assert.equal(feedOf(l, [group]), 'groupes')
  assert.equal(feedOf(l, [user, group]), 'mixte')
  assert.equal(feedOf(l, []), 'vide')
  assert.equal(feedOf(l, null), 'inconnu')
})

const index = buildGoogleIndex(
  [
    { primaryEmail: 'alice.martin@mig.onela.com', aliases: ['amartin@onela.com'] },
    { primaryEmail: 'bob.durand@mig.onela.com', aliases: ['bdurand@onela.com'], suspended: true },
    { primaryEmail: 'rh@mig.onela.com' },
  ],
  [
    { email: 'compta@mig.onela.com', name: 'Comptabilité', aliases: ['compta@onela.com'] },
    { email: 'direction@mig.onela.com', name: 'Direction' },
    { email: 'equipe-paie@mig.onela.com', name: 'Paie' },
  ],
)

test('rapprochement : groupe qui porte déjà l’adresse ONELA → migrée', () => {
  const m = matchList(list({ PrimarySmtpAddress: 'compta@onela.com' }), index)
  assert.equal(m.status, 'migree')
  assert.equal(m.matchedBy, 'adresse')
  assert.equal(m.group?.email, 'compta@mig.onela.com')
})

test('rapprochement : porte l’adresse principale mais pas un second alias → sans-alias', () => {
  const m = matchList(list({ PrimarySmtpAddress: 'compta@onela.com', EmailAddresses: ['smtp:comptabilite@onela.com'] }), index)
  assert.equal(m.status, 'sans-alias')
  assert.equal(m.matchedBy, 'adresse')
})

test('rapprochement : même partie locale, puis même nom', () => {
  const byLocal = matchList(list({ PrimarySmtpAddress: 'direction@onela.com', DisplayName: 'Codir' }), index)
  assert.equal(byLocal.status, 'sans-alias')
  assert.equal(byLocal.matchedBy, 'partie-locale')
  const byName = matchList(list({ PrimarySmtpAddress: 'paie@onela.com', DisplayName: 'PAIE' }), index)
  assert.equal(byName.matchedBy, 'nom')
  assert.equal(byName.group?.email, 'equipe-paie@mig.onela.com')
})

test('rapprochement : aucune correspondance → absente ; adresse prise par un utilisateur → conflit', () => {
  const m = matchList(list({ PrimarySmtpAddress: 'amartin@onela.com', DisplayName: 'Xyz' }), index)
  assert.equal(m.status, 'absente')
  assert.deepEqual(m.conflicts, [{ address: 'amartin@onela.com', usedBy: 'alice.martin@mig.onela.com', type: 'user' }])
})

test('recopie des membres : alias ONELA résolus, suspendus et introuvables écartés, contact externe ajouté', () => {
  const members = [
    memberFromGraph({ '@odata.type': '#microsoft.graph.user', displayName: 'Alice', mail: 'amartin@onela.com' }),
    memberFromGraph({ '@odata.type': '#microsoft.graph.user', displayName: 'Alice bis', mail: 'AMartin@onela.com' }),
    memberFromGraph({ '@odata.type': '#microsoft.graph.user', displayName: 'Bob', mail: 'bdurand@onela.com' }),
    memberFromGraph({ '@odata.type': '#microsoft.graph.user', displayName: 'Inconnu', mail: 'zz@onela.com' }),
    memberFromGraph({ '@odata.type': '#microsoft.graph.group', displayName: 'Direction', mail: 'direction@mig.onela.com' }),
    memberFromGraph({ '@odata.type': '#microsoft.graph.orgContact', displayName: 'Cabinet', mail: 'contact@cabinet.fr' }),
    memberFromExchange({ RecipientTypeDetails: 'MailContact', DisplayName: 'Interne', PrimarySmtpAddress: 'x@onela.com', ExternalEmailAddress: 'SMTP:x@mig.onela.com' }),
  ]
  const plan = planMemberCopy(members, index, 'compta@mig.onela.com', 'mig.onela.com')
  assert.deepEqual(
    plan.filter((p) => p.action === 'add').map((p) => p.email),
    ['alice.martin@mig.onela.com', 'direction@mig.onela.com', 'contact@cabinet.fr'],
  )
  const skipped = plan.filter((p) => p.action === 'skip').map((p) => p.email)
  assert.deepEqual(skipped, ['bdurand@onela.com', 'zz@onela.com', 'x@mig.onela.com'])
})
