import { describe, expect, it } from 'vitest'
import { type Catalog, type Item } from '@bluecafe/core'
import { catalogResults, CatalogPositions, instancesByItem, rowHeight } from './catalog'

const chair: Item = {
  id: '10',
  name: 'Chair',
  category: 'Chair',
  theme: 'School',
  placement: 'floor',
  width: 1,
  depth: 1,
  height: 1,
  available: true,
}
const catalog: Catalog = {
  version: 1,
  gridUnit: 0.6,
  items: [
    chair,
    { ...chair, id: '2', available: false },
    { ...chair, id: '51', name: 'Bench', theme: 'Park', animationPath: 'Animations/51.anim.json' },
    { ...chair, id: '8', name: 'Lamp', category: 'Prop' },
  ],
}
const used = instancesByItem(
  ['10', '2', '2', '51'].map((furnitureId, index) => ({
    furnitureId,
    instanceId: 'placed-' + index,
    position: { x: 0, y: 0, z: 0 },
    quarterTurns: 0,
  })),
)
const filters = { sort: 'Catalog', inCafe: false, availability: 'All', theme: '', category: '', query: '' }

describe('Furnish', () => {
  it('counts placements by furniture ID, including unavailable copies', () => {
    expect(used.get('2')).toEqual(['placed-1', 'placed-2'])
    expect(
      catalogResults(
        catalog,
        {
          ...filters,
          inCafe: true,
          availability: 'Unavailable',
          query: ' ChA ',
          category: 'Chair',
          theme: 'School',
        },
        used,
      ).map((i) => i.id),
    ).toEqual(['2'])
    expect(
      catalogResults(catalog, { ...filters, inCafe: true, availability: 'Animated' }, used).map((i) => i.id),
    ).toEqual(['51'])
    expect(catalogResults(catalog, { ...filters, inCafe: true, category: 'Prop' }, used)).toEqual([])
    expect(catalogResults(catalog, { ...filters, inCafe: true }, instancesByItem([]))).toEqual([])
  })
  it.each([
    ['ID ↑', ['2', '8', '10', '51']],
    ['ID ↓', ['51', '10', '8', '2']],
    ['Name A–Z', ['51', '2', '10', '8']],
    ['Name Z–A', ['8', '2', '10', '51']],
    ['Most used', ['2', '10', '51', '8']],
    ['Availability', ['8', '10', '51', '2']],
    ['Category', ['2', '10', '51', '8']],
    ['Theme', ['51', '2', '8', '10']],
  ] as const)('sorts by %s without reordering the original catalog', (sort, expected) => {
    expect(catalogResults(catalog, { ...filters, sort }, used).map((i) => i.id)).toEqual(expected)
    expect(catalogResults(catalog, filters, used).map((i) => i.id)).toEqual(['10', '2', '51', '8'])
  })
  it('restores a partial row by ID after a reordered pack and drops missing anchors', () => {
    const positions = new CatalogPositions()
    positions.remember('all', catalog.items, rowHeight + 7)
    expect(positions.restore('all', catalog.items)).toBe(rowHeight + 7)
    expect(positions.restore('chairs', catalog.items)).toBe(0)
    expect(positions.restore('all', catalog.items.toReversed())).toBe(7)
    expect(positions.restore('all', catalog.items.slice(0, -1))).toBe(0)
  })
})
