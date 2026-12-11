// Logique pure du module « Listes de diffusion » — sans réseau.
import { test } from 'node:test'
import assert from 'node:assert/strict'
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
  type OnelaList,
} from '../modules/distribution-lists/matching'
import { isSafeGroupsCursor, validSources } from '../modules/distribution-lists/entraGroups'
import { DL_DYNAMIC_GROUPS, mappingFor, ouihelpGroupName } from '../modules/distribution-lists/dynamicGroups'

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

// ── Groupes dynamiques ───────────────────────────────────────────────────────

test('table DSI : 30 listes avec groupe ONELA + 2 rattachées seulement à Ouihelp, sans doublon', () => {
  const withOnela = DL_DYNAMIC_GROUPS.filter((m) => m.onelaGroupId)
  assert.equal(withOnela.length, 30)
  assert.equal(DL_DYNAMIC_GROUPS.length, 32)
  assert.equal(new Set(withOnela.map((m) => m.listId)).size, 30)
  assert.equal(new Set(withOnela.map((m) => m.onelaGroupId)).size, 30)
  assert.equal(new Set(DL_DYNAMIC_GROUPS.map((m) => m.listEmail)).size, 32)
  assert.equal(new Set(DL_DYNAMIC_GROUPS.map((m) => m.ouihelpGroup)).size, 32)
  assert.ok(withOnela.every((m) => /^SG-DYN-ONELA-/.test(m.onelaGroupName ?? '')))
  assert.ok(DL_DYNAMIC_GROUPS.every((m) => m.ouihelpGroup.startsWith('ONELA - SG-DYN-') && m.listEmail.endsWith('@onela.com')))
})

test('nom Ouihelp : NORMANDIE corrigé dans Entra Ouihelp, listes sans groupe ONELA', () => {
  const rs = mappingFor({ id: 'x', entraId: null, addresses: ['rs-nord-normandie@onela.com'] })
  assert.equal(rs?.ouihelpGroup, 'ONELA - SG-DYN-RS-NORD_NORMANDIE_EST')
  const ra = mappingFor({ id: 'x', entraId: null, addresses: ['ra-nord-normandie@onela.com'] })
  assert.equal(ra?.ouihelpGroup, 'ONELA - SG-DYN-RA-NORD_NORMANDIE_EST')
  const agences = mappingFor({ id: 'x', entraId: 'y', addresses: ['agences@onela.com'] })
  assert.equal(agences?.onelaGroupId, null)
  assert.equal(agences?.ouihelpGroup, 'ONELA - SG-DYN-AGENCES')
  // Les listes « .Agence(s) Région … » n'ont aucun groupe dans le fichier
  assert.equal(mappingFor({ id: 'x', entraId: 'y', addresses: ['agencesregionidfest@onela.com'] }), null)
})

test('liste rattachée par objet Entra, sinon par adresse', () => {
  const dsi = mappingFor({ id: 'x', entraId: 'F7857B22-EA1E-4096-97F0-87E2BD272A6C', addresses: [] })
  assert.equal(dsi?.onelaGroupName, 'SG-DYN-ONELA-DSI')
  const paie = mappingFor({ id: 'x', entraId: null, addresses: ['paie@onela.com'] })
  assert.equal(paie?.onelaGroupName, 'SG-DYN-ONELA-RH-PAIE')
  assert.equal(mappingFor({ id: 'x', entraId: 'y', addresses: ['autre@onela.com'] }), null)
})

test('nom Ouihelp et recherche tolérante aux accents / séparateurs', () => {
  assert.equal(ouihelpGroupName('SG-DYN-ONELA-RA-Rhône Alpes'), 'ONELA - SG-DYN-RA-Rhône Alpes')
  const groups = [{ displayName: 'ONELA - SG-DYN-RA-RHONE_ALPES' }, { displayName: 'ONELA - SG-DYN-DSI' }]
  assert.equal(findByGroupName(groups, 'ONELA - SG-DYN-dsi')?.displayName, 'ONELA - SG-DYN-DSI')
  assert.equal(findByGroupName(groups, 'ONELA - SG-DYN-RA-Rhône Alpes')?.displayName, 'ONELA - SG-DYN-RA-RHONE_ALPES')
  assert.equal(findByGroupName(groups, 'ONELA - SG-DYN-RS-SUD_EST'), null)
})

test('groupe Google du groupe Ouihelp : par adresse, sinon par nom ; la liste vise ce groupe', () => {
  const idx = buildGoogleIndex([], [
    { email: 'sg-dyn-dsi@mig.onela.com', name: 'ONELA - SG-DYN-DSI' },
    { email: 'service-dsi@mig.onela.com', name: 'Service DSI', aliases: ['service-dsi@onela.com'] },
  ])
  const byName = googleGroupForOuihelp({ displayName: 'ONELA - SG-DYN-DSI', mail: null }, idx)
  assert.equal(byName?.matchedBy, 'nom')
  assert.equal(byName?.entry.email, 'sg-dyn-dsi@mig.onela.com')
  // L'adresse est portée par un autre groupe : la liste vise quand même le groupe synchronisé, avec un conflit
  const m = matchList(list({ PrimarySmtpAddress: 'service-dsi@onela.com' }), idx, byName!.entry)
  assert.equal(m.status, 'sans-alias')
  assert.equal(m.matchedBy, 'groupe-dynamique')
  assert.deepEqual(m.conflicts, [{ address: 'service-dsi@onela.com', usedBy: 'service-dsi@mig.onela.com', type: 'group' }])
  assert.equal(feedOf(list({ PrimarySmtpAddress: 'service-dsi@onela.com' }), [], true), 'groupe-dynamique')
})

test('comparaison groupe dynamique / liste par adresse commune', () => {
  const u = (mail: string, upn?: string) =>
    memberFromGraph({ '@odata.type': '#microsoft.graph.user', displayName: mail, mail, userPrincipalName: upn ?? mail })
  const group = [u('a@onela.com'), u('b@onela.com', 'b.upn@onela.com'), u('c@onela.com')]
  const lst = [
    u('a@onela.com'),
    memberFromExchange({ RecipientTypeDetails: 'UserMailbox', DisplayName: 'B', PrimarySmtpAddress: 'b.upn@onela.com' }),
    u('z@onela.com'),
    memberFromGraph({ '@odata.type': '#microsoft.graph.group', displayName: 'G', mail: 'g@onela.com' }),
  ]
  const cmp = compareMembers(group, lst)
  assert.equal(cmp.both, 2)
  assert.deepEqual(cmp.onlyInGroup.map((m) => m.email), ['c@onela.com'])
  assert.deepEqual(cmp.onlyInList.map((m) => m.email), ['z@onela.com'])
})

test('groupes Entra : contrôle des sources et du curseur de pagination', () => {
  const id = '1142ae8a-ef1e-4fea-96f2-2ffa5a9b2c66'
  assert.deepEqual(validSources([{ tenant: 'onela', id, extra: 1 }]), [{ tenant: 'onela', id }])
  assert.equal(validSources([]), null)
  assert.equal(validSources([{ tenant: 'autre', id }]), null)
  assert.equal(validSources([{ tenant: 'ouihelp', id: '../users' }]), null)
  assert.equal(validSources(Array.from({ length: 21 }, () => ({ tenant: 'onela', id }))), null)
  assert.equal(validSources('x'), null)

  assert.ok(isSafeGroupsCursor('https://graph.microsoft.com/v1.0/groups?$skiptoken=abc'))
  assert.equal(isSafeGroupsCursor('https://evil.example/v1.0/groups'), false)
  assert.equal(isSafeGroupsCursor('https://graph.microsoft.com/v1.0/users?$skiptoken=abc'), false)
  assert.equal(isSafeGroupsCursor('http://graph.microsoft.com/v1.0/groups'), false)
  assert.equal(isSafeGroupsCursor('pas une url'), false)
})

test('changements récents réappliqués tant que Google ne les liste pas', () => {
  const groups = [{ email: 'Agences@mig.onela.com', name: 'Agences', aliases: ['x@onela.com'] }]
  const out = applyPendingChanges(groups, [
    { email: 'agences@mig.onela.com', createdName: null, aliases: ['agences@onela.com', 'x@onela.com'], at: 0 },
    { email: 'neuf@mig.onela.com', createdName: 'Neuf', aliases: [], at: 0 },
    { email: 'fantome@mig.onela.com', createdName: null, aliases: ['f@onela.com'], at: 0 },
  ])
  assert.deepEqual(out[0]!.aliases, ['x@onela.com', 'agences@onela.com'])
  assert.equal(out.length, 2)
  assert.equal(out[1]!.email, 'neuf@mig.onela.com')
  const index = buildGoogleIndex([], out)
  assert.equal(index.byAddress.get('agences@onela.com')?.email, 'agences@mig.onela.com')
  assert.equal(groups[0]!.aliases.length, 1, 'la liste lue n’est pas modifiée')
})
