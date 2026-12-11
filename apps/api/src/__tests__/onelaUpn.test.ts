// Bascule du domaine onela.com : correspondance des profils PC et contrôle de couverture.
//   pnpm --filter @dsi-app/api test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { onelaUpnCandidates } from '../modules/device-migration/onelaUpn'
import {
  isOnelaComAddress,
  onelaComAddressesOf,
  buildOuihelpIndex,
  matchOuihelp,
  buildGoogleIndex,
  evaluateMx,
  findListGroup,
  buildOuihelpStaffIndex,
  matchOuihelpStaff,
  aliasTargetOf,
  planAliasFixes,
} from '../modules/domain-cutover/coverage'

const INITIAL = 'onelaservices.onmicrosoft.com'

test('compte renommé : ancienne adresse onela.com essayée en second', () => {
  assert.deepEqual(onelaUpnCandidates('JDupont@OnelaServices.onmicrosoft.com', INITIAL), [
    'jdupont@onelaservices.onmicrosoft.com',
    'jdupont@onela.com',
  ])
})

test('compte pas encore renommé : adresse telle quelle, sans ajout', () => {
  assert.deepEqual(onelaUpnCandidates('jdupont@onela.com', INITIAL), ['jdupont@onela.com'])
})

test('autre domaine (compte Ouihelp, invité) : jamais réécrit', () => {
  assert.deepEqual(onelaUpnCandidates('jean.dupont@mig.onela.com', INITIAL), [
    'jean.dupont@mig.onela.com',
  ])
})

test('entrées dégénérées', () => {
  assert.deepEqual(onelaUpnCandidates('   ', INITIAL), [])
  assert.deepEqual(onelaUpnCandidates('ONELA\\jdupont', INITIAL), ['onela\\jdupont'])
  assert.deepEqual(onelaUpnCandidates('@onelaservices.onmicrosoft.com', INITIAL), [
    '@onelaservices.onmicrosoft.com',
  ])
})

// ── Contrôle de couverture onela.com (adresses lues sur les objets ONELA) ──

test('seul le domaine onela.com exact est retenu', () => {
  assert.equal(isOnelaComAddress('compta@onela.com'), true)
  assert.equal(isOnelaComAddress('compta@ONELA.COM'), true)
  assert.equal(isOnelaComAddress('compta@mig.onela.com'), false)
  assert.equal(isOnelaComAddress('compta@onela.fr'), false)
  assert.equal(isOnelaComAddress('onela.com'), false)
})

test('adresses principale, secondaires et UPN, sans doublon ni type non SMTP', () => {
  const got = onelaComAddressesOf({
    userPrincipalName: 'JDupont@onela.com',
    mail: 'jean.dupont@onela.com',
    proxyAddresses: [
      'SMTP:jean.dupont@onela.com',
      'smtp:jdupont@onela.com',
      'smtp:j.dupont@onela.com',
      'smtp:jdupont@onelaservices.onmicrosoft.com',
      'X500:/o=ExchangeLabs/ou=jdupont',
      'SIP:jdupont@onela.com',
    ],
  })
  assert.deepEqual(got, [
    { address: 'jean.dupont@onela.com', role: 'principale' },
    { address: 'jdupont@onela.com', role: 'secondaire' },
    { address: 'j.dupont@onela.com', role: 'secondaire' },
  ])
})

test('objet sans proxyAddresses : mail puis UPN', () => {
  assert.deepEqual(onelaComAddressesOf({ mail: 'Contact@onela.com', userPrincipalName: 'x@onela.com' }), [
    { address: 'contact@onela.com', role: 'principale' },
    { address: 'x@onela.com', role: 'upn' },
  ])
  assert.deepEqual(onelaComAddressesOf({ mail: null, proxyAddresses: null }), [])
})

test('couverture : un objet ONELA est retrouvé dans Entra Ouihelp par sa partie locale en mig.onela.com', () => {
  const index = buildOuihelpIndex([
    { id: '1', userPrincipalName: 'laurya.bikindouissanga@mig.onela.com', mail: 'laurya.bikindouissanga@mig.onela.com' },
    { id: '2', userPrincipalName: 'x@ouihelp.fr', proxyAddresses: ['SMTP:x@ouihelp.fr', 'smtp:agence.lyon@mig.onela.com'] },
    { id: '3', userPrincipalName: 'autre@ouihelp.fr' },
  ])
  // La principale ONELA (pnom) n'existe pas chez Ouihelp, l'adresse secondaire (prenom.nom) oui
  assert.equal(matchOuihelp(['lbikindou@onela.com', 'laurya.bikindouissanga@onela.com'], index), 'laurya.bikindouissanga@mig.onela.com')
  assert.equal(matchOuihelp(['agence.lyon@onela.com'], index), 'x@ouihelp.fr')
  assert.equal(matchOuihelp(['autre@onela.com'], index), null)
})

test('MX : Gmail accepte une adresse présente telle quelle chez Google, sinon à confirmer ou refusée', () => {
  const index = buildGoogleIndex([
    { email: 'jean.dupont@mig.onela.com', aliases: ['jdupont@mig.onela.com'], nonEditableAliases: ['jdupont@onela.com'] },
    { email: 'marie.martin@mig.onela.com', aliases: ['mmartin@mig.onela.com'] },
    { email: 'paul.old@mig.onela.com', aliases: ['pold@onela.com'], suspended: true },
    { email: 'compta@onela.com' },
  ])
  assert.deepEqual(evaluateMx(['jdupont@onela.com'], index), { mx: 'ok', mxTarget: 'jean.dupont@mig.onela.com', mxRefused: [] })
  assert.deepEqual(evaluateMx(['compta@onela.com'], index), { mx: 'ok', mxTarget: 'compta@onela.com', mxRefused: [] })
  // Présente seulement en mig.onela.com : dépend du domaine alias chez Google
  assert.equal(evaluateMx(['mmartin@onela.com'], index).mx, 'a-confirmer')
  // Compte suspendu : Gmail rejette
  assert.deepEqual(evaluateMx(['pold@onela.com'], index).mxRefused, ['pold@onela.com'])
  // Une seule adresse inconnue suffit à classer l'objet en refusé
  const mixed = evaluateMx(['jdupont@onela.com', 'inconnu@onela.com'], index)
  assert.equal(mixed.mx, 'refusee')
  assert.deepEqual(mixed.mxRefused, ['inconnu@onela.com'])
})

test('coverage : groupe Google d\'une liste ONELA (dynamique, partie locale, nom)', async () => {
  const { buildGoogleIndex: buildListIndex } = await import('../modules/distribution-lists/matching')
  const index = buildListIndex(
    [],
    [
      { email: 'onela-sg-dyn-dsi@mig.onela.com', name: 'ONELA - SG-DYN-DSI' },
      { email: 'accueil@mig.onela.com', name: 'Accueil siège' },
      { email: 'adv-sud-ouest@mig.onela.com', name: 'ADV SUD-OUEST' },
      { email: 'doublon1@mig.onela.com', name: 'Doublon' },
      { email: 'doublon2@mig.onela.com', name: 'Doublon' },
    ]
  )
  assert.deepEqual(findListGroup({ sourceName: '.Service DSI', addresses: ['service-dsi@onela.com'] }, index), {
    email: 'onela-sg-dyn-dsi@mig.onela.com',
    matchedBy: 'groupe-dynamique',
  })
  assert.equal(findListGroup({ sourceName: '.Accueil', addresses: ['accueil@onela.com'] }, index)?.matchedBy, 'partie-locale')
  assert.deepEqual(findListGroup({ sourceName: '.ADV SUD-OUEST', addresses: ['advregion4@onela.com'] }, index), {
    email: 'adv-sud-ouest@mig.onela.com',
    matchedBy: 'nom',
  })
  // Nom ambigu : pas de rapprochement
  assert.equal(findListGroup({ sourceName: 'Doublon', addresses: ['x@onela.com'] }, index), null)
})

test('coverage : comptes ONELA de salariés Ouihelp mis de côté (autre domaine que mig.onela.com)', () => {
  const staff = buildOuihelpStaffIndex([
    { id: '1', displayName: 'Paul Martin', userPrincipalName: 'paul.martin@ouihelp.fr', mail: 'paul.martin@ouihelp.fr', userType: 'Member' },
    // Collaborateur ONELA migré : ignoré, il a un compte mig.onela.com
    { id: '2', displayName: 'Jean Dupont', userPrincipalName: 'jean.dupont@mig.onela.com', mail: 'jean.dupont@ouihelp.fr', userType: 'Member' },
    // Invité : ignoré
    { id: '3', displayName: 'Ext Perso', userPrincipalName: 'ext_gmail.com#EXT#@ouihelp.onmicrosoft.com', mail: 'ext@gmail.com', userType: 'Guest' },
  ])
  assert.equal(matchOuihelpStaff({ sourceName: 'x', addresses: ['paul.martin@onela.com'] }, staff), 'paul.martin@ouihelp.fr')
  assert.equal(matchOuihelpStaff({ sourceName: 'Paul MARTIN', addresses: ['pmartin@onela.com'] }, staff), 'paul.martin@ouihelp.fr')
  assert.equal(matchOuihelpStaff({ sourceName: 'Jean Dupont', addresses: ['jean.dupont@onela.com'] }, staff), null)
  assert.equal(matchOuihelpStaff({ sourceName: 'Ext Perso', addresses: ['ext@onela.com'] }, staff), null)
})

test('coverage : alias Google à poser pour les adresses refusées', () => {
  const index = buildGoogleIndex([
    { email: 'florian.van-den-bosch@mig.onela.com', aliases: ['fvandenbosch@onela.com'], kind: 'user' },
    { email: 'old@mig.onela.com', aliases: ['florian.van.den.bosch@onela.com'], suspended: true, kind: 'user' },
    { email: 'accueil@mig.onela.com', kind: 'group' },
  ])
  const row = {
    sourceKind: 'user' as const,
    sourceName: 'Florian',
    sourceUpn: null,
    sourceEnabled: true,
    addresses: ['fvandenbosch@onela.com', 'florian.vandenbosch@onela.com', 'florian.van.den.bosch@onela.com'],
    status: 'entra' as const,
    target: 'florian.van-den-bosch@mig.onela.com',
    detail: null,
    mx: 'refusee' as const,
    mxTarget: 'florian.van-den-bosch@mig.onela.com',
    mxRefused: ['florian.vandenbosch@onela.com', 'florian.van.den.bosch@onela.com'],
  }
  const aliasTarget = aliasTargetOf(row, index)
  assert.equal(aliasTarget, 'florian.van-den-bosch@mig.onela.com')
  const actions = planAliasFixes([{ ...row, aliasTarget }], index)
  assert.deepEqual(
    actions.map((a) => [a.address, a.status, a.targetKind]),
    [
      ['florian.vandenbosch@onela.com', 'a-poser', 'user'],
      // Portée par un compte suspendu : Google refuserait l'alias
      ['florian.van.den.bosch@onela.com', 'ignoree', 'user'],
    ]
  )
  // Groupe retrouvé pour une liste : l'alias va au groupe
  const list = { ...row, sourceKind: 'group' as const, status: 'google' as const, target: 'accueil@mig.onela.com', mxTarget: null, mxRefused: ['accueil@onela.com'] }
  const t = aliasTargetOf(list, index)
  assert.equal(planAliasFixes([{ ...list, aliasTarget: t }], index)[0]?.targetKind, 'group')
  // Ligne mise de côté : rien
  assert.equal(aliasTargetOf({ ...row, status: 'mis-de-cote' }, index), null)
})
