// Bascule du domaine onela.com : correspondance des profils PC et contrôle de couverture.
//   pnpm --filter @dsi-app/api test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { onelaUpnCandidates } from '../modules/device-migration/onelaUpn'
import { isOnelaComAddress, onelaComAddressesOf, buildOuihelpIndex, matchOuihelp } from '../modules/domain-cutover/coverage'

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
