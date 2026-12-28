import { expect } from 'vitest'
import { Session, emptyLayout, rectangle } from '../index'
import type { Area, Catalog, CommandResult, Item } from '../index'

export function catalog(gridUnit = 0.6): Catalog {
  function item(id: string, placement: Item['placement'] = 'floor', width = 1, depth = 1): Item {
    return {
      id,
      placement,
      name: id,
      category: placement,
      theme: 'Theme',
      width,
      depth,
      height: 1,
      available: id !== 'missing',
    }
  }
  return {
    version: 1,
    gridUnit,
    items: [
      item('chair'),
      item('art', 'wall'),
      item('wide', 'floor', 2),
      item('desk', 'floor', 3, 3),
      item('missing'),
      item('floor', 'flooring'),
      item('paper', 'wallpaper'),
      item('background', 'background'),
    ],
  }
}
export function session(grid = 0.6, size = 6, height = 4.8) {
  const layout = emptyLayout()
  layout.room = { ...layout.room, width: size, depth: size, grid, wallHeight: height }
  return new Session(catalog(grid), layout)
}
export function area(id: string, x: number, z: number, X: number, Z: number): Area {
  return { id, name: id, color: '#ddeeff', flooringId: 'floor', vertices: rectangle(x, z, X, Z) }
}
export function ok(result: CommandResult) {
  expect(result.success, result.code + ' ' + result.message).toBe(true)
  return result.instanceIds[0]
}
export function rejected(s: Session, code: string, command: () => CommandResult) {
  const state = () => [
    s.revision,
    s.savedRevision,
    s.catalogRevision,
    s.isDirty,
    s.canUndo,
    s.canRedo,
    JSON.stringify(s.layout),
  ]
  const before = state()
  const result = command()
  expect(result).toMatchObject({ success: false, code, revision: s.revision })
  expect(state()).toEqual(before)
  return result.affectedIds
}
