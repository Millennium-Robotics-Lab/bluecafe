import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request, type Server } from 'node:http'
import { emptyLayout, type Layout } from '@bluecafe/core'
import type { CafeRecord, PackInfo } from '@bluecafe/pack'
import { createServer } from './server'

function writePack(path: string, id = '1', name = 'Floor') {
  mkdirSync(path, { recursive: true })
  writeFileSync(
    join(path, 'mesh.json'),
    JSON.stringify({
      vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      submeshes: [{ triangles: [0, 1, 2] }],
    }),
  )
  writeFileSync(
    join(path, 'catalog.json'),
    JSON.stringify({
      version: 1,
      gridUnit: 0.6,
      items: [
        {
          id,
          name,
          placement: id === '1' ? 'flooring' : 'floor',
          available: true,
          width: 1,
          depth: 1,
          height: 1,
          parts: [
            {
              meshJsonPath: 'mesh.json',
              position: [0, 0, 0],
              rotation: [0, 0, 0, 1],
              scale: [1, 1, 1],
              materials: [],
            },
          ],
        },
      ],
    }),
  )
}

describe('Local HTTP API', () => {
  let work: string, first: string, other: string, dataDir: string, url: string, id: string, server: Server
  const json = (path: string, method = 'GET', value?: unknown) =>
    fetch(url + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    })
  async function api<T>(path: string, method = 'GET', value?: unknown): Promise<T> {
    const response = await json(path, method, value)
    const result = await response.json()
    expect(response.status, JSON.stringify(result)).toBe(200)
    return result as T
  }
  async function start(roots = [first]) {
    server = await createServer({ roots, dataDir })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('No server address.')
    url = 'http://127.0.0.1:' + address.port + '/api/'
    const packs = await api<PackInfo>('packs')
    id = packs.sources[0].sourceId
  }
  beforeEach(async () => {
    work = mkdtempSync(join(tmpdir(), 'bluecafe-api-'))
    dataDir = join(work, 'app')
    first = join(work, 'first')
    other = join(work, 'other')
    writePack(first)
    await start()
  })
  afterEach(async () => {
    if (server.listening) {
      server.close()
      await once(server, 'close')
    }
    rmSync(work, { recursive: true, force: true })
  })

  it('serves only verified owner-scoped bytes with cache revalidation', async () => {
    const path = 'pack/' + id + '/file/'
    expect(await api('health')).toMatchObject({ ok: true, itemCount: 1 })
    const catalog = await json(path + 'catalog.json')
    expect(await catalog.text()).toEqual(readFileSync(join(first, 'catalog.json'), 'utf8'))
    expect(catalog.headers.get('x-content-type-options')).toBe('nosniff')
    const conditional = await fetch(url + path + 'catalog.json', {
      headers: { 'If-None-Match': catalog.headers.get('etag')! },
    })
    expect(conditional.status).toBe(304)
    expect((await json(path + 'mesh.json', 'PUT', {})).status).toBe(404)
    expect((await json('pack/unknown/file/catalog.json')).status).toBe(404)
    writeFileSync(join(first, 'extra.json'), '{}')
    expect((await json(path + 'extra.json')).status).toBe(404)
    writeFileSync(join(first, 'mesh.json'), '{}')
    expect((await json(path + 'mesh.json')).status).toBe(409)
    rmSync(join(first, 'mesh.json'))
    symlinkSync('catalog.json', join(first, 'mesh.json'))
    expect((await json(path + 'mesh.json')).status).toBe(403)
  })

  it.each([
    '..%2Fsettings.json',
    '%2fetc%2fpasswd',
    'C%3a%5coutside',
    'a%5C..%5Cx',
    'x%00y',
    'a//b',
    '%2e%2e%2foutside',
  ])('rejects encoded traversal %s', async (path) => {
    expect((await json('pack/' + id + '/file/' + path)).status).toBe(403)
  })

  it('rejects non-loopback hosts, cross-origin, simple uploads and malformed JSON', async () => {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      request(url + 'packs', { headers: { Host: 'wrong.invalid' } }, (res) => {
        res.resume()
        resolve(res.statusCode)
      })
        .on('error', reject)
        .end()
    })
    expect(status).toBe(403)
    const origin = new URL(url).origin
    expect((await fetch(url + 'health', { headers: { Origin: origin } })).status).toBe(200)
    expect((await fetch(url + 'health', { headers: { Origin: 'http://localhost:2' } })).status).toBe(403)
    expect((await fetch(url + 'cafes', { method: 'POST', body: '{}' })).status).toBe(415)
    const invalid = await fetch(url + 'cafes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"layout":1,"layout":{}}',
    })
    expect(invalid.status).toBe(400)
    expect(await api('cafes')).toEqual([])
  })

  it('retains staged verification separately and rejects stale or conflicting candidates', async () => {
    writePack(other, '2', 'Table')
    const before = await api<PackInfo>('packs')
    const staged = await api<PackInfo & { stageId: string }>('packs/stage', 'POST', { roots: [first, other] })
    expect(staged.catalog.items).toHaveLength(2)
    expect(await api('packs')).toEqual(before)
    expect(existsSync(join(dataDir, 'settings.json'))).toBe(false)
    expect((await json('packs/adopt', 'POST', { stageId: 'wrong' })).status).toBe(409)
    expect((await api<PackInfo>('packs/adopt', 'POST', { stageId: staged.stageId })).fingerprint).toBe(
      staged.fingerprint,
    )
    expect(await api('settings')).toMatchObject({ packRoots: [first, other] })
    expect((await json('packs/adopt', 'POST', { stageId: staged.stageId })).status).toBe(409)
    const prior = readFileSync(join(dataDir, 'settings.json'))
    writePack(other, '1', 'A conflict')
    const failure = await json('packs/stage', 'POST', { roots: [first, other] })
    expect(await failure.json()).toMatchObject({ code: 'CONFLICTING_ITEM' })
    expect((await api<PackInfo>('packs')).fingerprint).toBe(staged.fingerprint)
    expect(readFileSync(join(dataDir, 'settings.json'))).toEqual(prior)
    const missing = await json('packs/stage', 'POST', { roots: [join(work, 'missing')] })
    expect(await missing.json()).toMatchObject({ code: 'PACK_NOT_FOUND' })
    const overlap = await json('packs/stage', 'POST', { roots: [work] })
    expect(overlap.status).toBe(403)
  })

  it('rejects source changes between verification and Apply', async () => {
    writePack(other, '2002', 'Table')
    const current = await api<PackInfo>('packs')
    const { stageId } = await api<{ stageId: string }>('packs/stage', 'POST', { roots: [first, other] })
    writePack(other, '2002', 'Updated table')
    const response = await json('packs/adopt', 'POST', { stageId })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'STALE_STAGE' })
    expect(await api('packs')).toEqual(current)
    expect(existsSync(join(dataDir, 'settings.json'))).toBe(false)
  })

  it('serves immutable examples, saves cafe envelopes and protects typed deletion', async () => {
    const examples = await api<{ id: string; layout: Layout }[]>('examples')
    expect(examples.map((e) => e.id)).toEqual(['abydos', 'library', 'momo', 'ship'])
    expect(await api('examples/ship')).toEqual(examples[3].layout)
    expect((await json('examples/ship', 'DELETE', { name: 'ship' })).status).toBe(404)
    const startup = await api<CafeRecord>('startup')
    expect(startup.layout.instances.map((i) => i.furnitureId)).toEqual(['1'])
    const layout = emptyLayout('Saved work')
    const saved = await api<CafeRecord>('cafes', 'POST', { layout })
    const path = 'cafes/' + saved.cafeId
    await api('settings', 'PATCH', { defaultCafeId: saved.cafeId })
    expect(await api('startup')).toEqual(saved)
    expect((await json('cafes', 'POST', { layout })).status).toBe(409)
    const invalid = structuredClone(layout)
    invalid.instances.push({
      instanceId: 'bad',
      furnitureId: 'unknown',
      position: { x: 0, y: 0, z: 0 },
      quarterTurns: 0,
    })
    const rejected = await json('cafes', 'POST', { layout: invalid, cafeId: saved.cafeId })
    expect(await rejected.json()).toMatchObject({ code: 'UNKNOWN_ITEM' })
    expect(await api(path)).toEqual(saved)
    const renamed = await api<CafeRecord>(path, 'PATCH', { name: ' Updated name ' })
    expect(renamed).toMatchObject({ cafeId: saved.cafeId, name: 'Updated name' })
    expect((await json(path, 'DELETE', { name: saved.name })).status).toBe(400)
    expect(await api(path)).toEqual(renamed)
    expect(await api(path, 'DELETE', { name: renamed.name })).toEqual({ deleted: true })
    expect((await json(path)).status).toBe(404)
    expect(await api('startup')).toEqual(startup)
    expect(await api('cafes')).toEqual([startup])
  })

  it('separates recovery revisions and reopens prior snapshots', async () => {
    const documentId = randomUUID().replaceAll('-', '')
    const layout = emptyLayout('Recovered')
    expect(await api('recovery')).toBeNull()
    expect(await api('recovery', 'PUT', { layout, documentId, revision: 2 })).toEqual({ written: true })
    expect(await api('recovery', 'PUT', { layout, documentId, revision: 1 })).toEqual({ written: false })
    expect(await api('recovery')).toMatchObject({ documentId, revision: 2, layout })
    expect(await api('cafes')).toEqual([])
    await api('recovery', 'DELETE', { documentId, revision: 2 })
    expect(await api('recovery')).toBeNull()
    expect(await api('recovery', 'PUT', { layout, documentId, revision: 3 })).toEqual({ written: true })
  })
})
