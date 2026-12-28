import { expect, test } from 'vitest'
import {
  Session,
  along,
  contains,
  defaultRoom,
  emptyLayout,
  extent,
  extentEqual,
  geometryEqual,
  isRectangle,
  layoutEqual,
  parseLayout,
  rectangle,
  triangulate,
  wallIds,
  wallLength,
  wallPosition,
  wallTurns,
} from '../index'
import { area, catalog, ok, rejected, session } from './fixture'

const room = () => session(1, 10, 5)
const point = (x: number, z: number) => ({ x, y: 0, z })
const opening = (wallId: string) => ({ id: 'window', wallId, along: 2, bottom: 1.5, height: 3, width: 2 })

test('cardinal walls retain inward orientation and reverse along direction opposite the origin', () => {
  const r = { ...defaultRoom(), centerX: 2, centerZ: 3, width: 10, depth: 8 }
  const expected = [
    [-3, 1],
    [-1, 7],
    [7, 5],
    [5, -1],
  ]
  for (const [n, wall] of wallIds.entries()) {
    const p = wallPosition(r, wall, 2, 1)
    expect(wallTurns(wall)).toBe(n)
    expect([p.x, p.z]).toEqual(expected[n])
    expect(along(r, wall, p)).toBe(2)
    expect(wallLength(r, wall)).toBe(n % 2 ? 10 : 8)
  }
  expect(() => wallPosition(r, 'unknown', 2, 1)).toThrow()
})
test('extent comparison ignores layout version, styles, height, grid and named areas', () => {
  const s = room(),
    before = s.layout
  ok(s.setAreas([area('a', -1, -1, 1, 1)]))
  const changed = s.layout
  changed.room.grid = 0.5
  changed.room.wallHeight = 3
  expect(geometryEqual(changed, before)).toBe(false)
  expect(extentEqual(changed.room, before.room)).toBe(true)
  for (const field of ['width', 'depth', 'centerX', 'centerZ'] as const) {
    const altered = { ...changed.room, [field]: changed.room[field]! + 1 }
    expect(extentEqual(altered, before.room)).toBe(false)
  }
})
test('enlargement previews freeze original pivots and avoid accumulating grid phase errors', () => {
  const s = session(0.6, 8.4)
  const start = s.layout
  start.room.depth = 7.2
  ok(s.openDocument(start))
  ok(s.place('chair', 0, 0, 3, 0.17))
  ok(s.placeOnWall('art', 'back', 4.2, 2.4))
  ok(s.setAreas([area('cafe', -4.2, -3.6, 4.2, 3.6)]))
  const original = s.layout
  for (let step = 1; step <= 6; step++) {
    const growth = 0.3 * step,
      center = -growth / 2
    const before = s.layout,
      revision = s.revision
    const params = [center, center, 8.4 + growth, 7.2 + growth, revision] as const
    const preview = s.previewExtent(...params)
    ok(preview.result)
    expect(s.previewExtent(...params)).toEqual(preview)
    expect(s.layout).toEqual(before)
    expect(s.revision).toBe(revision)
    ok(s.setExtent(...params))
    expect(s.layout).toEqual(preview.candidate)
    expect(s.layout.areas![0].vertices).toEqual(extent(s.layout.room))
    expect(s.layout.instances.map((i) => i.position)).toEqual(original.instances.map((i) => i.position))
    const art = s.layout.instances[1]
    expect(art.wallAlong).toBeCloseTo(4.2 + growth)
    expect(art.wallGridPhase).toBe((step % 2) * 0.3)
    expect(art.legacyWallFootprint).toBe(false)
    expect(new Session(s.catalog, s.layout).layout).toEqual(s.layout)
    ok(s.undo())
    expect(s.layout).toEqual(before)
    ok(s.redo())
  }
})
test.each(wallIds)('moving the %s plane identifies the same blockers on preview and commit', (wall) => {
  const s = room()
  ok(s.setAreas([area('cafe', -5, -5, 5, 5)]))
  const id = ok(s.placeOnWall('art', wall, 4, 2))
  const original = s.layout
  for (let n = 1; n <= 6; n++) {
    const size = 10 + n + 0.07
    const { candidate, result } = s.previewExtent(0.04, 0.04, size, size)
    const ids = rejected(s, 'ATTACHMENT_CONFLICT', () => s.setExtent(0.04, 0.04, size, size))
    expect(result).toMatchObject({ code: 'ATTACHMENT_CONFLICT', affectedIds: [id] })
    expect(ids).toEqual([id])
    expect(candidate.room.width).toBe(10 + n)
    expect(candidate.areas![0].vertices).toEqual(extent(candidate.room))
    expect(candidate.instances[0].wallAlong).toBe(4 + n * 0.5)
    expect(candidate.instances[0].wallGridPhase).toBe((n % 2) * 0.5)
    candidate.instances.length = 0
    expect(s.layout).toEqual(original)
  }
})
test.each([
  ['left', 0, -0.25],
  ['back', -0.25, 0],
  ['right', 0, 0.25],
  ['front', 0.25, 0],
] as const)('stationary %s keeps its pivot as the along origin shifts', (wall, x, z) => {
  const s = room()
  ok(s.placeOnWall('art', wall, 3, 2))
  const before = s.layout
  ok(s.setExtent(x, z, x === 0 ? 10 : 10.5, z === 0 ? 10 : 10.5))
  expect(s.layout.instances[0]).toMatchObject({
    position: before.instances[0].position,
    wallAlong: 3.5,
    wallGridPhase: 0.5,
  })
  expect(parseLayout(JSON.stringify(s.layout), s.catalog)).toEqual(s.layout)
  ok(s.setExtent(0, 0, 10, 10))
  expect(s.layout).toEqual(before)
})
test('blocked enclosure shrink identifies the opening and keeps redo', () => {
  const s = room()
  ok(s.setWallOpenings([{ id: 'door', wallId: 'back', along: 9, width: 2, bottom: 0, height: 2 }]))
  ok(s.placeOnWall('art', 'back', 3, 2))
  ok(s.setExtent(-0.25, 0, 10.5, 10))
  ok(s.undo())
  const preview = s.previewExtent(0.24, 0, 9.47, 10)
  const ids = rejected(s, 'INVALID_OPENING', () => s.setExtent(0.24, 0, 9.47, 10))
  expect(ids).toEqual(['door'])
  expect(preview.result.affectedIds).toEqual(ids)
  expect(preview.candidate.room.width).toBe(9.5)
  expect(preview.candidate.instances[0]).toMatchObject({ wallAlong: 2.5, wallGridPhase: 0.5 })
  expect(s.canRedo).toBe(true)
})
test('phase survives group edits. Explicit wall attachment clears it', () => {
  const s = room(),
    id = ok(s.placeOnWall('art', 'back', 3, 2))
  ok(s.setExtent(-0.25, 0, 10.5, 10))
  ok(s.move([id], 0.6, 0))
  ok(s.duplicate([id], 1, 0))
  expect(s.layout.instances.map((i) => i.wallGridPhase)).toEqual([0.5, 0.5])
  const altered = s.layout
  altered.instances[0].wallGridPhase = 0
  expect(layoutEqual(altered, s.layout)).toBe(false)
  rejected(s, 'OFF_GRID', () => s.replace(altered))
  for (const phase of [-0.5, 0.25, 1, NaN, Infinity]) {
    altered.instances[0].wallGridPhase = phase
    rejected(s, 'INVALID_ATTACHMENT', () => s.replace(altered))
  }
  const badY = s.layout
  badY.instances[0].position.y = 2.5
  rejected(s, 'OFF_GRID', () => s.replace(badY))
  const tooWide = s.catalog
  tooWide.items[1].bounds = { min: [0, 0, -5], max: [0, 1, 5] }
  rejected(s, 'OUTSIDE_WALL', () => s.refreshCatalog(tooWide))
  const preview = s.previewSetWallAttachment(id, 'back', 4.4, 2.4)
  ok(s.setWallAttachment(id, 'back', 4.4, 2.4))
  expect(s.layout).toEqual(preview.candidate)
  expect(s.layout.instances[0]).toMatchObject({ wallGridPhase: 0, wallAlong: 4, position: { y: 2 } })
  expect(s.layout.instances[1].wallGridPhase).toBe(0.5)
})
test('rejected first wall placement and failed migration preserve v1 and saved history', () => {
  const s = room()
  rejected(s, 'OUTSIDE_WALL', () => s.placeOnWall('art', 'right', 0, 2))
  expect(s.layout.version).toBe(1)
  expect(s.canUndo).toBe(false)
  ok(s.place('chair', 0, 0))
  ok(s.place('art', -5, 0, 0, 2))
  ok(s.markSaved())
  ok(s.place('chair', 1, 0))
  ok(s.undo())
  rejected(s, 'INVALID_ELEVATION', () => s.placeOnWall('art', 'front', 3, 0))
  rejected(s, 'AREA_OUTSIDE_EXTENT', () => s.setAreas([area('bad', 0, 0, 6, 6)]))
  const legacy = s.layout
  expect(legacy.version).toBe(1)
  expect(s.canRedo).toBe(true)
  ok(s.setAreas([area('a', -4, -4, 4, 4)]))
  expect(s.layout.version).toBe(2)
  for (const [i, original] of legacy.instances.entries())
    expect(s.layout.instances[i]).toMatchObject(original)
  expect(s.layout.instances[1]).toMatchObject({ wallId: 'left', legacyWallFootprint: true })
  ok(s.undo())
  expect(s.layout).toEqual(legacy)
})
test.each(wallIds)(
  'explicit %s attachments enforce original geometry, opening conflicts and movement rules',
  (wall) => {
    const s = room()
    const preview = s.previewPlaceOnWall('art', wall, 2, 2)
    ok(preview.result)
    expect(s.layout.version).toBe(1)
    const id = ok(s.placeOnWall('art', wall, 2, 2))
    ok(s.setWallAttachment(id, wall, 3, 3))
    expect(s.layout.instances[0].position).toEqual(wallPosition(s.layout.room, wall, 3, 3))
    ok(s.duplicate([id]))
    expect(s.layout.instances[1].instanceId).not.toBe(id)
    expect(s.layout.instances[1]).toMatchObject({ wallId: wall, wallAlong: 3 })
    rejected(s, 'OPENING_CONFLICT', () => s.setWallOpenings([{ ...opening(wall), along: 3 }]))
    rejected(s, 'OUTSIDE_WALL', () => s.setWallAttachment(id, wall, 0, 3))
    rejected(s, 'INVALID_ATTACHMENT', () => s.setWallAttachment(id, wall, 3, NaN))
    ok(s.undo())
    ok(s.undo())
    expect(s.layout.instances[0].position.y).toBe(2)
  },
)
test.each(wallIds)('wall-height blockers list only affected openings and decorations on %s', (wall) => {
  const c = catalog(1)
  c.items[1].bounds = { min: [0, -1, 0], max: [1, 1, 1] }
  const s = new Session(c, room().layout)
  ok(s.setWallOpenings([opening(wall)]))
  const blocker = ok(s.placeOnWall('art', wall, 6, 3))
  ok(s.placeOnWall('art', wall, 8, 1))
  const original = s.layout
  expect(rejected(s, 'WALL_HEIGHT_CONFLICT', () => s.setWallHeight(3.9))).toEqual(['window', blocker])
  expect(rejected(s, 'OPENING_ABOVE_WALL', () => s.setWallHeight(4))).toEqual(['window'])
  ok(s.setWallHeight(4.5))
  ok(s.setWallOpenings([]))
  expect(rejected(s, 'DECORATION_ABOVE_WALL', () => s.setWallHeight(3.999))).toEqual([blocker])
  ok(s.setWallHeight(4))
  expect(s.layout.instances).toEqual(original.instances)
  ok(s.undo())
  expect(s.layout.room.wallHeight).toBe(4.5)
  ok(s.redo())
  expect(s.layout.room.wallHeight).toBe(4)
})
test('height migration retains legacy footprint and validates new limits without rewriting old saves', () => {
  const c = catalog(1)
  c.items[1].bounds = { min: [0, -3, -0.5], max: [0.1, 3, 0.5] }
  const s = new Session(c, room().layout)
  const id = ok(s.place('art', -5, 0, 0, 2))
  ok(s.place('chair', 0, 0, 2, 0.25))
  const original = s.layout
  expect(s.setWallHeight(5.00005).code).toBe('NO_CHANGE')
  rejected(s, 'DECORATION_ABOVE_WALL', () => s.setWallHeight(2.49))
  rejected(s, 'REVISION_CONFLICT', () => s.setWallHeight(3, 10))
  for (const height of [NaN, -Infinity, 0.59, 1000.1])
    rejected(s, 'INVALID_WALL_HEIGHT', () => s.setWallHeight(height))
  ok(s.setWallHeight(2.5))
  expect(s.layout.instances[0].legacyWallFootprint).toBe(true)
  rejected(s, 'INVALID_ELEVATION', () => s.setWallAttachment(id, 'left', 5, 2))
  ok(s.duplicate([id]))
  expect(s.layout.instances.at(-1)!.legacyWallFootprint).toBe(true)
  ok(s.undo())
  ok(s.undo())
  expect(s.layout).toEqual(original)
  expect(defaultRoom().wallHeight).toBe(4.8)
  for (const height of [0.3, 1001]) {
    const layout = emptyLayout()
    layout.room.wallHeight = height
    const loaded = new Session(c, layout)
    expect(loaded.layout.room.wallHeight).toBe(height)
    ok(loaded.setWallHeight(0.6))
    ok(loaded.setWallHeight(1000))
  }
})
test('area membership freezes floor pivots including shared edges and unavailable furniture', () => {
  const s = room()
  const members = [
    ok(s.place('chair', -1, 0, 3, 0.21)),
    ok(s.place('chair', -2, -2)),
    ok(s.place('chair', 0, 0)),
  ]
  ok(s.place('chair', 0.5, 0))
  ok(s.place('floor', 0, 0))
  ok(s.placeOnWall('art', 'back', 4, 2))
  const layout = s.layout
  layout.instances.push({
    instanceId: 'retained',
    furnitureId: 'missing',
    position: { x: -1, y: 0.35, z: 1 },
    quarterTurns: 0,
  })
  members.push('retained')
  ok(s.openDocument(layout, true))
  ok(s.setAreas([area('a', -2, -2, 0, 5), area('b', 0, -2, 2, 5)]))
  const before = s.layout,
    plan = s.planAreaMove('a')
  expect(plan.memberIds).toEqual(members)
  expect(Object.isFrozen(plan.memberIds)).toBe(true)
  const preview = s.previewTranslateArea(plan, -0.62, -0.34)
  ok(preview.result)
  expect(s.layout).toEqual(before)
  const result = s.translateArea(plan, -0.62, -0.34)
  ok(result)
  expect(result.affectedIds).toEqual(members)
  expect(s.layout).toEqual(preview.candidate)
  expect(s.layout.areas![0].vertices[0]).toEqual(point(-2.5, -2.5))
  expect(s.layout.areas![0].flooringId).toBe('floor')
  for (const [n, i] of before.instances.entries()) {
    const expected = structuredClone(i)
    if (members.includes(i.instanceId)) {
      expected.position.x -= 0.5
      expected.position.z -= 0.5
    }
    expect(s.layout.instances[n]).toEqual(expected)
  }
  ok(s.undo())
  expect(s.layout).toEqual(before)
  expect(s.translateArea('a', 0.03, 0.01, true).code).toBe('NO_CHANGE')
  expect(s.canRedo).toBe(true)
  ok(s.translateArea('a', -0.5, -0.5))
  expect(s.layout.instances).toEqual(before.instances)
})
test('invalid translations show the attempted geometry and block the entire change', () => {
  const s = room()
  ok(s.place('chair', -2, 0))
  ok(s.setAreas([area('a', -2, -1, 0, 1), area('b', 0, -1, 2, 1)]))
  ok(s.markSaved())
  ok(s.translateArea('a', -0.5, 0))
  ok(s.undo())
  const plan = s.planAreaMove('a')
  for (const [dx, code] of [
    [1, 'AREA_OVERLAP'],
    [-3, 'OUTSIDE_ROOM'],
    [-4, 'AREA_OUTSIDE_EXTENT'],
  ] as const) {
    const preview = s.previewTranslateArea(plan, dx, 0)
    const ids = rejected(s, code, () => s.translateArea(plan, dx, 0))
    expect(preview.result).toMatchObject({ code, affectedIds: ids })
    expect(preview.candidate.areas![0].vertices[0].x).toBe(-2 + dx)
    expect(preview.candidate.instances[0].position.x).toBe(-2 + dx)
  }
  ok(s.redo())
  ok(s.undo())
  rejected(s, 'REVISION_CONFLICT', () => s.translateArea(plan, -0.5, 0))
  expect(s.previewTranslateArea(plan, -0.5, 0).result.code).toBe('REVISION_CONFLICT')
})
test('foreign area plans and catalog membership changes reject gestures', () => {
  const seed = room()
  ok(seed.place('chair', 0, 0))
  ok(seed.setAreas([area('a', -1, -1, 1, 1)]))
  const s = new Session(seed.catalog, seed.layout),
    other = new Session(seed.catalog, seed.layout)
  const plan = s.planAreaMove('a')
  rejected(other, 'INVALID_AREA_PLAN', () => other.translateArea(plan, 1, 0))
  const c = s.catalog
  c.items[0].placement = 'background'
  ok(s.refreshCatalog(c))
  rejected(s, 'AREA_MEMBERSHIP_CHANGED', () => s.translateArea(plan, 1, 0))
})
test.each([0, 1, 2, 3])('corner %i keeps the opposite anchor and furniture', (corner) => {
  const s = room()
  ok(s.place('chair', 0, 0))
  ok(s.setAreas([area('room', -2, -2, 2, 2)]))
  const before = s.layout,
    old = before.areas![0].vertices[corner],
    opposite = (corner + 2) % 4
  const params = ['room', corner, old.x + Math.sign(old.x), old.z + Math.sign(old.z)] as const
  const preview = s.previewResizeAreaCorner(...params)
  ok(s.resizeAreaCorner(...params))
  expect(s.layout).toEqual(preview.candidate)
  expect(s.layout.areas![0].vertices[opposite]).toEqual(before.areas![0].vertices[opposite])
  expect(s.layout.instances).toEqual(before.instances)
  expect(isRectangle(s.layout.areas![0].vertices)).toBe(true)
  rejected(s, 'INVALID_RECTANGLE', () => s.resizeAreaCorner('room', corner, -old.x, -old.z))
  ok(s.undo())
  expect(s.layout).toEqual(before)
  ok(s.redo())
})
test('concave and diagonal polygons triangulate in either order, including boundary membership', () => {
  const s = room()
  const vertices = [point(-4, -4), point(0, -4), point(0, -2), point(-2, -2), point(-2, 0), point(-4, 0)]
  const diagonal = [point(1, 1), point(4, 1), point(4, 4)]
  ok(
    s.setAreas([
      { id: 'L', name: 'Reading', vertices },
      { id: 'd', name: 'Counter', vertices: diagonal },
    ]),
  )
  for (const p of [vertices, vertices.toReversed()]) {
    expect(triangulate(p)).toHaveLength(12)
    expect(contains(p, point(-2, -1))).toBe(true)
    expect(contains(p, point(-2, -1), false)).toBe(false)
    expect(contains(p, point(-1, -1))).toBe(false)
  }
  rejected(s, 'AREA_OVERLAP', () => s.translateArea('d', -4, -4))
  rejected(s, 'INVALID_POLYGON', () => s.setAreaVertex('L', 1, -4, 0))
  const preview = s.previewSetAreaVertex('d', 2, 3.44, 4)
  ok(s.setAreaVertex('d', 2, 3.44, 4))
  expect(s.layout).toEqual(preview.candidate)
  expect(s.layout.areas![1].vertices[2].x).toBe(3.5)
})
test('shared boundaries are allowed, but coincident, crossing, degenerate and backtracking polygons fail', () => {
  const s = room()
  ok(s.setAreas([area('a', -4, -4, 0, 0), area('b', 0, -4, 4, 0)]))
  rejected(s, 'AREA_OVERLAP', () => s.setAreas([area('a', -4, -4, 0, 0), area('b', -4, -4, 0, 0)]))
  for (const vertices of [
    [point(-2, -2), point(2, 2), point(-2, 2), point(2, -2)],
    [point(-1, 0), point(1, 0), point(0, 0), point(0, 1)],
    [point(0, 0), point(1, 0), point(2, 0)],
    [point(0, 0), point(1, 0)],
    [point(0, 0), point(0, 0), point(1, 1)],
    Array.from({ length: 257 }, (_, i) => point(Math.sin(i), Math.cos(i))),
  ])
    rejected(s, 'INVALID_POLYGON', () => s.setAreas([{ id: 'bad', name: 'bad', vertices }]))
  rejected(s, 'INVALID_ROOM_STYLE', () =>
    s.setAreas([{ id: 'bad', name: 'bad', vertices: rectangle(-1, -1, 1, 1), flooringId: 'paper' }]),
  )
})
test('enclosure-matching area resizes with the room, preserving furniture at an offset center', () => {
  const s = room()
  ok(s.place('chair', 1, 1))
  ok(s.setAreas([area('cafe', -5, -5, 5, 5)]))
  const instances = s.layout.instances
  ok(s.setExtent(1, 1, 1, 1))
  expect(s.layout.areas![0].vertices).toEqual(rectangle(0.5, 0.5, 1.5, 1.5))
  expect(s.layout.instances).toEqual(instances)
})
