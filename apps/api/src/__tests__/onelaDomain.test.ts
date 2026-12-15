// Adresses ONELA après la bascule : traduction entre le tenant et la base, UPN Ouihelp.
//   pnpm --filter @dsi-app/api test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newOuihelpUpn, ouihelpUpnVariants, toNewOuihelpUpn, toOnelaMailAddress, toOnelaTenantAddress } from '../integrations/microsoft/onelaDomain'
import { getOnelaGroupMembers, searchOnelaUsers, sendOnelaMail, setOnelaMailForwarding } from '../integrations/microsoft/tenantDirectory'

test('traduction aller-retour, sans toucher aux autres domaines', () => {
  assert.equal(toOnelaTenantAddress('JDupont@ONELA.com'), 'JDupont@onelaservices.onmicrosoft.com')
  assert.equal(toOnelaMailAddress('jdupont@onelaservices.onmicrosoft.com'), 'jdupont@onela.com')
  for (const a of ['x@mig.onela.com', 'x@onela.fr', 'x@ouihelp.fr', 'Dupont', '']) {
    assert.equal(toOnelaTenantAddress(a), a)
    assert.equal(toOnelaMailAddress(a), a)
  }
})

test('nouveau compte Ouihelp en @onela.com, doublon @mig.onela.com détecté', () => {
  assert.equal(newOuihelpUpn('jean.dupont'), 'jean.dupont@onela.com')
  assert.equal(toNewOuihelpUpn('jean.dupont@mig.onela.com'), 'jean.dupont@onela.com')
  assert.deepEqual(ouihelpUpnVariants('jean.dupont@onela.com'), ['jean.dupont@onela.com', 'jean.dupont@mig.onela.com'])
  assert.deepEqual(ouihelpUpnVariants('jean@ouihelp.fr'), ['jean@ouihelp.fr'])
})

test('appels au tenant ONELA : nouvelle adresse à l’aller, historique au retour', async (t) => {
  for (const k of ['ONELA_TENANT_ID', 'ONELA_CLIENT_ID', 'ONELA_CLIENT_SECRET']) process.env[k] = 'test'
  const calls: Array<{ url: string; body: string }> = []
  const ten = 'onelaservices.onmicrosoft.com'
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = decodeURIComponent(String(input))
    if (url.includes('login.microsoftonline.com')) return Response.json({ access_token: 'x', expires_in: 3600 })
    calls.push({ url, body: String(init?.body ?? '') })
    if (url.includes('sendMail')) return new Response(null, { status: 202 })
    if (url.includes('/Mailbox(')) return new Response(null, { status: 204 })
    return Response.json({
      value: [
        { id: '1', userPrincipalName: `JDupont@${ten}`, mail: `JDupont@${ten}`, accountEnabled: true },
        { id: '2', userPrincipalName: `tech@${ten}`, mail: null, accountEnabled: true },
        { id: '3', userPrincipalName: `parti@${ten}`, mail: `parti@${ten}`, accountEnabled: false },
      ],
    })
  })

  assert.deepEqual(await getOnelaGroupMembers('g'), [{ upn: 'jdupont@onela.com', mail: 'jdupont@onela.com' }])
  const found = await searchOnelaUsers('jdupont@onela.com')
  assert.equal(found[0]!.mail, 'JDupont@onela.com')
  assert.ok(calls.at(-1)!.url.includes(`jdupont@${ten}`))

  await sendOnelaMail({ to: 'jdupont@onela.com', subject: 's', html: 'h' })
  const mail = calls.at(-1)!
  assert.ok(mail.url.includes(`/users/dsi@${ten}/sendMail`))
  const message = JSON.parse(mail.body).message
  assert.equal(message.toRecipients[0].emailAddress.address, `jdupont@${ten}`)
  assert.equal(message.replyTo[0].emailAddress.address, 'dsi@onela.com')

  await setOnelaMailForwarding('jdupont@onela.com', 'jean.dupont@onela.com')
  assert.ok(calls.at(-1)!.url.includes(`Mailbox('jdupont@${ten}')`))
  assert.ok(calls.at(-1)!.body.includes('smtp:jean.dupont@onela.com'))
})
