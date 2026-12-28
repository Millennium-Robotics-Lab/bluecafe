import { expect, test } from 'vitest'
import { Session, emptyLayout, footprint, parseLayout, snap, validateCatalog, validateLayout } from '../index'
import { catalog, ok, rejected, session } from './fixture'

test('half grid uses nearest-even midpoints for positive and negative offsets', () => {
  expect([0.15, -0.15, 0.45, -0.45, 0.75, -0.75].map((n) => snap(n, 0.3))).toEqual([
    0, 0, 0.3, -0.3, 0.6, -0.6,
  ])
  expect([0.25, 0.75, -0.75, 1.25].map((n) => snap(n, 0.5))).toEqual([0, 1, -1, 1])
})

test('catalog dimensions, ids and placement types are validated before adoption', () => {
  const c = catalog()
  expect(() => validateCatalog({ ...c, items: [...c.items, c.items[0]] })).toThrow()
  expect(() => validateCatalog({ ...c, gridUnit: -1 })).toThrow()
  for (const malformed of [
    { id: '' },
    { width: 0 },
    { height: Infinity },
    { depth: -2 },
    { placement: 'other' },
  ]) {
    expect(() => validateCatalog({ ...c, items: [Object.assign({}, c.items[0], malformed)] })).toThrow()
  }
})
test('search includes aliases, unavailable items and both exact filter dimensions', () => {
  const c = catalog()
  c.items[0].sourceAlias = 'Lounge'
  const s = new Session(c)
  expect(s.search('LoUnGe', 'floor', 'Theme').map((i) => i.id)).toEqual(['chair'])
  expect(s.search('missing')[0].available).toBe(false)
  expect(s.search('chair', 'floor', 'Unknown')).toHaveLength(0)
})
test('legacy placement retains center, uses two nearest walls and defaults wall elevation', () => {
  const s = session()
  ok(s.place('wide', 1.21, 0.59, 1))
  ok(s.place('art', -2.9, 0.6))
  ok(s.place('art', 0, 2.9))
  expect(s.layout.version).toBe(1)
  expect(s.layout.instances.map((i) => [i.position.x, i.position.y, i.position.z, i.quarterTurns])).toEqual([
    [1.2, 0, 0.6, 1],
    [-3, 2.4, 0.6, 0],
    [0, 2.4, 3, 1],
  ])
  const copy = new Session(s.catalog, parseLayout(JSON.stringify(s.layout)))
  expect(copy.layout).toEqual(s.layout)
})
for (const id of ['desk', 'wide']) {
  test.each([0, 1, 2, 3])(id + ' meets all four room edges at quarter-turn %i', (turns) => {
    const s = session()
    const { width, depth } = footprint(s.catalog, s.find(id), turns)
    const edgeX = 3 - width / 2,
      edgeZ = 3 - depth / 2
    for (const [x, z] of [
      [-edgeX, 0],
      [edgeX, 0],
      [0, -edgeZ],
      [0, edgeZ],
    ]) {
      ok(s.place(id, x, z, turns))
      const p = s.layout.instances.at(-1)!.position
      expect(p.x).toBeCloseTo(x)
      expect(p.z).toBeCloseTo(z)
    }
    validateLayout(s.catalog, s.layout)
  })
}
test('legacy desk moves half a cell to the edge, then fails atomically outside', () => {
  const s = session(),
    id = ok(s.place('desk', -1.8, 0))
  const saved = s.layout
  ok(s.markSaved())
  ok(s.move([id], -0.3, 0))
  expect(s.layout.instances[0].position.x).toBeCloseTo(-2.1)
  rejected(s, 'OUTSIDE_ROOM', () => s.move([id], -0.3, 0))
  ok(s.undo())
  expect(s.layout).toEqual(saved)
  expect(s.isDirty).toBe(false)
  ok(s.redo())
  const bad = s.layout
  bad.instances[0].position.x = -1.95
  rejected(s, 'OFF_GRID', () => s.replace(bad))
  bad.instances[0].position.x = -2.4
  rejected(s, 'OUTSIDE_ROOM', () => s.replace(bad))
})
test('rigid group displacement snaps once. Copies preserve relative offsets and receive new identities', () => {
  const s = session(),
    a = ok(s.place('chair', -1.2, -0.6)),
    b = ok(s.place('wide', 0.3, 0.6, 1))
  const before = s.layout
  const preview = s.previewMove([a, b], 0.31, -0.29)
  expect(s.layout).toEqual(before)
  ok(s.move([a, b], 0.31, -0.29))
  const moved = s.layout
  expect(moved).toEqual(preview.candidate)
  expect(moved.instances[0].position.x).toBeCloseTo(-0.9)
  expect(moved.instances[1].position.z).toBeCloseTo(0.3)
  const copy = s.duplicate([a, b], -0.3, 0.3)
  ok(copy)
  const [first, second] = s.layout.instances.slice(-2)
  expect(copy.instanceIds).toEqual([first.instanceId, second.instanceId])
  expect(second.position.x - first.position.x).toBeCloseTo(1.5)
  expect(second.position.z - first.position.z).toBeCloseTo(1.2)
  expect(second.quarterTurns).toBe(1)
  expect(new Set(s.layout.instances.map((i) => i.instanceId)).size).toBe(4)
  ok(s.undo())
  expect(s.layout).toEqual(moved)
  ok(s.undo())
  expect(s.layout).toEqual(before)
})
test('mixed groups use full-cell movement and protect attachment planes', () => {
  const s = session(),
    a = ok(s.place('chair', 0.3, 0)),
    b = ok(s.place('art', -3, 0))
  ok(s.move([a, b], 0, 0.31))
  expect(s.layout.instances.map((i) => i.position.z)).toEqual([0.6, 0.6])
  rejected(s, 'ATTACHMENT_CONFLICT', () => s.move([a, b], 0.31, 0))
  rejected(s, 'ATTACHMENT_CONFLICT', () => s.rotate([a, b]))
  ok(s.duplicate([a, b], 0, 0.31))
  expect(s.layout.instances.slice(2).map((i) => i.position.z)).toEqual([1.2, 1.2])
})
test('rotation uses footprint center and rejects off-grid asymmetric groups', () => {
  const s = session(),
    a = ok(s.place('chair', -0.6, 0)),
    b = ok(s.place('chair', 0.6, 0))
  const before = s.layout
  const preview = s.previewRotate([a, b])
  ok(s.rotate([a, b]))
  expect(s.layout).toEqual(preview.candidate)
  expect(s.layout.instances.map((i) => [i.position.x, i.position.z, i.quarterTurns])).toEqual([
    [0, 0.6, 1],
    [0, -0.6, 1],
  ])
  ok(s.undo())
  expect(s.layout).toEqual(before)
  const asym = session(),
    p = ok(asym.place('wide', -1.2, 0, 1)),
    q = ok(asym.place('wide', 1.8, 0))
  rejected(asym, 'OFF_GRID', () => asym.rotate([p, q]))
})
test('failed copy, partial delete, non-finite move and invalid placement cannot destroy redo', () => {
  const s = session(),
    a = ok(s.place('chair', 2.4, 0)),
    b = ok(s.place('chair', 0, 0))
  ok(s.move([b], 0.6, 0))
  ok(s.undo())
  expect(rejected(s, 'OUTSIDE_ROOM', () => s.duplicate([a, b], 0.6, 0))).toEqual([a, b])
  rejected(s, 'UNKNOWN_INSTANCE', () => s.delete([a, 'unknown']))
  rejected(s, 'INVALID_TRANSFORM', () => s.move([a], NaN, 0))
  rejected(s, 'INVALID_TRANSFORM', () => s.place('chair', Infinity, 0))
  rejected(s, 'INVALID_ROTATION', () => s.place('chair', 0, 0, 4))
  ok(s.redo())
  const prior = s.layout
  ok(s.delete([a, b]))
  expect(s.layout.instances).toHaveLength(0)
  ok(s.undo())
  expect(s.layout).toEqual(prior)
})
test('empty history, invalid selections and unknown IDs are structured failures', () => {
  const s = session()
  rejected(s, 'NOTHING_TO_UNDO', () => s.undo())
  rejected(s, 'NOTHING_TO_REDO', () => s.redo())
  rejected(s, 'EMPTY_SELECTION', () => s.move([], 0, 0))
  rejected(s, 'UNKNOWN_ITEM', () => s.place('no', 0, 0))
  const id = ok(s.place('chair', 0, 0))
  rejected(s, 'INVALID_SELECTION', () => s.delete([id, id]))
  rejected(s, 'INVALID_SELECTION', () => s.delete([' ']))
})
test.each(['floor', 'paper', 'background'])('style %s is a fixed singleton', (name) => {
  const s = session()
  const original = ok(s.place(name, 5, 5))
  const replacement = s.place(name, 3, 3, 2)
  const id = ok(replacement)
  expect(replacement.affectedIds).toEqual([original, id])
  expect(s.layout.instances).toHaveLength(1)
  rejected(s, 'INVALID_ROOM_STYLE', () => s.duplicate([id]))
  rejected(s, 'ROOM_STYLE_FIXED', () => s.move([id], 0.6, 0))
  rejected(s, 'ROOM_STYLE_FIXED', () => s.rotate([id]))
})
test('known unavailable instances survive import, but new placement fails', () => {
  const s = session(),
    candidate = s.layout
  candidate.instances.push({
    instanceId: 'known',
    furnitureId: 'missing',
    position: { x: 0.6, y: 0, z: 1.2 },
    quarterTurns: 2,
  })
  ok(s.replace(candidate))
  expect(s.layout).toEqual(candidate)
  expect(() => validateLayout(s.catalog, candidate)).toThrow()
  validateLayout(s.catalog, candidate, true)
  rejected(s, 'ASSET_UNAVAILABLE', () => s.place('missing', 0, 0))
})
test('revision is monotonic across undo. No-ops preserve redo and dirty state', () => {
  const s = session(),
    id = ok(s.place('chair', 0, 0))
  ok(s.markSaved())
  const saved = s.savedRevision
  ok(s.move([id], 0.6, 0))
  ok(s.undo())
  expect(s.revision).toBeGreaterThan(saved)
  rejected(s, 'REVISION_CONFLICT', () => s.delete([id], saved))
  rejected(s, 'REVISION_CONFLICT', () => s.markSaved(saved))
  const revision = s.revision
  for (const result of [s.move([id], 0.01, 0), s.rotate([id], 4), s.replace(s.layout)]) {
    expect(result).toMatchObject({ code: 'NO_CHANGE', revision })
  }
  expect(s.isDirty).toBe(false)
  expect(s.canRedo).toBe(true)
  ok(s.redo())
  expect(s.isDirty).toBe(true)
})
test('opening a document validates first, clears history on success and tracks unsaved copies', () => {
  const s = session(),
    id = ok(s.place('chair', 0, 0))
  ok(s.markSaved())
  ok(s.move([id], 0.6, 0))
  ok(s.undo())
  const invalid = s.layout
  invalid.instances[0].furnitureId = 'no'
  rejected(s, 'UNKNOWN_ITEM', () => s.openDocument(invalid, true))
  const previous = s.revision
  ok(s.openDocument(emptyLayout('Second'), true, previous))
  expect([s.canRedo, s.canUndo, s.isDirty]).toEqual([false, false, false])
  expect(s.savedRevision).toBe(previous + 1)
  rejected(s, 'REVISION_CONFLICT', () => s.place('chair', 0, 0, 0, -1, previous))
  ok(s.openDocument(s.layout))
  expect(s.savedRevision).toBe(-1)
  expect(s.isDirty).toBe(true)
  ok(s.markSaved())
  expect(s.isDirty).toBe(false)
})
test('catalog adoption preflights redo and undo, independent of document history', () => {
  const s = session(),
    id = ok(s.place('chair', 0, 0))
  ok(s.undo())
  const removed = s.catalog
  removed.items.shift()
  rejected(s, 'UNKNOWN_ITEM', () => s.previewCatalog(removed))
  rejected(s, 'UNKNOWN_ITEM', () => s.refreshCatalog(removed))
  ok(s.redo())
  ok(s.delete([id]))
  rejected(s, 'UNKNOWN_ITEM', () => s.refreshCatalog(removed))
  ok(s.undo())
  const replacement = s.catalog,
    before = s.layout,
    revision = s.revision
  replacement.items[0].available = false
  ok(s.previewCatalog(replacement))
  expect(s.find('chair').available).toBe(true)
  ok(s.refreshCatalog(replacement))
  expect(s.catalogRevision).toBe(1)
  expect(s.layout).toEqual(before)
  expect(s.revision).toBe(revision)
  expect(s.find('chair').available).toBe(false)
})
test('snapshots, catalog provenance and preview mutations cannot reach the session', () => {
  const c = catalog()
  c.supplements = [{ region: 'jp', release: 'r1' }]
  c.items[0].bounds = { min: [0, 0, 0], max: [1, 1, 1] }
  const s = new Session(c)
  ok(s.place('chair', 0, 0))
  const initial = s.layout
  c.items[0].available = false
  s.layout.instances[0].position.z = 99
  s.catalog.supplements![0].release = 'other'
  s.search()[0].bounds!.min[1] = 99
  s.previewPlace('chair', 0, 0).candidate.instances.length = 0
  expect(s.layout).toEqual(initial)
  expect(s.catalog.supplements![0].release).toBe('r1')
  expect(s.find('chair').bounds!.min[1]).toBe(0)
  expect(s.find('chair').available).toBe(true)
})
test.each([0.00209, 0.306909, 0.00188])(
  'stacking uses native bounds, rotation and a 2 mm offset for max %f',
  (top) => {
    const c = catalog()
    c.items[0].bounds = { min: [0, -0.015, 0], max: [1, 0.3, 1] }
    c.items[2].bounds = { min: [0, 0, 0], max: [1, top, 1] }
    const s = new Session(c)
    const support = ok(s.place('wide', 0, 0, 1, 0.17)),
      id = ok(s.place('chair', 0, 0.6))
    ok(s.setFloorElevation(id, 0.11))
    expect(s.setFloorElevation(id, 0.11).code).toBe('NO_CHANGE')
    const before = s.layout,
      revision = s.revision
    ok(s.stackAbove(id, support, revision))
    const elevation = s.layout.instances[1].position.y
    expect(elevation).toBeCloseTo(0.17 + top + 0.015 + 0.002, 7)
    expect(s.stackAbove(id, support).code).toBe('NO_CHANGE')
    ok(s.undo())
    expect(s.layout).toEqual(before)
    ok(s.redo())
    ok(s.move([id], 0.3, 0))
    ok(s.rotate([id]))
    ok(s.duplicate([id], 0.3, 0))
    expect(s.layout.instances[2].position.y).toBe(elevation)
    expect(new Session(c, s.layout).layout).toEqual(s.layout)
  },
)
test('elevation validates item class, bounds, sentinels and wall edits', () => {
  const s = session(),
    id = ok(s.place('chair', 0, 0, 0, -1)),
    wall = ok(s.place('art', -3, 0)),
    style = ok(s.place('floor', 0, 0))
  expect(s.layout.instances[0].position.y).toBe(0)
  ok(s.setFloorElevation(id, 4.8))
  rejected(s, 'INVALID_ELEVATION', () => s.setWallHeight(3))
  ok(s.undo())
  for (const h of [-1, -0.01, 4.81, NaN, Infinity])
    rejected(s, 'INVALID_ELEVATION', () => s.setFloorElevation(id, h))
  for (const other of [wall, style]) rejected(s, 'NOT_FLOOR', () => s.setFloorElevation(other, 0.3))
  rejected(s, 'UNKNOWN_INSTANCE', () => s.setFloorElevation('no', 0.3))
  rejected(s, 'INVALID_ELEVATION', () => s.place('chair', 0, 0, 0, -0.1))
  for (const y of [-1, -0.2, 4.81]) {
    const bad = s.layout
    bad.instances[0].position.y = y
    rejected(s, 'INVALID_ELEVATION', () => s.openDocument(bad))
  }
  ok(s.redo())
})
test('edge contact, self-stack, wall support and unusable bounds fail atomically', () => {
  const s = session(),
    id = ok(s.place('chair', 0, 0.6)),
    support = ok(s.place('wide', 0, 0)),
    wall = ok(s.place('art', -3, 0))
  rejected(s, 'SELF_STACK', () => s.stackAbove(id, id))
  rejected(s, 'NOT_FLOOR', () => s.stackAbove(id, wall))
  rejected(s, 'UNKNOWN_INSTANCE', () => s.stackAbove(id, 'unknown'))
  expect(rejected(s, 'NO_FOOTPRINT_OVERLAP', () => s.stackAbove(id, support))).toEqual([id, support])
  ok(s.rotate([support]))
  const c = s.catalog
  c.items[0].bounds = { min: [0, 0, 0], max: [1, 1, 1] }
  for (const bounds of [
    undefined,
    { min: [0, 1, 0], max: [1, 0, 1] },
    { min: [0, NaN, 0], max: [1, 1, 1] },
  ]) {
    c.items[2].bounds = bounds
    ok(s.refreshCatalog(c))
    expect(rejected(s, 'INVALID_STACK_BOUNDS', () => s.stackAbove(id, support))).toEqual([support])
  }
  c.items[2].bounds = { min: [0, 0, 0], max: [1, 1, 1] }
  ok(s.refreshCatalog(c))
  ok(s.setFloorElevation(support, 4.8))
  rejected(s, 'INVALID_ELEVATION', () => s.stackAbove(id, support))
})
