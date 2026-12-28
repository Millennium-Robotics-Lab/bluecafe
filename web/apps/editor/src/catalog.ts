import { search, type Catalog, type Item, type Layout } from '@bluecafe/core'

export const sortOptions = [
  'Catalog',
  'ID ↑',
  'ID ↓',
  'Name A–Z',
  'Name Z–A',
  'Category',
  'Theme',
  'Availability',
  'Most used',
]
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

export function instancesByItem(instances: Layout['instances']) {
  const used = new Map<string, string[]>()
  for (const { furnitureId, instanceId } of instances) {
    const group = used.get(furnitureId)
    if (group) group.push(instanceId)
    else used.set(furnitureId, [instanceId])
  }
  return used
}

interface Filters {
  query: string
  category: string
  theme: string
  availability: string
  sort: string
  inCafe: boolean
}

export function catalogResults(catalog: Catalog, filters: Filters, used: Map<string, string[]>) {
  const { query, category, theme, availability, sort, inCafe } = filters
  const results = search(catalog, query.trim(), category, theme).filter((item) => {
    if (inCafe && !used.has(item.id)) return false
    if (availability === 'Animated') return !!item.animationPath
    if (availability === 'All') return true
    return item.available === (availability === 'Available')
  })
  if (sort === 'Catalog') return results
  function compare(a: Item, b: Item) {
    switch (sort) {
      case 'ID ↓':
        return collator.compare(b.id, a.id)
      case 'Name A–Z':
        return collator.compare(a.name, b.name)
      case 'Name Z–A':
        return collator.compare(b.name, a.name)
      case 'Category':
        return collator.compare(a.category, b.category)
      case 'Theme':
        return collator.compare(a.theme, b.theme)
      case 'Availability':
        return Number(b.available) - Number(a.available)
      case 'Most used':
        return (used.get(b.id)?.length ?? 0) - (used.get(a.id)?.length ?? 0)
      default:
        return 0
    }
  }
  return results.sort((a, b) => compare(a, b) || collator.compare(a.id, b.id))
}

export const rowHeight = 116
// Keep the top item and its partial-row offset across drawer remounts and pack refreshes.
export class CatalogPositions {
  private anchors = new Map<string, { id: string; offset: number }>()
  remember(key: string, items: Item[], top: number) {
    const item = items[Math.floor(top / rowHeight) * 3]
    this.anchors.delete(key)
    if (!item || top <= 0) return
    this.anchors.set(key, { id: item.id, offset: top % rowHeight })
    if (this.anchors.size > 16) this.anchors.delete(this.anchors.keys().next().value!)
  }
  restore(key: string, items: Item[]) {
    const anchor = this.anchors.get(key)
    if (!anchor) return 0
    const index = items.findIndex((item) => item.id === anchor.id)
    return index < 0 ? 0 : Math.floor(index / 3) * rowHeight + anchor.offset
  }
}
