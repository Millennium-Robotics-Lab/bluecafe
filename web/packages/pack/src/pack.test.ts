import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Session, parseLayout } from '@bluecafe/core'
import { LEGACY_PREFIX, Pack, readAnimation, readMesh } from './index'

const project = fileURLToPath(new URL('../../../../', import.meta.url))
const baseline = join(project, 'Assets/BlueCafe/Content')
const animations = join(project, '.cache/sync-anim-test/final')
const mesh = {
  vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
  normals: [],
  uv: [],
  submeshes: [{ triangles: [0, 1, 2] }],
}
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
)
function fixture(id = '1001') {
  return {
    id,
    name: 'Test item',
    theme: '',
    placement: 'floor',
    width: 1,
    depth: 1,
    height: 1,
    available: true,
    thumbnailPath: 'image.png',
    sourcePrefab: 'source.prefab',
    parts: [
      {
        meshJsonPath: 'mesh.json',
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        scale: [1, 1, 1],
        materials: [{ color: [1, 1, 1, 1], texturePath: 'image.png', transparent: false }],
      },
    ],
  }
}
function save(root: string, item: unknown = fixture(), gridUnit = 0.6) {
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'catalog.json'), JSON.stringify({ version: 1, gridUnit, items: [item] }))
  writeFileSync(join(root, 'mesh.json'), JSON.stringify(mesh))
  writeFileSync(join(root, 'image.png'), png)
}

const animation = {
  version: 1,
  itemId: '1001',
  sourcePrefab: 'source.prefab',
  duration: 2,
  fps: 30,
  loop: true,
  status: 'available',
  screenTracks: [
    {
      name: 'screen',
      nodePath: 'root/screen',
      localPosition: [0, 0, 0],
      localRotation: [0, 0, 0, 1],
      localScale: [1, 1, 1],
      texturePath: 'screen.png',
      tilesX: 4,
      tilesY: 4,
      duration: 2,
      startDelay: 0,
      lifetime: 2,
      loop: true,
      cycles: 1,
      burstTimes: [0, 1],
      frameCurve: [
        { time: 0, value: 0 },
        { time: 1, value: 1 },
      ],
      size: [1, 1],
      color: [1, 1, 1, 1],
      scrollSpeedU: 0,
      scrollSpeedV: 1.5,
      stepScroll: false,
      blendMode: 'alpha',
      sortingOrder: 2,
    },
  ],
  transformTracks: [
    {
      nodePath: 'root',
      partIndex: 0,
      positionKeys: [{ time: 0, value: [0, 0, 0] }],
      rotationKeys: [{ time: 0, value: [0, 0, 0, 1] }],
      scaleKeys: [{ time: 0, value: [1, 1, 1] }],
    },
  ],
}
function animate(root: string, data: unknown = animation) {
  mkdirSync(join(root, 'Animations'), { recursive: true })
  writeFileSync(join(root, 'Animations/1001.anim.json'), JSON.stringify(data))
  writeFileSync(join(root, 'screen.png'), png)
}

describe('Pack sources', () => {
  let work: string, first: string, second: string, snapshotDir: string
  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), 'bluecafe-pack-'))
    first = join(work, 'first')
    second = join(work, 'second')
    snapshotDir = join(work, 'snapshots')
    save(first)
  })
  afterEach(() => rmSync(work, { force: true, recursive: true }))

  it('normalizes only the legacy prefix, preserves bytes, and collapses equivalent renamed copies', async () => {
    const item = fixture()
    item.thumbnailPath = LEGACY_PREFIX + item.thumbnailPath
    item.parts[0].meshJsonPath = LEGACY_PREFIX + 'renamed.json'
    save(second, item)
    renameSync(join(second, 'mesh.json'), join(second, 'renamed.json'))
    const before = readFileSync(join(second, 'catalog.json'))
    const pack = await Pack.loadMany([first, first + '/.', first + '/', second])
    expect(pack.info.sources).toHaveLength(2)
    expect(pack.catalog.items).toHaveLength(1)
    expect(pack.catalog.items[0].sourceIds).toEqual(pack.info.sources.map((s) => s.sourceId))
    expect(pack.catalog.items[0].ownerSourceId).toBe(pack.info.sources[0].sourceId)
    expect(pack.fingerprint).toEqual((await Pack.loadMany([first, second])).fingerprint)
    expect(readFileSync(join(second, 'catalog.json'))).toEqual(before)
    expect((await Pack.loadMany([second])).catalog.items[0].parts![0].meshJsonPath).toBe('renamed.json')
  })

  it.each([
    '../outside.mesh.json',
    'Meshes/../../outside.mesh.json',
    '/outside',
    'C:/outside',
    'Meshes\\outside',
    'x//y',
    './mesh.json',
  ])('rejects unsafe paths %s before publication', async (path) => {
    const item = fixture()
    item.parts[0].meshJsonPath = path
    save(first, item)
    await expect(Pack.loadMany([first])).rejects.toMatchObject({ code: 'UNSAFE_PACK_PATH' })
  })
  it('rejects links inside the pack or its parent, including links installed after verification', async () => {
    const pack = await Pack.loadMany([first])
    const id = pack.info.sources[0].sourceId
    const path = join(first, 'mesh.json')
    renameSync(path, path + '.other')
    symlinkSync(path + '.other', path)
    expect(() => pack.readFile(id, 'mesh.json')).toThrow(/symbolic link/)
    await expect(Pack.loadMany([first])).rejects.toMatchObject({ code: 'UNSAFE_PACK_PATH' })
    symlinkSync(first, second)
    await expect(Pack.loadMany([second])).rejects.toMatchObject({ code: 'UNSAFE_PACK_PATH' })
  })
  it('uses verified content for reads and allows only catalogued files', async () => {
    const pack = await Pack.loadMany([first])
    const id = pack.info.sources[0].sourceId
    expect(pack.readFile(id, 'image.png').bytes).toEqual(png)
    copyFileSync(join(first, 'image.png'), join(first, 'other.png'))
    expect(() => pack.readFile(id, 'other.png')).toThrow(/verified resource/)
    writeFileSync(join(first, 'image.png'), 'changed')
    expect(() => pack.readFile(id, 'image.png')).toThrow(/changed/)
    expect(() => pack.readFile('unknown', 'mesh.json')).toThrow(/Unknown/)
  })
  it('rejects malformed JSON, duplicate keys and item IDs, invalid transforms and unsupported catalogs', async () => {
    const item = fixture()
    const data = JSON.stringify({ version: 1, gridUnit: 0.6, items: [item] })
    for (const invalid of [
      '{',
      data.replace('"version":1', '"version":1,"version":1'),
      data.replace('"version":1', '"version":2'),
      '{"version":1,"gridUnit":1}',
      data.replace('"available":true', '"available":1'),
      data.replace('[0,0,0,1]', '[0,0,0,0]'),
      data.replace('[1,1,1]', '[1,1,0]'),
      JSON.stringify({ version: 1, gridUnit: 0.6, items: [item, item] }),
    ]) {
      writeFileSync(join(first, 'catalog.json'), invalid)
      await expect(Pack.loadMany([first])).rejects.toThrow(/Invalid prepared catalog/)
    }
  })
  it('keeps thumbnail and static availability independent and never crosses resource owners', async () => {
    const item = fixture()
    item.thumbnailPath = 'missing.png'
    save(first, item)
    save(second, fixture('2002'))
    rmSync(join(second, 'image.png'))
    const { catalog } = await Pack.loadMany([first, second])
    expect(catalog.items[0]).toMatchObject({ available: true, thumbnailAvailable: false })
    expect(catalog.items[1]).toMatchObject({ available: false, thumbnailAvailable: false })
    expect(catalog.items[1].diagnostics.join()).toContain('image.png')
  })
  it('detects corrupt PNGs, mesh data and hash changes without dropping furniture', async () => {
    const before = await Pack.loadMany([first])
    const broken = Buffer.from(png)
    broken[45] ^= 1
    writeFileSync(join(first, 'image.png'), broken)
    const after = await Pack.loadMany([first])
    expect(after.fingerprint).not.toBe(before.fingerprint)
    expect(after.catalog.items[0]).toMatchObject({ available: false, thumbnailAvailable: false })
    save(first)
    const json = JSON.stringify(mesh)
    for (const invalid of ['[1,5,0]', '[0,1.0,2]', '[0,1.2,2]', '[0,1,null]', '[0,NaN,2]']) {
      writeFileSync(join(first, 'mesh.json'), json.replace('[0,1,2]', invalid))
      const pack = await Pack.loadMany([first])
      expect(pack.catalog.items[0]).toMatchObject({ available: false, thumbnailAvailable: true })
      expect(pack.catalog.items[0].diagnostics[0]).toContain('mesh.json')
    }
    expect(() => readMesh(Buffer.from(json.replace('"uv":[]', '"uv":[0]')))).toThrow()
  })
  it('diagnoses definition, hash, and grid conflicts by source', async () => {
    const item = fixture()
    item.theme = 'Different'
    item.parts[0].position[0] = 2
    item.parts[0].materials[0].transparent = true
    save(second, item)
    await expect(Pack.loadMany([first, second])).rejects.toThrow(
      /1001.*first.*second.*theme.*position.*transparent/,
    )
    save(second)
    writeFileSync(join(second, 'mesh.json'), JSON.stringify(mesh) + ' ')
    await expect(Pack.loadMany([first, second])).rejects.toThrow(/meshJsonPath SHA-256/)
    save(second, fixture('2002'), 1)
    await expect(Pack.loadMany([first, second])).rejects.toMatchObject({ code: 'INCOMPATIBLE_CATALOG' })
  })
  it('retains offline metadata across restarts and validates relinking', async () => {
    save(second, fixture('2002'))
    const both = [first, second]
    const online = await Pack.loadMany(both, { snapshotDir })
    const session = new Session(online.catalog)
    expect(session.place('2002', 1.2, 1.2).success).toBe(true)
    renameSync(second, second + '.offline')
    const missing = await Pack.loadMany(both, { snapshotDir })
    expect(missing.catalog.items[1].available).toBe(false)
    expect(missing.catalog.items[1].ownerSourceId).toBe(online.catalog.items[1].ownerSourceId)
    expect(new Session(missing.catalog, session.layout).place('2002', 0, 0).success).toBe(false)
    renameSync(second + '.offline', second)
    expect((await Pack.stageAdoption(both, session, snapshotDir)).fingerprint).toBe(online.fingerprint)
  })
  it('rolls back replacement and new snapshots if writing settings fails', async () => {
    await Pack.loadMany([first], { snapshotDir })
    save(first, fixture('2002'))
    save(second, fixture('3003'))
    const next = await Pack.loadMany([first, second], { snapshotDir, saveSnapshots: false })
    expect(() =>
      next.saveSnapshots(snapshotDir, () => {
        throw Error('Settings failed')
      }),
    ).toThrow('Settings failed')
    renameSync(first, first + '.offline')
    renameSync(second, second + '.offline')
    const retained = await Pack.loadMany([first, second], { snapshotDir })
    expect(retained.catalog.items.map((item) => item.id)).toEqual(['1001'])
  })
  it('checks snapshots of offline duplicates and protects active undo and redo history during staging', async () => {
    save(second)
    const both = [first, second]
    const online = await Pack.loadMany(both, { snapshotDir })
    renameSync(first, first + '.offline')
    const offline = await Pack.loadMany(both, { snapshotDir })
    expect(offline.catalog.items[0].ownerSourceId).toBe(online.info.sources[1].sourceId)
    writeFileSync(join(second, 'mesh.json'), JSON.stringify(mesh) + ' ')
    await expect(Pack.loadMany(both, { snapshotDir })).rejects.toMatchObject({ code: 'CONFLICTING_ITEM' })
    const session = new Session(online.catalog)
    session.place('1001', 0, 0)
    session.undo()
    const revision = session.revision
    save(second, fixture('2002'))
    await expect(Pack.stageAdoption([second], session, snapshotDir)).rejects.toThrow()
    expect(session.revision).toBe(revision)
    expect(session.canRedo).toBe(true)
    expect(session.redo().success).toBe(true)
    renameSync(second, second + '.offline')
    const retained = await Pack.loadMany([second], { snapshotDir })
    expect(retained.catalog.items[0].id).toBe('1001')
  })
  it('requires known offline folders when staging, defers snapshot writes, and supports cancellation', async () => {
    const session = new Session((await Pack.loadMany([first])).catalog)
    const candidate = await Pack.stageAdoption([first], session, snapshotDir)
    expect(existsSync(snapshotDir)).toBe(false)
    expect(() => candidate.saveSnapshots(join(first, 'snapshots'))).toThrow()
    await expect(Pack.stageAdoption([first, second], session, snapshotDir)).rejects.toMatchObject({
      code: 'PACK_NOT_FOUND',
    })
    await expect(Pack.loadMany([first], { signal: AbortSignal.abort() })).rejects.toThrow()
  })
  it('chooses the verified animation owner and checks conflicting animation bytes across all sources', async () => {
    save(second)
    animate(second)
    const pack = await Pack.loadMany([first, second])
    expect(pack.catalog.items[0].ownerSourceId).toBe(pack.info.sources[1].sourceId)
    expect(pack.catalog.items[0].animationStatus).toBe('available')
    animate(first, { ...animation, fps: 60 })
    await expect(Pack.loadMany([first, second])).rejects.toThrow(/animation SHA-256/)
    rmSync(join(first, 'screen.png'))
    const partial = await Pack.loadMany([first, second])
    expect(partial.catalog.items[0].animationPath).toBeTruthy()
    const item = (await Pack.loadMany([first])).catalog.items[0]
    expect(item.available).toBe(true)
    expect(item.animationReason).toContain('screen.png')
  })
  it('handles explicit sidecars and unsupported statuses separately from static assets', async () => {
    save(first, { ...fixture(), animationPath: 'idle.json' })
    writeFileSync(join(first, 'screen.png'), png)
    for (const status of ['missing_dependency', 'unsupported', 'partial']) {
      writeFileSync(join(first, 'idle.json'), JSON.stringify({ ...animation, status }))
      const item = (await Pack.loadMany([first])).catalog.items[0]
      expect(item.available).toBe(true)
      expect(item.animationStatus).toBe(status)
      expect(!!item.animationPath).toBe(status === 'partial')
    }
    save(first, { ...fixture(), animationPath: '../idle.json' })
    const unsafe = (await Pack.loadMany([first])).catalog.items[0]
    expect(unsafe.available).toBe(true)
    expect(unsafe.animationPath).toBeUndefined()
    expect(unsafe.animationReason).toContain('..')
  })
  it('rejects symlinked animation textures', async () => {
    animate(first)
    rmSync(join(first, 'screen.png'))
    symlinkSync('image.png', join(first, 'screen.png'))
    const item = (await Pack.loadMany([first])).catalog.items[0]
    expect(item.animationReason).toContain('symbolic link')
    expect(item.available).toBe(true)
  })
  it.each([
    ['"tilesX":4', '"tilesX":0'],
    ['"tilesX":4', '"tilesX":1.5'],
    ['"duration":2', '"duration":1e40'],
    ['"partIndex":0', '"partIndex":1'],
    ['"time":1', '"time":0'],
    ['"scrollSpeedU":0', '"scrollSpeedU":null'],
    ['"localPosition":[0,0,0]', '"localPosition":[0,0]'],
    ['"value":[1,1,1]', '"value":[1,1,1e80]'],
    ['"value":[0,0,0,1]', '"value":[0,0,0,0]'],
    ['"loop":true', '"loop":true,"loop":true'],
    ['"status":"available"', '"status":"unknown"'],
    ['"fps":30', '"fps":30,"extra":true'],
    ['"tilesX":4', '"tilesX":4.0'],
  ])('rejects malformed sidecar %s → %s', async (from, to) => {
    animate(first)
    writeFileSync(join(first, 'Animations/1001.anim.json'), JSON.stringify(animation).replace(from, to))
    const item = (await Pack.loadMany([first])).catalog.items[0]
    expect(item).toMatchObject({ available: true, animationStatus: 'unavailable' })
    expect(item.animationPath).toBeUndefined()
    expect(item.animationReason).toBeTruthy()
  })
})

it.skipIf(!!process.env.BLUECAFE_PORTABLE || !existsSync(join(baseline, 'catalog.json')))(
  'validates the full original catalog, all bundled layouts, and live animation fingerprints',
  async () => {
    const roots = [baseline]
    if (existsSync(join(animations, 'catalog.json'))) roots.push(animations)
    const pack = await Pack.loadMany(roots)
    const [source, animationSource] = pack.info.sources
    expect(source.itemCount).toBeGreaterThanOrEqual(1118)
    expect(source.availableCount).toBeGreaterThanOrEqual(1118)
    expect(
      pack
        .readFile(source.sourceId, 'catalog.json')
        .bytes.equals(readFileSync(join(baseline, 'catalog.json'))),
    ).toBe(true)
    for (const name of ['abydos', 'library', 'momo', 'ship']) {
      const text = readFileSync(
        join(project, 'Assets/BlueCafe/App/Resources/Examples', name + '.json'),
        'utf8',
      )
      const layout = parseLayout(text, pack.catalog)
      expect(new Session(pack.catalog, layout).layout).toEqual(JSON.parse(text))
    }
    if (animationSource) {
      const report = JSON.parse(readFileSync(join(animations, '../verify-final.json'), 'utf8'))
      expect(animationSource.fingerprint).toBe(report.fingerprint)
      expect(animationSource.animationCount).toBe(3)
      expect(animationSource.animationStatuses).toEqual(report.animationStatuses)
      for (const id of ['207307', '26305']) {
        const item = pack.catalog.items.find((i) => i.id === id)!
        expect(item.ownerSourceId).toBe(animationSource.sourceId)
        const data = readAnimation(pack.readFile(item.ownerSourceId, item.animationPath!).bytes, item)
        expect(data.status).toBe('partial')
        expect(id === '207307' ? data.screenTracks.length : data.transformTracks.length).toBeGreaterThan(0)
      }
      expect(pack.catalog.items.find((i) => i.id === '2104')?.available).toBe(true)
    }
  },
  120000,
)
