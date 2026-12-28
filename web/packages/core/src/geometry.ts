import { finite, nonempty, requireValid as check } from './model'
import type { Area, Layout, Position, Room } from './model'

const epsilon = 0.0001
export const wallIds = ['left', 'back', 'right', 'front'] as const
export type WallId = (typeof wallIds)[number]

export function rectangle(minX: number, minZ: number, maxX: number, maxZ: number): Position[] {
  return [
    { x: minX, y: 0, z: minZ },
    { x: maxX, y: 0, z: minZ },
    { x: maxX, y: 0, z: maxZ },
    { x: minX, y: 0, z: maxZ },
  ]
}
export function extent(room: Room) {
  const { centerX: x = 0, centerZ: z = 0, width, depth } = room
  return rectangle(x - width / 2, z - depth / 2, x + width / 2, z + depth / 2)
}
export function extentEqual(a: Room, b: Room) {
  return (
    a === b ||
    (a.width === b.width &&
      a.depth === b.depth &&
      (a.centerX ?? 0) === (b.centerX ?? 0) &&
      (a.centerZ ?? 0) === (b.centerZ ?? 0))
  )
}
export function wallTurns(id: string) {
  const turns = wallIds.indexOf(id as WallId)
  check(turns >= 0, 'UNKNOWN_WALL', 'Unknown wall: ' + id)
  return turns
}
export function wallLength(room: Room, id: string) {
  return wallTurns(id) % 2 ? room.width : room.depth
}
export function wallPosition(room: Room, id: string, along: number, y: number): Position {
  const { centerX: x = 0, centerZ: z = 0, width, depth } = room
  switch (wallTurns(id)) {
    case 0:
      return { x: x - width / 2, y, z: z - depth / 2 + along }
    case 1:
      return { x: x - width / 2 + along, y, z: z + depth / 2 }
    case 2:
      return { x: x + width / 2, y, z: z + depth / 2 - along }
    default:
      return { x: x + width / 2 - along, y, z: z - depth / 2 }
  }
}
export function along(room: Room, id: string, p: Position) {
  const { centerX: x = 0, centerZ: z = 0, width, depth } = room
  switch (wallTurns(id)) {
    case 0:
      return p.z - z + depth / 2
    case 1:
      return p.x - x + width / 2
    case 2:
      return z + depth / 2 - p.z
    default:
      return x + width / 2 - p.x
  }
}

export function isRectangle(poly: Position[]) {
  return (
    poly.length === 4 &&
    poly.every((p, i) => {
      const q = poly[(i + 1) % 4]
      return Math.abs(p.x - q.x) < epsilon !== Math.abs(p.z - q.z) < epsilon
    })
  )
}
function cross(a: Position, b: Position, p: Position) {
  return (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x)
}
function on(a: Position, b: Position, p: Position) {
  return (
    Math.abs(cross(a, b, p)) < epsilon &&
    p.x >= Math.min(a.x, b.x) - epsilon &&
    p.x <= Math.max(a.x, b.x) + epsilon &&
    p.z >= Math.min(a.z, b.z) - epsilon &&
    p.z <= Math.max(a.z, b.z) + epsilon
  )
}
function opposite(a: number, b: number) {
  return (a > epsilon && b < -epsilon) || (a < -epsilon && b > epsilon)
}
function intersect(a: Position, b: Position, c: Position, d: Position, proper = false) {
  if (opposite(cross(a, b, c), cross(a, b, d)) && opposite(cross(c, d, a), cross(c, d, b))) return true
  return !proper && (on(a, b, c) || on(a, b, d) || on(c, d, a) || on(c, d, b))
}
export function contains(poly: Position[], p: Position, boundary = true) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j],
      b = poly[i]
    if (on(a, b, p)) return boundary
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside
  }
  return inside
}
export function signedArea2(poly: Position[]) {
  return poly.reduce((sum, p, i) => {
    const q = poly[(i + 1) % poly.length]
    return sum + p.x * q.z - q.x * p.z
  }, 0)
}
// Vertices and proper crossings miss coincident edges. Probe on the inward side.
function interiorProbeInside(a: Position[], b: Position[]) {
  const inset = 0.0005 * Math.sign(signedArea2(a))
  return a.some((p, i) => {
    const q = a[(i + 1) % a.length]
    const dx = q.x - p.x,
      dz = q.z - p.z
    const k = inset / Math.hypot(dx, dz)
    const point = { x: (p.x + q.x) / 2 - dz * k, y: 0, z: (p.z + q.z) / 2 + dx * k }
    return contains(a, point, false) && contains(b, point, false)
  })
}
function overlaps(a: Position[], b: Position[]) {
  return (
    a.some((p) => contains(b, p, false)) ||
    b.some((p) => contains(a, p, false)) ||
    a.some((p, i) => b.some((q, j) => intersect(p, a[(i + 1) % a.length], q, b[(j + 1) % b.length], true))) ||
    interiorProbeInside(a, b) ||
    interiorProbeInside(b, a)
  )
}

export function triangulate(poly: Position[]): number[] {
  const indices = poly.map((_, i) => i)
  if (signedArea2(poly) < 0) indices.reverse()
  const result: number[] = []
  while (indices.length > 3) {
    const ear = indices.findIndex((b, i) => {
      const a = indices[(i + indices.length - 1) % indices.length]
      const c = indices[(i + 1) % indices.length]
      const tri = [poly[a], poly[b], poly[c]]
      if (cross(poly[a], poly[b], poly[c]) <= epsilon) return false
      if (indices.some((n) => n !== a && n !== b && n !== c && contains(tri, poly[n]))) return false
      result.push(a, b, c)
      return true
    })
    check(ear >= 0, 'INVALID_POLYGON', 'Cannot triangulate area.')
    indices.splice(ear, 1)
  }
  check(indices.length === 3, 'INVALID_POLYGON', 'Cannot triangulate area.')
  return result.concat(indices)
}

export function validateRoom(room: Room) {
  check(
    room &&
      [
        room.width,
        room.depth,
        room.wallHeight,
        room.grid,
        room.centerX === undefined ? 0 : room.centerX,
        room.centerZ === undefined ? 0 : room.centerZ,
      ].every(finite),
    'INVALID_ROOM',
    'Room dimensions must be finite.',
  )
  check(
    Math.fround(room.width) > 0 &&
      Math.fround(room.depth) > 0 &&
      Math.fround(room.wallHeight) > 0 &&
      Math.fround(room.grid) > 0 &&
      room.width <= 1000 &&
      room.depth <= 1000 &&
      room.grid <= Math.min(room.width, room.depth),
    'INVALID_ROOM',
    'Use positive dimensions up to 1000 and a grid no larger than the room.',
  )
}
function validatePolygon(area: Area, bounds: Position[]) {
  const p = area.vertices
  check(
    Array.isArray(p) && p.length >= 3 && p.length <= 256,
    'INVALID_POLYGON',
    'An area needs 3–256 vertices.',
  )
  check(
    p.every((v) => v && finite(v.x) && finite(v.z) && v.y === 0),
    'INVALID_POLYGON',
    'Vertices must be finite floor coordinates.',
  )
  for (let i = 0; i < p.length; i++) {
    const v = p[i],
      next = p[(i + 1) % p.length],
      prev = p[(i + p.length - 1) % p.length]
    check(contains(bounds, v), 'AREA_OUTSIDE_EXTENT', 'Area lies outside cafe: ' + area.id, area.id)
    check(
      Math.abs(v.x - next.x) + Math.abs(v.z - next.z) > epsilon,
      'INVALID_POLYGON',
      'Duplicate adjacent vertices.',
    )
    check(
      Math.abs(cross(prev, v, next)) > epsilon ||
        (v.x - prev.x) * (next.x - v.x) + (v.z - prev.z) * (next.z - v.z) > 0,
      'INVALID_POLYGON',
      'Adjacent edges cannot backtrack.',
    )
    for (let j = i + 2; j < p.length; j++) {
      if (i === 0 && j === p.length - 1) continue
      check(
        !intersect(v, next, p[j], p[(j + 1) % p.length]),
        'INVALID_POLYGON',
        'Area must be a simple polygon: ' + area.id,
      )
    }
  }
  check(Math.abs(signedArea2(p)) > epsilon, 'INVALID_POLYGON', 'Area needs nonzero area.')
}
export function validateGeometry(layout: Layout) {
  const { room, areas, openings } = layout
  validateRoom(room)
  if (layout.version === 1) {
    check(
      !room.centerX &&
        !room.centerZ &&
        (areas === undefined || (Array.isArray(areas) && !areas.length)) &&
        (openings === undefined || (Array.isArray(openings) && !openings.length)),
      'INVALID_LAYOUT',
      'Geometry requires layout version 2.',
    )
    return
  }
  check(
    layout.version === 2 && Array.isArray(areas) && Array.isArray(openings),
    'INVALID_LAYOUT',
    'Version 2 requires areas and openings arrays.',
  )
  const ids = new Set<string>()
  const bounds = extent(room)
  for (const area of areas) {
    check(
      area && nonempty(area.id) && !ids.has(area.id) && nonempty(area.name),
      'INVALID_AREA',
      'Areas require unique ids and names.',
    )
    ids.add(area.id)
    check(
      [area.flooringId, area.wallpaperId, area.color].every((s) => s === undefined || typeof s === 'string'),
      'INVALID_AREA',
      'Area styles and colors must be strings.',
    )
    validatePolygon(area, bounds)
  }
  for (let i = 0; i < areas.length; i++) {
    for (let j = i + 1; j < areas.length; j++) {
      check(
        !overlaps(areas[i].vertices, areas[j].vertices),
        'AREA_OVERLAP',
        'Named areas overlap.',
        areas[i].id,
        areas[j].id,
      )
    }
  }
  ids.clear()
  for (const o of openings) {
    check(o && nonempty(o.id) && !ids.has(o.id), 'INVALID_OPENING', 'Openings need unique ids.')
    ids.add(o.id)
    check(
      [o.along, o.width, o.bottom, o.height].every(finite) &&
        Math.fround(o.width) > 0 &&
        Math.fround(o.height) > 0 &&
        o.along - o.width / 2 >= -epsilon &&
        o.along + o.width / 2 <= wallLength(room, o.wallId) + epsilon &&
        o.bottom >= 0 &&
        o.bottom + o.height <= room.wallHeight + epsilon,
      'INVALID_OPENING',
      'Opening must fit its wall.',
      o.id,
    )
  }
}

function samePosition(p: Position, q: Position) {
  return p.x === q.x && p.y === q.y && p.z === q.z
}
export function geometryEqual(a: Layout, b: Layout) {
  const areas = b.areas ?? [],
    openings = b.openings ?? []
  return (
    (a.room.centerX ?? 0) === (b.room.centerX ?? 0) &&
    (a.room.centerZ ?? 0) === (b.room.centerZ ?? 0) &&
    (a.areas?.length ?? 0) === areas.length &&
    (a.openings?.length ?? 0) === openings.length &&
    (a.areas ?? []).every((p, i) => {
      const q = areas[i]
      return (
        p.id === q.id &&
        p.name === q.name &&
        (p.color ?? '') === (q.color ?? '') &&
        (p.flooringId ?? '') === (q.flooringId ?? '') &&
        (p.wallpaperId ?? '') === (q.wallpaperId ?? '') &&
        p.vertices.length === q.vertices.length &&
        p.vertices.every((v, j) => samePosition(v, q.vertices[j]))
      )
    }) &&
    (a.openings ?? []).every((p, i) => {
      const q = openings[i]
      return (
        p.id === q.id &&
        p.wallId === q.wallId &&
        p.along === q.along &&
        p.width === q.width &&
        p.bottom === q.bottom &&
        p.height === q.height
      )
    })
  )
}
export function layoutEqual(a: Layout, b: Layout) {
  return (
    a.version === b.version &&
    a.name === b.name &&
    extentEqual(a.room, b.room) &&
    a.room.grid === b.room.grid &&
    a.room.wallHeight === b.room.wallHeight &&
    geometryEqual(a, b) &&
    a.instances.length === b.instances.length &&
    a.instances.every((p, i) => {
      const q = b.instances[i]
      return (
        p.instanceId === q.instanceId &&
        p.furnitureId === q.furnitureId &&
        p.quarterTurns === q.quarterTurns &&
        (p.wallId ?? '') === (q.wallId ?? '') &&
        (p.wallAlong ?? 0) === (q.wallAlong ?? 0) &&
        (p.wallGridPhase ?? 0) === (q.wallGridPhase ?? 0) &&
        !!p.legacyWallFootprint === !!q.legacyWallFootprint &&
        samePosition(p.position, q.position)
      )
    })
  )
}
