import { contains, signedArea2 } from './geometry'
import { finite, requireValid as check, type Area, type Position } from './model'

// Only coalesce round-off at an intersection. The general polygon validator
// separately rejects tiny edges, overlaps and invalid enclosure geometry.
const tolerance = 1e-7
const distance = (a: Position, b: Position) => Math.hypot(a.x - b.x, a.z - b.z)
function side(a: Position, b: Position, p: Position) {
  return ((b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x)) / distance(a, b)
}
function simplify(ring: Position[]) {
  return ring.filter((p, i) => {
    const a = ring[(i + ring.length - 1) % ring.length],
      b = ring[(i + 1) % ring.length]
    return Math.abs(side(a, b, p)) > tolerance || (p.x - a.x) * (b.x - p.x) + (p.z - a.z) * (b.z - p.z) <= 0
  })
}

export function areaStylesMatch(a: Area, b: Area) {
  return (a.flooringId ?? '') === (b.flooringId ?? '') && (a.wallpaperId ?? '') === (b.wallpaperId ?? '')
}

/** Cut along the infinite line through two floor coordinates. Only one interior
 * chord is legal. A second chord would create three or more named regions. */
export function splitPolygon(vertices: Position[], from: Position, to: Position): [Position[], Position[]] {
  check(
    [from, to].every((p) => p && finite(p.x) && finite(p.z) && p.y === 0) && distance(from, to) > tolerance,
    'INVALID_SPLIT_LINE',
    'Choose two distinct points on the floor.',
  )
  const ring: Position[] = [],
    hits: number[] = []
  for (const [i, a] of vertices.entries()) {
    const b = vertices[(i + 1) % vertices.length]
    const d = side(from, to, a),
      e = side(from, to, b)
    ring.push(a)
    if (Math.abs(d) <= tolerance) hits.push(ring.length - 1)
    else if (Math.abs(e) > tolerance && d * e < 0) {
      const t = d / (d - e)
      hits.push(ring.length)
      ring.push({ x: a.x + (b.x - a.x) * t, y: 0, z: a.z + (b.z - a.z) * t })
    }
  }
  const order = (p: Position) => (p.x - from.x) * (to.x - from.x) + (p.z - from.z) * (to.z - from.z)
  hits.sort((i, j) => order(ring[i]) - order(ring[j]))
  const chords: number[][] = []
  for (let k = 1; k < hits.length; k++) {
    const i = hits[k - 1],
      j = hits[k]
    const a = ring[i],
      b = ring[j]
    if (contains(vertices, { x: (a.x + b.x) / 2, y: 0, z: (a.z + b.z) / 2 }, false))
      chords.push([Math.min(i, j), Math.max(i, j)])
  }
  check(
    chords.length === 1,
    'INVALID_AREA_SPLIT',
    chords.length
      ? 'The line crosses several sections. Split one section at a time.'
      : 'Choose a line through the interior of the area.',
  )
  const [i, j] = chords[0]
  const middle = ring.slice(i, j + 1),
    around = [...ring.slice(0, i + 1), ...ring.slice(j)]
  // Keep the first original vertex and its outgoing edge with the active ID.
  const [first, second] = i === 0 ? [middle, around] : [around, middle]
  // Shared endpoints must never alias when a later edit moves just one area.
  return [simplify(first), structuredClone(simplify(second))]
}

/** Union of two validated, non-overlapping floor areas. Split each edge at
 * the other polygon's vertices before cancelling the shared directed edges. */
export function mergePolygons(left: Position[], right: Position[]) {
  const points = [...left]
  const other = right.map((p) => {
    const existing = points.find((q) => distance(p, q) <= tolerance)
    if (existing) return existing
    points.push(p)
    return p
  })
  if (Math.sign(signedArea2(left)) !== Math.sign(signedArea2(right))) other.reverse()
  const edges = (ring: Position[]) => {
    const next = new Map<Position, Position>()
    for (const [i, a] of ring.entries()) {
      const b = ring[(i + 1) % ring.length]
      const length = distance(a, b)
      const interior = points.filter(
        (p) =>
          p !== a &&
          p !== b &&
          Math.abs(side(a, b, p)) <= tolerance &&
          distance(a, p) < length &&
          distance(b, p) < length,
      )
      interior.sort((p, q) => distance(a, p) - distance(a, q))
      let start = a
      for (const end of [...interior, b]) {
        next.set(start, end)
        start = end
      }
    }
    return next
  }
  const outer = edges(left),
    added = edges(other)
  let shared = 0
  for (const [a, b] of added) {
    if (outer.get(b) === a) {
      outer.delete(b)
      added.delete(a)
      shared++
    }
  }
  check(shared, 'NO_SHARED_BOUNDARY', 'Select an area that shares an edge with this one.')
  const message = 'The merged boundary must be a single polygon without holes.'
  for (const [a, b] of added) {
    check(!outer.has(a), 'INVALID_AREA_MERGE', message)
    outer.set(a, b)
  }
  const start = outer.keys().next().value
  check(start, 'INVALID_AREA_MERGE', message)
  const result: Position[] = []
  let p = start
  do {
    result.push(p)
    const next = outer.get(p)
    check(next, 'INVALID_AREA_MERGE', message)
    outer.delete(p)
    p = next
  } while (p !== start)
  check(!outer.size, 'INVALID_AREA_MERGE', message)
  return simplify(result)
}
