import { expect, test } from 'vitest'
import { parseLayout, rectangle, signedArea2, type Position } from '../index'
import { area, ok, rejected, session } from './fixture'

const point = (x: number, z: number): Position => ({ x, y: 0, z })
const polygon = (...coords: [number, number][]) => coords.map(([x, z]) => point(x, z))

test('one split inherits both styles, retains identity and leaves all furniture and openings fixed', () => {
  const s = session()
  ok(s.place('chair', 0, 0))
  ok(s.placeOnWall('art', 'left', 1.2, 1.2))
  ok(s.setWallOpenings([{ id: 'door', wallId: 'right', along: 1.8, width: 1, bottom: 0, height: 2 }]))
  const original = { ...area('Cafe', -2, -2, 2, 2), wallpaperId: 'paper' }
  ok(s.setAreas([original, area('Cafe 2', 2, -2, 3, 2)]))
  const before = s.layout,
    revision = s.revision
  ok(s.splitArea('Cafe', point(0, -1), point(0, 1), revision))
  const after = s.layout
  expect(s.revision).toBe(revision + 1)
  const [active, copy, untouched] = after.areas!
  expect(active).toEqual({ ...original, vertices: rectangle(-2, -2, 0, 2) })
  expect(copy).toMatchObject({
    name: 'Cafe 3',
    flooringId: 'floor',
    wallpaperId: 'paper',
    vertices: rectangle(0, -2, 2, 2),
  })
  expect(copy.id).not.toBe(active.id)
  expect(copy.color).not.toBe(active.color)
  expect(untouched).toEqual(before.areas![1])
  expect(after.instances).toEqual(before.instances)
  expect(after.openings).toEqual(before.openings)
  expect(parseLayout(JSON.stringify(after), s.catalog)).toEqual(after)
  ok(s.undo())
  expect(s.layout).toEqual(before)
  ok(s.redo())
  expect(s.layout).toEqual(after)
  ok(s.mergeAreas(active.id, copy.id))
  expect(s.layout).toEqual(before)
  ok(s.undo())
  expect(s.layout).toEqual(after)
})

test('diagonal through two corners creates independent triangles and merges either winding', () => {
  const s = session()
  const a = area('A', -2, -2, 2, 2)
  ok(s.setAreas([a]))
  ok(s.splitArea('A', point(1, 1), point(-1, -1)))
  const [first, second] = s.layout.areas!
  expect(first.vertices).toHaveLength(3)
  expect(second.vertices).toHaveLength(3)
  ok(s.translateArea(second.id, -0.6, 0.6))
  expect(s.layout.areas![0]).toEqual(first)
  ok(s.setAreas([first, { ...second, vertices: second.vertices.reverse() }]))
  ok(s.mergeAreas(first.id, second.id))
  expect(s.layout.areas).toEqual([a])
})

test('a concave region can split along an elbow and merge across a partial shared edge', () => {
  const s = session()
  const shape = polygon([-2, -2], [2, -2], [2, 0], [0, 0], [0, 2], [-2, 2])
  ok(s.setAreas([{ ...area('L', -2, -2, 2, 2), vertices: shape }]))
  ok(s.splitArea('L', point(0, 0), point(1, 0)))
  const [a, b] = s.layout.areas!
  expect(a.vertices).toHaveLength(4)
  expect(b.vertices).toHaveLength(4)
  ok(s.mergeAreas(a.id, b.id))
  expect(s.layout.areas![0].vertices).toEqual(shape)
  ok(s.splitArea('L', point(-1, 0), point(0, -2)))
  const parts = s.layout.areas!
  expect(parts.reduce((n, p) => n + signedArea2(p.vertices), 0)).toBeCloseTo(signedArea2(shape))
  ok(s.mergeAreas(parts[0].id, parts[1].id))
  expect(s.layout.areas![0].vertices).toEqual(shape)
})

test('merging different styles asks for one full Interior, keeping the active name, id and color', () => {
  const s = session()
  const a = area('left', -2, -2, 0, 2)
  const b = {
    id: 'right',
    name: 'Right',
    color: '#abcdef',
    wallpaperId: 'paper',
    vertices: rectangle(0, -1, 2, 1),
  }
  ok(s.setAreas([a, b]))
  ok(s.place('chair', 0, 0))
  const before = s.layout
  rejected(s, 'AREA_STYLE_REQUIRED', () => s.mergeAreas('left', 'right'))
  rejected(s, 'AREA_STYLE_REQUIRED', () => s.mergeAreas('left', 'right', 'another'))
  rejected(s, 'REVISION_CONFLICT', () => s.mergeAreas('left', 'right', 'left', 0))
  ok(s.mergeAreas('left', 'right', 'right'))
  const merged = s.layout.areas![0]
  expect(merged).toMatchObject({ id: a.id, name: a.name, color: a.color, wallpaperId: 'paper' })
  expect(merged.flooringId).toBeUndefined()
  expect(merged.vertices).toHaveLength(8)
  expect(s.layout.instances).toEqual(before.instances)
  ok(s.undo())
  expect(s.layout).toEqual(before)
  ok(s.mergeAreas('left', 'right', 'left'))
  expect(s.layout.areas![0].flooringId).toBe('floor')
  expect(s.layout.areas![0].wallpaperId).toBeUndefined()
})

test('rejects tangent, ambiguous, nonfinite, stale or missing cuts without partial changes', () => {
  const s = session()
  const shape = polygon([-2, -2], [2, -2], [2, 2], [1, 2], [1, -1], [-1, -1], [-1, 2], [-2, 2])
  ok(s.setAreas([{ ...area('U', -2, -2, 2, 2), vertices: shape }]))
  rejected(s, 'INVALID_AREA_SPLIT', () => s.splitArea('U', point(0, 0), point(1, 0)))
  rejected(s, 'INVALID_AREA_SPLIT', () => s.splitArea('U', point(2, 1), point(2, -2)))
  rejected(s, 'INVALID_SPLIT_LINE', () => s.splitArea('U', point(NaN, 0), point(0, 1)))
  rejected(s, 'INVALID_SPLIT_LINE', () => s.splitArea('U', point(0, 1), point(0, 1)))
  rejected(s, 'UNKNOWN_AREA', () => s.splitArea('missing', point(0, 1), point(0, -1)))
  rejected(s, 'REVISION_CONFLICT', () => s.splitArea('U', point(0, 1), point(0, -1), 0))
  ok(s.splitArea('U', point(0, 1), point(0, -1)))
  const [a, b] = s.layout.areas!
  ok(s.mergeAreas(a.id, b.id))
  expect(s.layout.areas![0].vertices).toEqual(shape)
})

test('merge rejects a hole, corner-only contact, gaps and self-merge atomically', () => {
  const s = session()
  const shape = polygon([-2, -2], [2, -2], [2, 2], [1, 2], [1, -1], [-1, -1], [-1, 2], [-2, 2])
  ok(s.setAreas([{ ...area('U', -2, -2, 2, 2), vertices: shape }, area('bar', -1, 1, 1, 2)]))
  rejected(s, 'INVALID_AREA_MERGE', () => s.mergeAreas('U', 'bar'))
  ok(s.setAreas([area('A', -2, -2, 0, 0), area('B', 0, 0, 1, 1), area('C', 1, 1, 2, 2)]))
  rejected(s, 'NO_SHARED_BOUNDARY', () => s.mergeAreas('A', 'B'))
  rejected(s, 'NO_SHARED_BOUNDARY', () => s.mergeAreas('A', 'C'))
  rejected(s, 'INVALID_AREA_MERGE', () => s.mergeAreas('A', 'A'))
  rejected(s, 'UNKNOWN_AREA', () => s.mergeAreas('A', 'unknown'))
})
