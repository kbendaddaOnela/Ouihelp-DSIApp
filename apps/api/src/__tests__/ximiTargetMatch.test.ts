import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decideExistingFile, matchTargetSite } from '../modules/sharepoint-ximi/targetMatch'

const site = (alias: string, title: string) => ({
  id: alias,
  name: alias,
  displayName: title,
  webUrl: `https://ouihelp.sharepoint.com/sites/${alias}`,
})
const source = { name: 'Qualité Réseau', webUrl: 'https://onela.sharepoint.com/sites/Qualite' }

test("le même alias d'URL l'emporte sur le même titre", () => {
  const m = matchTargetSite(source, [site('autre', 'Qualité Réseau'), site('qualite', 'X')])
  assert.equal(m?.site.id, 'qualite')
  assert.equal(m?.reason, 'url')
})

test('à défaut, un titre identique et unique', () => {
  const m = matchTargetSite(source, [site('qr', 'qualite reseau'), site('b', 'B')])
  assert.equal(m?.site.id, 'qr')
  assert.equal(m?.reason, 'title')
})

test('titre ambigu ou seulement ressemblant : aucun choix automatique', () => {
  assert.equal(matchTargetSite(source, [site('a', 'Qualité Réseau'), site('b', 'Qualité Réseau')]), null)
  assert.equal(matchTargetSite(source, [site('qualite2', 'Qualité Réseau Nord')]), null)
})

test('fichier déjà présent côté Ouihelp', () => {
  const t = 1_700_000_000_000
  assert.equal(decideExistingFile({ modifiedMs: t, size: 10 }, { modifiedMs: t + 900, size: 99 }), 'link')
  assert.equal(decideExistingFile({ modifiedMs: t + 60_000, size: 10 }, { modifiedMs: t, size: 10 }), 'replace')
  assert.equal(decideExistingFile({ modifiedMs: t, size: 10 }, { modifiedMs: t + 60_000, size: 99 }), 'keep')
  assert.equal(decideExistingFile({ modifiedMs: t, size: 10 }, { modifiedMs: t + 60_000, size: 10 }), 'link')
})
