import { finite, nonempty, requireValid as check, ValidationError } from './model'
import type { Catalog, Instance, Item, Layout, Position, Room } from './model'
import { validateGeometry, validateRoom, wallLength, wallPosition, wallTurns } from './geometry'

// System.Math.Round(float / float, MidpointRounding.ToEven) rounds ties to the
// nearest even cell. Math.round has different behavior, especially for negatives.
export function snap(value: number, grid: number) {
  const scaled = Math.fround(Math.fround(value) / Math.fround(grid))
  const low = Math.floor(scaled)
  const cells = scaled - low === 0.5 ? (low % 2 ? low + 1 : low) : Math.round(scaled)
  // A grid serialized by Unity is already a binary32. Keep its product
  // binary32 too, so e.g. 10 × 0.6000000238418579 is exactly 6 metres.
  if (cells === 0) return 0
  return grid === Math.fround(grid) ? Math.fround(cells * grid) : cells * grid
}
export function snapStep(item: Item, room: Room) {
  return item.placement === 'floor' ? room.grid / 2 : room.grid
}
export function isRoomStyle(item: Item) {
  return item.placement === 'flooring' || item.placement === 'wallpaper' || item.placement === 'background'
}
export function find(catalog: Catalog, id: string) {
  const item = catalog.items.find((i) => i.id === id)
  if (!item) throw new ValidationError('UNKNOWN_ITEM', id ?? 'null')
  return item
}
export function search(catalog: Catalog, query = '', category = '', theme = '') {
  const needle = query.toLowerCase()
  return catalog.items.filter(
    (i) =>
      (!category || i.category === category) &&
      (!theme || i.theme === theme) &&
      (!needle ||
        [i.id, i.name, i.category, i.theme, i.sourceAlias].join(' ').toLowerCase().includes(needle)),
  )
}
export function validateCatalog(catalog: Catalog) {
  check(
    catalog &&
      catalog.version === 1 &&
      Array.isArray(catalog.items) &&
      finite(catalog.gridUnit) &&
      Math.fround(catalog.gridUnit) > 0,
    'INVALID_CATALOG',
    'Expected a version 1 catalog, items array and positive finite gridUnit.',
  )
  const ids = new Set<string>()
  for (const item of catalog.items) {
    check(
      item && nonempty(item.id) && !ids.has(item.id),
      'INVALID_CATALOG',
      'Catalog ids must be unique and nonempty.',
    )
    ids.add(item.id)
    check(
      [item.width, item.depth, item.height].every((v) => finite(v) && Math.fround(v) > 0),
      'INVALID_CATALOG',
      'Catalog footprint dimensions must be positive and finite: ' + item.id,
    )
    check(
      item.placement === 'floor' || item.placement === 'wall' || isRoomStyle(item),
      'INVALID_CATALOG',
      'Unknown placement type: ' + item.id,
    )
  }
}
export function footprint(catalog: Catalog, item: Item, turns: number) {
  const w = Math.max(0.01, item.width * catalog.gridUnit)
  const d = Math.max(0.01, item.depth * catalog.gridUnit)
  return turns % 2 ? { width: d, depth: w } : { width: w, depth: d }
}
export function validateFloorElevation(elevation: number, room: Room, ...ids: string[]) {
  check(
    finite(elevation) && elevation >= 0 && elevation <= room.wallHeight,
    'INVALID_ELEVATION',
    'Floor elevation must be between zero and the wall height.',
    ...ids,
  )
}
export function constrain(
  catalog: Catalog,
  item: Item,
  position: Position,
  turns: number,
  room: Room,
): Position {
  validateRoom(room)
  check(
    position && finite(position.x) && finite(position.y) && finite(position.z),
    'INVALID_TRANSFORM',
    'Position must be finite.',
  )
  check(
    Number.isInteger(turns) && turns >= 0 && turns <= 3,
    'INVALID_ROTATION',
    'quarterTurns must be 0, 1, 2 or 3.',
  )
  if (isRoomStyle(item)) return { x: 0, y: 0, z: 0 }
  const step = snapStep(item, room)
  const y = item.placement === 'floor' && position.y !== -1 ? position.y : 0
  if (item.placement === 'floor') validateFloorElevation(y, room)
  const p = { x: snap(position.x, step), y, z: snap(position.z, step) }
  const { centerX: cx = 0, centerZ: cz = 0 } = room
  if (item.placement === 'wall') {
    const leftX = cx - room.width / 2,
      backZ = cz + room.depth / 2
    if (Math.abs(p.x - leftX) < Math.abs(p.z - backZ)) p.x = leftX
    else p.z = backZ
    const left = Math.abs(p.x - leftX) < 0.001
    const distance = Math.abs(left ? p.z - cz : p.x - cx)
    check(
      distance + (item.width * catalog.gridUnit) / 2 <= (left ? room.depth : room.width) / 2 + 0.001,
      'OUTSIDE_ROOM',
      'Wall item must fit along the wall.',
    )
  } else {
    const { width, depth } = footprint(catalog, item, turns)
    check(
      Math.abs(p.x - cx) + width / 2 <= room.width / 2 + 0.001 &&
        Math.abs(p.z - cz) + depth / 2 <= room.depth / 2 + 0.001,
      'OUTSIDE_ROOM',
      'The item footprint must fit inside the room.',
    )
  }
  return p
}
export function wallElevation(catalog: Catalog, item: Item, elevation: number, room: Room) {
  check(finite(elevation), 'INVALID_ELEVATION', 'Elevation must be finite.')
  const y = snap(elevation, room.grid),
    half = (item.height * catalog.gridUnit) / 2
  check(
    y >= half - 0.001 && y + half <= room.wallHeight + 0.001,
    'INVALID_ELEVATION',
    'Wall item must fit vertically within the wall.',
  )
  return y
}
function boundsSpan(item: Item, axis: number) {
  const b = item.bounds
  return b && b.min?.length >= 3 && b.max?.length >= 3 ? b.max[axis] - b.min[axis] : 0
}
export function attachmentWidth(catalog: Catalog, item: Item) {
  return Math.max(item.width * catalog.gridUnit, boundsSpan(item, 2))
}
export function attachmentHeight(catalog: Catalog, item: Item) {
  return Math.max(item.height * catalog.gridUnit, boundsSpan(item, 1))
}
export function attachmentHalfHeight(catalog: Catalog, item: Item, instance: Instance) {
  return (instance.legacyWallFootprint ? item.height * catalog.gridUnit : attachmentHeight(catalog, item)) / 2
}
export function validateAttachment(catalog: Catalog, item: Item, instance: Instance, layout: Layout) {
  const {
    wallId = '',
    wallAlong: at = 0,
    wallGridPhase: phase = 0,
    position: pos,
    legacyWallFootprint,
  } = instance
  const { grid } = layout.room
  const half = (legacyWallFootprint ? item.width * catalog.gridUnit : attachmentWidth(catalog, item)) / 2
  const h = attachmentHalfHeight(catalog, item, instance)
  check(
    finite(phase) &&
      phase >= 0 &&
      phase < grid &&
      (phase === 0 || Math.abs(phase - grid / 2) < Math.min(0.0001, grid / 4)),
    'INVALID_ATTACHMENT',
    'Wall grid phase must be zero or half a grid cell.',
  )
  check(
    pos && finite(at) && finite(pos.x) && finite(pos.y) && finite(pos.z),
    'INVALID_ATTACHMENT',
    'Attachment coordinates must be finite.',
  )
  check(
    at - half >= -0.001 && at + half <= wallLength(layout.room, wallId) + 0.001,
    'OUTSIDE_WALL',
    'Decoration footprint crosses a wall edge.',
  )
  check(
    pos.y - h >= -0.001 && pos.y + h <= layout.room.wallHeight + 0.001,
    'INVALID_ELEVATION',
    'Decoration footprint crosses the floor or wall top.',
  )
  const p = wallPosition(layout.room, wallId, at, pos.y)
  check(
    Math.abs(p.x - pos.x) < 0.001 &&
      Math.abs(p.z - pos.z) < 0.001 &&
      instance.quarterTurns === wallTurns(wallId),
    'ATTACHMENT_CONFLICT',
    'Decoration must retain its attached wall position and orientation.',
  )
  check(
    (legacyWallFootprint || Math.abs(snap(at - phase, grid) + phase - at) < 0.001) &&
      Math.abs(snap(pos.y, grid) - pos.y) < 0.001,
    'OFF_GRID',
    'Wall position and elevation must obey the wall grid.',
  )
  for (const o of layout.openings ?? []) {
    if (
      o.wallId === wallId &&
      at + half > o.along - o.width / 2 + 0.001 &&
      at - half < o.along + o.width / 2 - 0.001 &&
      pos.y + h > o.bottom + 0.001 &&
      pos.y - h < o.bottom + o.height - 0.001
    ) {
      throw new ValidationError(
        'OPENING_CONFLICT',
        'Decoration overlaps wall opening ' + o.id,
        instance.instanceId,
      )
    }
  }
}

export function validateLayout(catalog: Catalog, layout: Layout, allowUnavailable = false) {
  check(
    layout &&
      (layout.version === 1 || layout.version === 2) &&
      Array.isArray(layout.instances) &&
      (layout.name === undefined || typeof layout.name === 'string'),
    'INVALID_LAYOUT',
    'Expected version 1 or 2 layout and instances array.',
  )
  validateGeometry(layout)
  for (const a of layout.areas ?? []) {
    if (a.flooringId)
      check(
        find(catalog, a.flooringId).placement === 'flooring',
        'INVALID_ROOM_STYLE',
        'Area flooring id must reference flooring.',
      )
    if (a.wallpaperId)
      check(
        find(catalog, a.wallpaperId).placement === 'wallpaper',
        'INVALID_ROOM_STYLE',
        'Area wallpaper id must reference wallpaper.',
      )
  }
  const ids = new Set<string>(),
    styles = new Set<string>()
  for (const instance of layout.instances) {
    check(
      instance && nonempty(instance.instanceId) && !ids.has(instance.instanceId),
      'INVALID_INSTANCE',
      'Instances require unique nonempty ids.',
    )
    ids.add(instance.instanceId)
    try {
      const {
        position: pos,
        quarterTurns: turns,
        wallId,
        wallAlong = 0,
        wallGridPhase = 0,
        legacyWallFootprint = false,
      } = instance
      const item = find(catalog, instance.furnitureId)
      check(allowUnavailable || item.available, 'ASSET_UNAVAILABLE', instance.furnitureId)
      if (isRoomStyle(item)) {
        check(
          !styles.has(item.placement) && turns === 0,
          'INVALID_ROOM_STYLE',
          'Each room style must occur once with zero rotation.',
        )
        styles.add(item.placement)
      }
      check(
        (wallId === undefined || typeof wallId === 'string') && typeof legacyWallFootprint === 'boolean',
        'INVALID_ATTACHMENT',
        'Invalid wall metadata.',
      )
      check(
        layout.version !== 2 || item.placement !== 'wall' || wallId,
        'INVALID_ATTACHMENT',
        'Version 2 wall decorations require wall identity and along-wall coordinates.',
      )
      if (item.placement === 'wall' && wallId) {
        check(layout.version === 2, 'INVALID_LAYOUT', 'Explicit attachments require version 2.')
        validateAttachment(catalog, item, instance, layout)
        continue
      }
      check(
        !wallId && wallAlong === 0 && wallGridPhase === 0 && !legacyWallFootprint,
        'INVALID_ATTACHMENT',
        'Only wall furniture has attachment coordinates.',
      )
      const p = constrain(catalog, item, pos, turns, layout.room)
      check(pos.y >= 0 && pos.y <= layout.room.wallHeight, 'INVALID_ELEVATION', instance.instanceId)
      if (item.placement === 'wall') {
        p.y = wallElevation(catalog, item, pos.y, layout.room)
        const side = Math.abs(p.x - (layout.room.centerX ?? 0) + layout.room.width / 2) < 0.001 ? 0 : 1
        check(turns === side, 'INVALID_ROTATION', 'Wall objects must face inward from their attached wall.')
      }
      check(
        Math.hypot(p.x - pos.x, p.y - pos.y, p.z - pos.z) < 0.001,
        'OFF_GRID',
        'Positions must obey grid and placement rules: ' + instance.instanceId,
      )
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error
      throw new ValidationError(error.code, error.message, instance.instanceId)
    }
  }
}
