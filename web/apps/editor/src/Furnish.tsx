import { desktop } from './transport'
import { type CSSProperties, useRef, useMemo, useLayoutEffect } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { CirclePlay, LayoutGrid, Search, SlidersHorizontal, Undo2, X, TriangleAlert } from 'lucide-react'
import { isRoomStyle } from '@bluecafe/core'
import { catalogResults, instancesByItem, sortOptions, rowHeight, CatalogPositions } from './catalog'
import { useEditor, useFilters, placeItem, set, select } from './state'
import { startCatalogDrag } from './gestures'
import { Btn, Pop, Thumb, Toggle } from './ui'

const themeSchools = new Map([
  ['Abydos Classroom Set', 'abydos'],
  ['Game Development Department Set', 'millennium'],
  ['Gehenna Party Set', 'gehenna'],
  ['Highlander Train Set', 'highlander'],
  ['Hyakkiyako Set', 'hyakkiyako'],
  ['Millennium Tower Lounge Set', 'millennium'],
  ['Odyssey Cruise Furniture', 'odyssey'],
  ['Shanhaijing Unexplored Lands Set', 'shanhaijing'],
  ['Tea Party Set', 'trinity'],
  ['Trinity Classroom Set', 'trinity'],
  ['Valyrie Police School Set', 'valkyrie'], // Original catalog spelling
  ['Valkyrie Police School Set', 'valkyrie'],
  ['Wildhunt Campus Set', 'wildhunt'],
])

const categories: Record<string, string> = {
  Chair: 'Chairs',
  Table: 'Tables',
  Bed: 'Beds',
  Closet: 'Storage',
  Prop: 'Props',
  HomeAppliance: 'Appliances',
  FloorDecoration: 'Rugs & floor decor',
  WallDecoration: 'Wall decor',
  Trophy: 'Trophies',
  FurnitureEtc: 'Other furniture',
  Floor: 'Flooring',
  Wallpaper: 'Wallpaper',
  Background: 'Backgrounds',
}
const positions = new CatalogPositions()

export function Furnish() {
  const filters = useFilters()
  const { query, category, theme, availability, inCafe, sort } = filters
  const { catalog } = useEditor((s) => s.packs)
  const placing = useEditor((s) => s.placing)
  const selection = useEditor((s) => s.selection)
  const instances = useEditor((s) => s.layout.instances)
  const used = useMemo(() => instancesByItem(instances), [instances])
  const items = useMemo(() => catalogResults(catalog, filters, used), [catalog, filters, used])
  const themes = useMemo(
    () => [...new Set(catalog.items.map((i) => i.theme).filter(Boolean))].sort(),
    [catalog],
  )
  const samples = useMemo(
    () =>
      Object.keys(categories).map((c) => catalog.items.find((i) => i.category === c && i.thumbnailAvailable)),
    [catalog],
  )
  const scroll = useRef<HTMLDivElement>(null)
  const context = JSON.stringify([query, category, theme, availability, inCafe, sort])
  const rows = useVirtualizer({
    initialOffset: () => positions.restore(context, items),
    count: Math.ceil(items.length / 3),
    getScrollElement: () => scroll.current,
    estimateSize: () => rowHeight,
    overscan: 3,
  })
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = positions.restore(context, items)
  }, [catalog, context])
  const filter = useFilters.setState
  const filtered = !!theme || availability !== 'All' || inCafe || sort !== 'Catalog'
  const clearOptions = { theme: '', availability: 'All', inCafe: false, sort: 'Catalog' }
  function navigate(key: string, index: number) {
    const last = items.length - 1
    const delta: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 }
    const target = key === 'Home' ? 0 : key === 'End' ? last : Math.max(0, Math.min(last, index + delta[key]))
    if (!Number.isFinite(target)) return false
    rows.scrollToIndex(Math.floor(target / 3), { align: 'auto' })
    requestAnimationFrame(() =>
      scroll.current
        ?.querySelector<HTMLButtonElement>('[data-index="' + target + '"]')
        ?.focus({ preventScroll: true }),
    )
    return true
  }
  return (
    <>
      <div className="search-row">
        <label className="search">
          <Search />
          <input
            type="search"
            aria-label="Search furniture"
            placeholder="Search furniture"
            value={query}
            onChange={(e) => filter({ query: e.target.value })}
          />
        </label>
        <Pop label="Catalog filters" icon={<SlidersHorizontal className={filtered ? 'lit' : ''} />}>
          <h3>Catalog filters</h3>
          <label>
            Theme
            <select
              className="theme-filter"
              aria-label="Theme"
              value={theme}
              onChange={(e) => filter({ theme: e.target.value })}
            >
              <option value="">All themes</option>
              {themes.map((t) => {
                const school = themeSchools.get(t)
                const style =
                  !desktop && school
                    ? ({
                        '--logo': 'url(/api/schools/' + school + '.webp)',
                      } as CSSProperties)
                    : undefined
                return (
                  <option key={t} style={style}>
                    {t}
                  </option>
                )
              })}
            </select>
          </label>
          <label>
            Availability
            <select
              aria-label="Availability"
              value={availability}
              onChange={(e) => filter({ availability: e.target.value })}
            >
              {['All', 'Available', 'Animated', 'Unavailable'].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            Sort by
            <select aria-label="Sort by" value={sort} onChange={(e) => filter({ sort: e.target.value })}>
              {sortOptions.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <Toggle label="In this cafe" on={inCafe} change={(value) => filter({ inCafe: value })} />
          <button onClick={() => useFilters.temporal.getState().undo()}>
            <Undo2 />
            Previous filter
          </button>
          <button
            onClick={() =>
              filter({
                category: '',
                ...clearOptions,
                query: '',
              })
            }
          >
            Reset filters
          </button>
        </Pop>
      </div>
      <div className="categories">
        <Btn label="All categories" aria-pressed={!category} onClick={() => filter({ category: '' })}>
          <LayoutGrid />
        </Btn>
        {samples.map((item, i) => {
          const key = Object.keys(categories)[i]
          return (
            <Btn
              key={key}
              label={categories[key]}
              aria-pressed={category === key}
              onClick={() => filter({ category: key === category ? '' : key })}
            >
              {item ? <Thumb item={item} /> : <span>{categories[key].slice(0, 3)}</span>}
            </Btn>
          )
        })}
      </div>
      <div className="row results">
        <h3>{categories[category] || 'All furniture'}</h3>
        <span>
          {items.length.toLocaleString('en-US')} {items.length === 1 ? 'item' : 'items'}
        </span>
      </div>
      {filtered && (
        <button className="tag" onClick={() => filter(clearOptions)}>
          <span>
            {[
              inCafe ? 'In this cafe' : '',
              theme,
              availability === 'All' ? '' : availability,
              sort === 'Catalog' ? '' : sort,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <X />
        </button>
      )}
      <div
        className="catalog"
        ref={scroll}
        onScroll={(e) => positions.remember(context, items, e.currentTarget.scrollTop)}
      >
        <div style={{ height: rows.getTotalSize(), position: 'relative' }}>
          {rows.getVirtualItems().map((row) => (
            <div key={row.key} className="shelf" style={{ transform: 'translateY(' + row.start + 'px)' }}>
              {items.slice(row.index * 3, row.index * 3 + 3).map((item, column) => {
                const ids = used.get(item.id)
                const index = row.index * 3 + column
                const locate = inCafe && ids && !isRoomStyle(item)
                const pressed = locate
                  ? selection.length === ids.length && ids.every((id) => selection.includes(id))
                  : placing === item.id
                return (
                  <Btn
                    className="item"
                    data-id={item.id}
                    data-index={index}
                    onKeyDown={(e) => {
                      if (navigate(e.key, index)) e.preventDefault()
                    }}
                    label={[
                      item.name,
                      item.id,
                      ids && ids.length + ' in this cafe',
                      !item.available && 'Unavailable',
                      locate && 'Select placed furniture',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    key={item.id}
                    aria-pressed={pressed}
                    onClick={() =>
                      locate
                        ? select(pressed ? [] : ids)
                        : placing === item.id
                          ? set({ placing: undefined, preview: undefined })
                          : placeItem(item)
                    }
                    draggable={false}
                    onPointerDown={(e) => startCatalogDrag(e.nativeEvent, item)}
                  >
                    <div>
                      <Thumb item={item} />
                      {ids && (
                        <b
                          aria-hidden="true"
                          className="absolute bottom-1 left-1 rounded bg-[#18181e] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)] tabular-nums"
                        >
                          ×{ids.length}
                        </b>
                      )}
                      {item.animationPath && <CirclePlay className="badge" />}
                      {!item.available && <TriangleAlert className="badge warn" />}
                    </div>
                    <span>{item.name}</span>
                  </Btn>
                )
              })}
            </div>
          ))}
          {!items.length && (
            <p className="empty">No matching furniture. Try another category or clear the filters.</p>
          )}
        </div>
      </div>
    </>
  )
}
