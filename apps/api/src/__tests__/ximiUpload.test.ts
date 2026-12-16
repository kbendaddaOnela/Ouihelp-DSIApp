import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'

process.env['AZURE_TENANT_ID'] = 't'
process.env['AZURE_CLIENT_ID'] = 'c'
process.env['AZURE_CLIENT_SECRET'] = 's'
const { uploadSmallFile, uploadLargeFile, TargetFileExists } = await import(
  '../modules/sharepoint-ximi/graphService'
)

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

const times = {
  createdDateTime: '2024-01-02T03:04:05Z',
  lastModifiedDateTime: '2024-05-06T07:08:09Z',
}
const base = { driveId: 'd', parentItemId: 'p', name: 'a.pdf', times }

/** Faux Graph : enregistre les appels, répond au dernier morceau par `last`. */
function fakeGraph(last: () => Response) {
  const calls: Array<{ method: string; url: string; range?: string; body?: unknown }> = []
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('login.microsoftonline.com')) {
      return Response.json({ access_token: 'x', expires_in: 3600 })
    }
    const range = (init?.headers as Record<string, string>)?.['Content-Range']
    calls.push({ method: init?.method ?? 'GET', url, ...(range ? { range } : {}), body: init?.body })
    if (url.includes('createUploadSession')) return Response.json({ uploadUrl: 'https://up/1' })
    if (range) {
      const [, end, size] = /-(\d+)\/(\d+)/.exec(range)!
      return Number(end) + 1 === Number(size) ? last() : new Response('{}', { status: 202 })
    }
    return Response.json({ id: 'vide' })
  }) as typeof fetch
  return calls
}

test('les dates partent avec le contenu : aucun PATCH, donc aucune version en plus', async () => {
  const calls = fakeGraph(() => Response.json({ id: 'f', fileSystemInfo: times }, { status: 201 }))
  assert.equal(await uploadSmallFile({ ...base, body: Buffer.from('abc') }), 'f')
  assert.deepEqual(calls.map((c) => c.method), ['POST', 'PUT'])
  assert.deepEqual(JSON.parse(String(calls[0]!.body)).item.fileSystemInfo, times)
})

test('dates non retenues par SharePoint : correction par PATCH', async () => {
  const calls = fakeGraph(() => Response.json({ id: 'f' }, { status: 201 }))
  await uploadSmallFile({ ...base, body: Buffer.from('abc') })
  assert.deepEqual(calls.map((c) => c.method), ['POST', 'PUT', 'PATCH'])
})

test('conflit de nom signalé au dernier morceau', async () => {
  fakeGraph(() => new Response('{}', { status: 409 }))
  await assert.rejects(uploadSmallFile({ ...base, body: Buffer.from('abc') }), TargetFileExists)
})

test('fichier vide : PUT direct, sans session', async () => {
  const calls = fakeGraph(() => new Response())
  assert.equal(await uploadSmallFile({ ...base, body: Buffer.alloc(0) }), 'vide')
  assert.deepEqual(calls.map((c) => c.method), ['PUT', 'PATCH'])
})

test('plusieurs morceaux contigus, en mémoire comme en flux', async () => {
  const body = Buffer.alloc(15 * 1024 * 1024, 1)
  const ok = () => Response.json({ id: 'f', fileSystemInfo: times })
  const small = fakeGraph(ok)
  await uploadSmallFile({ ...base, body })
  const large = fakeGraph(ok)
  await uploadLargeFile({
    ...base,
    size: body.byteLength,
    openStream: async () => new Blob([body]).stream() as ReadableStream<Uint8Array>,
  })
  const ranges = (c: typeof small) => c.flatMap((x) => (x.range ? [x.range] : []))
  assert.equal(ranges(small).length, 3)
  assert.deepEqual(ranges(small), ranges(large))
})
