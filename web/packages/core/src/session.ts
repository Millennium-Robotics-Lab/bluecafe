import { areaStylesMatch, mergePolygons, splitPolygon } from './area-operations'
import { emptyLayout, finite, nonempty, requireValid as check, ValidationError } from './model'
import type {
  Area,
  AreaMovePlan,
  Catalog,
  CommandPreview,
  CommandResult,
  Instance,
  Item,
  Layout,
  Position,
  Room,
  WallOpening,
} from './model'
import { along, contains, extent, isRectangle, layoutEqual, wallPosition, wallTurns } from './geometry'
import {
  attachmentHalfHeight,
  constrain,
  find,
  footprint,
  isRoomStyle,
  search,
  snap,
  validateCatalog,
  validateFloorElevation,
  validateLayout,
  wallElevation,
} from './placement'

const uid = () => crypto.randomUUID().replaceAll('-', '')
type Edit = (candidate: Layout) => string[]
const instanceIds = (l: Layout) => l.instances.map((i) => i.instanceId)
const union = (a: string[], b: string[]) => Array.from(new Set([...a, ...b]))

function selection(candidate: Layout, ids: readonly string[]) {
  check(Array.isArray(ids) && ids.length, 'EMPTY_SELECTION', 'Select at least one instance.')
  check(
    ids.every(nonempty) && new Set(ids).size === ids.length,
    'INVALID_SELECTION',
    'Selection ids must be nonempty and unique.',
  )
  return ids.map((id) => {
    const instance = candidate.instances.find((i) => i.instanceId === id)
    if (!instance) throw new ValidationError('UNKNOWN_INSTANCE', id, id)
    return instance
  })
}
function floorItem(catalog: Catalog, instance: Instance) {
  const item = find(catalog, instance.furnitureId)
  check(item.placement === 'floor', 'NOT_FLOOR', 'Select floor furniture.', instance.instanceId)
  return item
}
function stackBounds(item: Item, id: string) {
  const b = item.bounds
  check(
    b &&
      b.min?.length >= 3 &&
      b.max?.length >= 3 &&
      finite(b.min[1]) &&
      finite(b.max[1]) &&
      b.min[1] <= b.max[1],
    'INVALID_STACK_BOUNDS',
    'Stacking requires finite vertical model bounds.',
    id,
  )
  return b
}
function areaById(layout: Layout, id: string) {
  const area = layout.areas?.find((a) => a.id === id)
  if (!area) throw new ValidationError('UNKNOWN_AREA', 'Unknown area: ' + id, id)
  return area
}
function coordinate(value: number, room: Room) {
  check(finite(value), 'INVALID_TRANSFORM', 'Geometry coordinate must be finite.')
  return snap(value, room.grid / 2)
}

/** The only mutable document state. Every edit runs on a detached candidate. */
export class Session {
  #catalog: Catalog
  #layout: Layout
  #saved: Layout | null
  #undo: Layout[] = []
  #redo: Layout[] = []
  #plans = new WeakSet<AreaMovePlan>()
  #revision = 0
  #savedRevision = 0
  #catalogRevision = 0
  get catalog() {
    return structuredClone(this.#catalog)
  }
  get layout() {
    return structuredClone(this.#layout)
  }
  get revision() {
    return this.#revision
  }
  get savedRevision() {
    return this.#savedRevision
  }
  get catalogRevision() {
    return this.#catalogRevision
  }
  get isDirty() {
    return !this.#saved || !layoutEqual(this.#layout, this.#saved)
  }
  get canUndo() {
    return this.#undo.length > 0
  }
  get canRedo() {
    return this.#redo.length > 0
  }

  constructor(catalog: Catalog, layout: Layout = emptyLayout()) {
    validateCatalog(catalog)
    validateLayout(catalog, layout, true)
    this.#catalog = structuredClone(catalog)
    this.#layout = structuredClone(layout)
    this.#saved = this.#layout
  }
  search(query = '', category = '', theme = '') {
    return structuredClone(search(this.#catalog, query, category, theme))
  }
  find(id: string) {
    return structuredClone(find(this.#catalog, id))
  }

  #ok(affectedIds: string[] = [], instanceIds: string[] = [], changed = true): CommandResult {
    return {
      success: true,
      code: changed ? 'OK' : 'NO_CHANGE',
      message: '',
      revision: this.revision,
      affectedIds: [...affectedIds],
      instanceIds: [...instanceIds],
    }
  }
  #run(
    expected: number | undefined,
    action: () => CommandResult,
    requested?: readonly string[],
  ): CommandResult {
    try {
      check(
        expected == null || expected === this.revision,
        'REVISION_CONFLICT',
        'The document changed. Inspect the current revision and retry.',
      )
      return action()
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e
      // Failed copies refer to the existing sources, never to temporary IDs.
      const ids =
        Array.isArray(requested) &&
        (!e.affectedIds.length || e.affectedIds.some((id) => !requested.includes(id)))
          ? requested
          : e.affectedIds
      return {
        success: false,
        code: e.code,
        message: e.message,
        revision: this.revision,
        affectedIds: [...ids],
        instanceIds: [],
      }
    }
  }
  #commit(candidate: Layout) {
    if (layoutEqual(this.#layout, candidate)) return false
    this.#undo.push(this.#layout)
    this.#redo.length = 0
    this.#layout = candidate
    this.#revision++
    return true
  }
  #edit(edit: Edit, expected?: number, requested?: readonly string[], preview = false): CommandPreview {
    const candidate = this.layout
    const result = this.#run(
      expected,
      () => {
        const ids = edit(candidate)
        validateLayout(this.#catalog, candidate, true)
        const next = new Set(instanceIds(candidate))
        const affected = requested
          ? [...requested]
          : instanceIds(this.#layout)
              .filter((id) => !next.has(id))
              .concat(ids)
        const changed = preview ? !layoutEqual(this.#layout, candidate) : this.#commit(candidate)
        return this.#ok(affected, ids, changed)
      },
      requested,
    )
    return { candidate, result }
  }

  #place(furnitureId: string, x: number, z: number, turns = 0, elevation = -1): Edit {
    return (c) => {
      const item = find(this.#catalog, furnitureId)
      check(item.available, 'ASSET_UNAVAILABLE', item.name + ' has no acquired model.')
      const position = constrain(this.#catalog, item, { x, y: elevation, z }, turns, c.room)
      check(
        finite(elevation) && elevation >= -1 && elevation <= c.room.wallHeight,
        'INVALID_ELEVATION',
        'Elevation must be within the wall height.',
      )
      if (item.placement === 'wall') {
        position.y = wallElevation(
          this.#catalog,
          item,
          elevation < 0 ? c.room.wallHeight / 2 : elevation,
          c.room,
        )
        turns = Math.abs(position.x - (c.room.centerX ?? 0) + c.room.width / 2) < 0.001 ? 0 : 1
      }
      if (isRoomStyle(item)) {
        turns = 0
        c.instances = c.instances.filter(
          (i) => find(this.#catalog, i.furnitureId).placement !== item.placement,
        )
      }
      const created: Instance = { instanceId: uid(), furnitureId, position, quarterTurns: turns }
      if (c.version === 2 && item.placement === 'wall') {
        created.wallId = turns === 0 ? 'left' : 'back'
        created.wallAlong = along(c.room, created.wallId, position)
      }
      c.instances.push(created)
      return [created.instanceId]
    }
  }
  place(id: string, x: number, z: number, turns = 0, elevation = -1, expectedRevision?: number) {
    return this.#edit(this.#place(id, x, z, turns, elevation), expectedRevision).result
  }
  previewPlace(id: string, x: number, z: number, turns = 0, elevation = -1, expectedRevision?: number) {
    return this.#edit(this.#place(id, x, z, turns, elevation), expectedRevision, undefined, true)
  }
  setFloorElevation(id: string, elevation: number, expectedRevision?: number) {
    return this.#edit(
      (c) => {
        const instance = selection(c, [id])[0]
        floorItem(this.#catalog, instance)
        validateFloorElevation(elevation, c.room)
        instance.position.y = elevation
        return [id]
      },
      expectedRevision,
      [id],
    ).result
  }
  stackAbove(id: string, supportId: string, expectedRevision?: number) {
    return this.#edit((c) => {
      check(id !== supportId, 'SELF_STACK', 'Select a different support.', id)
      const [selected, support] = selection(c, [id, supportId])
      const item = floorItem(this.#catalog, selected),
        baseItem = floorItem(this.#catalog, support)
      const a = footprint(this.#catalog, item, selected.quarterTurns)
      const b = footprint(this.#catalog, baseItem, support.quarterTurns)
      check(
        Math.abs(selected.position.x - support.position.x) < (a.width + b.width) / 2 - 0.0001 &&
          Math.abs(selected.position.z - support.position.z) < (a.depth + b.depth) / 2 - 0.0001,
        'NO_FOOTPRINT_OVERLAP',
        'Floor footprints must overlap.',
        id,
        supportId,
      )
      const top = stackBounds(baseItem, supportId).max[1],
        bottom = stackBounds(item, id).min[1]
      const elevation = support.position.y + top - bottom + 0.002
      validateFloorElevation(elevation, c.room, id, supportId)
      selected.position.y = elevation
      return [id]
    }, expectedRevision).result
  }

  #protect(before: Instance[], after: Instance[], room: Room) {
    for (let n = 0; n < before.length; n++) {
      const source = before[n],
        target = after[n],
        p = target.position
      const item = find(this.#catalog, source.furnitureId)
      if (isRoomStyle(item)) {
        check(
          source.position.x === p.x && source.position.z === p.z && target.quarterTurns === 0,
          'ROOM_STYLE_FIXED',
          'Room styles have no movable furniture transform.',
        )
      }
      if (item.placement !== 'wall') continue
      const wall = source.wallId || (source.quarterTurns === 0 ? 'left' : 'back')
      const expected = wallPosition(
        room,
        wall,
        source.wallId ? (target.wallAlong ?? 0) : along(room, wall, p),
        p.y,
      )
      check(
        target.wallId === source.wallId &&
          target.quarterTurns === source.quarterTurns &&
          Math.abs(expected.x - p.x) < 0.001 &&
          Math.abs(expected.z - p.z) < 0.001,
        'ATTACHMENT_CONFLICT',
        'The operation would detach a wall decoration.',
        source.instanceId,
      )
    }
  }
  #translate(ids: readonly string[], dx: number, dz: number, copy: boolean): Edit {
    return (c) => {
      const sources = selection(c, ids)
      if (copy)
        check(
          sources.every((i) => !isRoomStyle(find(this.#catalog, i.furnitureId))),
          'INVALID_ROOM_STYLE',
          'Room styles cannot be duplicated.',
        )
      check(finite(dx) && finite(dz), 'INVALID_TRANSFORM', 'Move offsets must be finite.')
      const step = sources.every((i) => find(this.#catalog, i.furnitureId).placement === 'floor')
        ? c.room.grid / 2
        : c.room.grid
      const sx = snap(dx, step),
        sz = snap(dz, step)
      const before = structuredClone(sources),
        targets = copy ? structuredClone(sources) : sources
      for (const target of targets) {
        target.position.x += sx
        target.position.z += sz
        if (target.wallId) target.wallAlong = along(c.room, target.wallId, target.position)
      }
      this.#protect(before, targets, c.room)
      if (copy) {
        for (const i of targets) {
          i.instanceId = uid()
          c.instances.push(i)
        }
      }
      return targets.map((i) => i.instanceId)
    }
  }
  move(ids: readonly string[], dx: number, dz: number, expectedRevision?: number) {
    return this.#edit(this.#translate(ids, dx, dz, false), expectedRevision, ids).result
  }
  previewMove(ids: readonly string[], dx: number, dz: number, expectedRevision?: number) {
    return this.#edit(this.#translate(ids, dx, dz, false), expectedRevision, ids, true)
  }
  duplicate(ids: readonly string[], dx = 0, dz = 0, expectedRevision?: number) {
    return this.#edit(this.#translate(ids, dx, dz, true), expectedRevision, ids).result
  }
  #rotate(ids: readonly string[], steps: number): Edit {
    return (c) => {
      const selected = selection(c, ids),
        before = structuredClone(selected)
      check(Number.isInteger(steps), 'INVALID_ROTATION', 'Rotation must be a whole number of quarter turns.')
      const turns = ((steps % 4) + 4) % 4
      if (!turns) return [...ids]
      let minX = Infinity,
        maxX = -Infinity,
        minZ = Infinity,
        maxZ = -Infinity
      for (const i of selected) {
        const item = find(this.#catalog, i.furnitureId)
        check(!isRoomStyle(item), 'ROOM_STYLE_FIXED', 'Room styles have no movable furniture transform.')
        const { width, depth } = footprint(this.#catalog, item, i.quarterTurns)
        minX = Math.min(minX, i.position.x - width / 2)
        maxX = Math.max(maxX, i.position.x + width / 2)
        minZ = Math.min(minZ, i.position.z - depth / 2)
        maxZ = Math.max(maxZ, i.position.z + depth / 2)
      }
      const cx = (minX + maxX) / 2,
        cz = (minZ + maxZ) / 2
      for (const i of selected) {
        if (selected.length > 1) {
          let x = i.position.x - cx,
            z = i.position.z - cz
          for (let n = 0; n < turns; n++) [x, z] = [z, -x]
          i.position = { x: cx + x, y: i.position.y, z: cz + z }
        }
        i.quarterTurns = (i.quarterTurns + turns) % 4
      }
      this.#protect(before, selected, c.room)
      return [...ids]
    }
  }
  rotate(ids: readonly string[], steps = 1, expectedRevision?: number) {
    return this.#edit(this.#rotate(ids, steps), expectedRevision, ids).result
  }
  previewRotate(ids: readonly string[], steps = 1, expectedRevision?: number) {
    return this.#edit(this.#rotate(ids, steps), expectedRevision, ids, true)
  }
  delete(ids: readonly string[], expectedRevision?: number) {
    return this.#edit(
      (c) => {
        selection(c, ids)
        const selected = new Set(ids)
        c.instances = c.instances.filter((i) => !selected.has(i.instanceId))
        return [...ids]
      },
      expectedRevision,
      ids,
    ).result
  }

  #upgrade(c: Layout) {
    if (c.version !== 1) return
    c.version = 2
    c.room.centerX ??= 0
    c.room.centerZ ??= 0
    c.areas ??= []
    c.openings ??= []
    for (const i of c.instances) {
      if (find(this.#catalog, i.furnitureId).placement !== 'wall' || i.wallId) continue
      i.legacyWallFootprint = true
      i.wallId = i.quarterTurns === 0 ? 'left' : 'back'
      i.wallAlong = along(c.room, i.wallId, i.position)
    }
  }
  setAreas(areas: Area[], expectedRevision?: number) {
    return this.#edit((c) => {
      this.#upgrade(c)
      check(Array.isArray(areas), 'INVALID_AREA', 'Areas must be an array.')
      c.areas = structuredClone(areas)
      return []
    }, expectedRevision).result
  }
  splitArea(id: string, from: Position, to: Position, expectedRevision?: number) {
    return this.#edit(
      (c) => {
        const active = areaById(c, id)
        const [original, vertices] = splitPolygon(active.vertices, from, to)
        active.vertices = original
        const names = new Set(c.areas!.map((a) => a.name))
        let suffix = 2
        while (names.has(active.name + ' ' + suffix)) suffix++
        const colors = ['#7273eb', '#e78d57', '#2fa087', '#c269ac']
        const color =
          colors.find((value) => !c.areas!.some((a) => a.color === value)) ??
          colors.find((value) => value !== active.color)
        const copy = { ...active, id: uid(), name: active.name + ' ' + suffix, color, vertices }
        c.areas!.splice(c.areas!.indexOf(active) + 1, 0, copy)
        return []
      },
      expectedRevision,
      [id],
    ).result
  }
  mergeAreas(id: string, otherId: string, styleAreaId?: string, expectedRevision?: number) {
    return this.#edit(
      (c) => {
        const active = areaById(c, id),
          other = areaById(c, otherId)
        check(id !== otherId, 'INVALID_AREA_MERGE', 'Choose two different areas.')
        active.vertices = mergePolygons(active.vertices, other.vertices)
        check(
          styleAreaId === id ||
            styleAreaId === otherId ||
            (styleAreaId === undefined && areaStylesMatch(active, other)),
          'AREA_STYLE_REQUIRED',
          'Choose which area’s flooring and wallpaper to keep.',
        )
        if (styleAreaId === otherId) {
          for (const key of ['flooringId', 'wallpaperId'] as const) {
            if (other[key] === undefined) delete active[key]
            else active[key] = other[key]
          }
        }
        c.areas!.splice(c.areas!.indexOf(other), 1)
        return []
      },
      expectedRevision,
      [id, otherId],
    ).result
  }
  #members(layout: Layout, area: Area, include: boolean) {
    return include
      ? layout.instances.filter(
          (i) =>
            contains(area.vertices, i.position) && find(this.#catalog, i.furnitureId).placement === 'floor',
        )
      : []
  }
  planAreaMove(areaId: string, includeFurniture = true): AreaMovePlan {
    const members = this.#members(this.#layout, areaById(this.#layout, areaId), includeFurniture)
    const memberIds = Object.freeze(members.map((i) => i.instanceId))
    const plan = Object.freeze({ revision: this.revision, areaId, includeFurniture, memberIds })
    this.#plans.add(plan)
    return plan
  }
  #moveArea(idOrPlan: string | AreaMovePlan, dx: number, dz: number, include: boolean): Edit {
    return (c) => {
      const id = typeof idOrPlan === 'string' ? idOrPlan : idOrPlan.areaId
      const plan = typeof idOrPlan === 'string' ? undefined : idOrPlan
      check(
        !plan || this.#plans.has(plan),
        'INVALID_AREA_PLAN',
        'Start the gesture in the current session.',
        id,
      )
      const area = areaById(c, id)
      const members = this.#members(c, area, plan?.includeFurniture ?? include)
      const ids = members.map((i) => i.instanceId)
      check(
        !plan ||
          (ids.length === plan.memberIds.length && ids.every((member, n) => member === plan.memberIds[n])),
        'AREA_MEMBERSHIP_CHANGED',
        'Area membership changed during the gesture.',
        id,
      )
      const x = coordinate(dx, c.room),
        z = coordinate(dz, c.room)
      for (const v of area.vertices) {
        v.x += x
        v.z += z
      }
      for (const i of members) {
        i.position.x += x
        i.position.z += z
      }
      return ids
    }
  }
  translateArea(
    idOrPlan: string | AreaMovePlan,
    dx: number,
    dz: number,
    includeFurniture: boolean | number = false,
    expectedRevision?: number,
  ) {
    const expected = typeof includeFurniture === 'number' ? includeFurniture : expectedRevision
    return this.#edit(
      this.#moveArea(idOrPlan, dx, dz, includeFurniture === true),
      typeof idOrPlan === 'string' ? expected : idOrPlan.revision,
    ).result
  }
  previewTranslateArea(plan: AreaMovePlan, dx: number, dz: number) {
    return this.#edit(this.#moveArea(plan, dx, dz, false), plan.revision, undefined, true)
  }
  #vertex(id: string, index: number, x: number, z: number, corner: boolean): Edit {
    return (c) => {
      this.#upgrade(c)
      const { vertices } = areaById(c, id)
      const valid = Number.isInteger(index) && index >= 0 && index < vertices.length
      if (corner)
        check(
          valid && isRectangle(vertices),
          'NOT_RECTANGLE',
          'Corner resize requires an axis-aligned rectangle.',
        )
      else check(valid, 'INVALID_VERTEX', 'Unknown vertex.')
      const sx = coordinate(x, c.room),
        sz = coordinate(z, c.room)
      if (!corner) vertices[index] = { x: sx, y: 0, z: sz }
      else {
        const old = vertices[index],
          anchor = vertices[(index + 2) % 4]
        check(
          (sx - anchor.x) * (old.x - anchor.x) > 0 && (sz - anchor.z) * (old.z - anchor.z) > 0,
          'INVALID_RECTANGLE',
          'Corner cannot cross its opposite anchor.',
        )
        for (let i = 0; i < vertices.length; i++) {
          const p = vertices[i]
          vertices[i] = {
            x: Math.abs(p.x - old.x) < 0.0001 ? sx : p.x,
            y: 0,
            z: Math.abs(p.z - old.z) < 0.0001 ? sz : p.z,
          }
        }
      }
      return []
    }
  }
  setAreaVertex(id: string, index: number, x: number, z: number, expectedRevision?: number) {
    return this.#edit(this.#vertex(id, index, x, z, false), expectedRevision).result
  }
  previewSetAreaVertex(id: string, index: number, x: number, z: number, expectedRevision?: number) {
    return this.#edit(this.#vertex(id, index, x, z, false), expectedRevision, undefined, true)
  }
  resizeAreaCorner(id: string, index: number, x: number, z: number, expectedRevision?: number) {
    return this.#edit(this.#vertex(id, index, x, z, true), expectedRevision).result
  }
  previewResizeAreaCorner(id: string, index: number, x: number, z: number, expectedRevision?: number) {
    return this.#edit(this.#vertex(id, index, x, z, true), expectedRevision, undefined, true)
  }
  #extent(centerX: number, centerZ: number, width: number, depth: number): Edit {
    return (c) => {
      this.#upgrade(c)
      check(
        [centerX, centerZ, width, depth].every(finite),
        'INVALID_TRANSFORM',
        'Geometry coordinate must be finite.',
      )
      const old = extent(c.room)
      const x0 = coordinate(centerX - width / 2, c.room),
        x1 = coordinate(centerX + width / 2, c.room)
      const z0 = coordinate(centerZ - depth / 2, c.room),
        z1 = coordinate(centerZ + depth / 2, c.room)
      if (x0 === old[0].x && z0 === old[0].z && x1 === old[2].x && z1 === old[2].z) return []
      c.room.centerX = (x0 + x1) / 2
      c.room.centerZ = (z0 + z1) / 2
      c.room.width = x1 - x0
      c.room.depth = z1 - z0
      const detached: string[] = []
      for (const i of c.instances) {
        if (!i.wallId) continue
        const grid = c.room.grid
        i.wallAlong = along(c.room, i.wallId, i.position)
        // Derive phase from the fixed pivot every time. Never accumulate drag deltas.
        i.wallGridPhase = Math.abs(i.wallAlong - snap(i.wallAlong, grid)) > grid / 4 ? grid / 2 : 0
        const p = wallPosition(c.room, i.wallId, i.wallAlong, i.position.y)
        if (Math.abs(p.x - i.position.x) >= 0.001 || Math.abs(p.z - i.position.z) >= 0.001)
          detached.push(i.instanceId)
      }
      for (const area of c.areas ?? []) {
        if (
          isRectangle(area.vertices) &&
          area.vertices.every((p) =>
            old.some((q) => Math.abs(q.x - p.x) < 0.0001 && Math.abs(q.z - p.z) < 0.0001),
          )
        )
          area.vertices = extent(c.room)
      }
      check(!detached.length, 'ATTACHMENT_CONFLICT', 'The extent moves an attached wall.', ...detached)
      return []
    }
  }
  setExtent(centerX: number, centerZ: number, width: number, depth: number, expectedRevision?: number) {
    return this.#edit(this.#extent(centerX, centerZ, width, depth), expectedRevision).result
  }
  previewExtent(centerX: number, centerZ: number, width: number, depth: number, expectedRevision?: number) {
    return this.#edit(this.#extent(centerX, centerZ, width, depth), expectedRevision, undefined, true)
  }

  setWallHeight(height: number, expectedRevision?: number) {
    return this.#edit((c) => {
      check(
        finite(height) && height >= 0.6 && height <= 1000,
        'INVALID_WALL_HEIGHT',
        'Wall height must be between 0.6 and 1000 metres.',
      )
      if (Math.abs(height - c.room.wallHeight) < 0.0001) return []
      this.#upgrade(c)
      const openings = (c.openings ?? []).filter((o) => o.bottom + o.height > height).map((o) => o.id)
      const decorations = c.instances
        .filter(
          (i) =>
            i.wallId &&
            i.position.y + attachmentHalfHeight(this.#catalog, find(this.#catalog, i.furnitureId), i) >
              height,
        )
        .map((i) => i.instanceId)
      if (openings.length || decorations.length) {
        const code = !openings.length
          ? 'DECORATION_ABOVE_WALL'
          : !decorations.length
            ? 'OPENING_ABOVE_WALL'
            : 'WALL_HEIGHT_CONFLICT'
        throw new ValidationError(
          code,
          'The proposed wall top cuts through an opening or decoration.',
          ...openings,
          ...decorations,
        )
      }
      c.room.wallHeight = height
      return []
    }, expectedRevision).result
  }
  setWallOpenings(openings: WallOpening[], expectedRevision?: number) {
    return this.#edit((c) => {
      this.#upgrade(c)
      check(Array.isArray(openings), 'INVALID_OPENING', 'Openings must be an array.')
      c.openings = structuredClone(openings)
      return []
    }, expectedRevision).result
  }
  #attach(id: string, wallId: string, at: number, elevation: number, place: boolean): Edit {
    return (c) => {
      this.#upgrade(c)
      const i: Instance = place
        ? { instanceId: uid(), furnitureId: id, position: { x: 0, y: 0, z: 0 }, quarterTurns: 0 }
        : selection(c, [id])[0]
      const item = find(this.#catalog, i.furnitureId)
      if (place) check(item.available, 'ASSET_UNAVAILABLE', 'Original wall decoration is unavailable.')
      check(item.placement === 'wall', 'INVALID_ATTACHMENT', 'Only wall decorations can attach to walls.')
      check(finite(at) && finite(elevation), 'INVALID_ATTACHMENT', 'Wall coordinates must be finite.')
      i.legacyWallFootprint = false
      i.wallGridPhase = 0
      i.wallId = wallId
      i.wallAlong = snap(at, c.room.grid)
      i.quarterTurns = wallTurns(wallId)
      i.position = wallPosition(c.room, wallId, i.wallAlong, snap(elevation, c.room.grid))
      if (place) c.instances.push(i)
      return [i.instanceId]
    }
  }
  setWallAttachment(id: string, wallId: string, at: number, elevation: number, expectedRevision?: number) {
    return this.#edit(this.#attach(id, wallId, at, elevation, false), expectedRevision, [id]).result
  }
  previewSetWallAttachment(
    id: string,
    wallId: string,
    at: number,
    elevation: number,
    expectedRevision?: number,
  ) {
    return this.#edit(this.#attach(id, wallId, at, elevation, false), expectedRevision, [id], true)
  }
  placeOnWall(id: string, wallId: string, at: number, elevation: number, expectedRevision?: number) {
    return this.#edit(this.#attach(id, wallId, at, elevation, true), expectedRevision).result
  }
  previewPlaceOnWall(id: string, wallId: string, at: number, elevation: number, expectedRevision?: number) {
    return this.#edit(this.#attach(id, wallId, at, elevation, true), expectedRevision, undefined, true)
  }

  replace(replacement: Layout, expectedRevision?: number) {
    return this.#run(expectedRevision, () => {
      const candidate = structuredClone(replacement)
      validateLayout(this.#catalog, candidate, true)
      const ids = instanceIds(candidate)
      return this.#ok(union(instanceIds(this.#layout), ids), ids, this.#commit(candidate))
    })
  }
  openDocument(replacement: Layout, saved = false, expectedRevision?: number) {
    return this.#run(expectedRevision, () => {
      const candidate = structuredClone(replacement)
      validateLayout(this.#catalog, candidate, true)
      const ids = instanceIds(candidate)
      const affected = union(instanceIds(this.#layout), ids)
      this.#layout = candidate
      this.#revision++
      this.#undo.length = this.#redo.length = 0
      this.#saved = saved ? candidate : null
      this.#savedRevision = saved ? this.#revision : -1
      return this.#ok(affected, ids)
    })
  }
  #history(backwards: boolean, expectedRevision?: number) {
    return this.#run(expectedRevision, () => {
      const [source, dest] = backwards ? [this.#undo, this.#redo] : [this.#redo, this.#undo]
      const candidate = source.pop()
      check(candidate, backwards ? 'NOTHING_TO_UNDO' : 'NOTHING_TO_REDO', 'No command is available.')
      const ids = instanceIds(candidate)
      const affected = union(instanceIds(this.#layout), ids)
      dest.push(this.#layout)
      this.#layout = candidate
      this.#revision++
      return this.#ok(affected, ids)
    })
  }
  undo(expectedRevision?: number) {
    return this.#history(true, expectedRevision)
  }
  redo(expectedRevision?: number) {
    return this.#history(false, expectedRevision)
  }
  markSaved(expectedRevision?: number) {
    return this.#run(expectedRevision, () => {
      this.#saved = this.#layout
      this.#savedRevision = this.#revision
      return this.#ok()
    })
  }
  #checkCatalog(replacement: Catalog) {
    validateCatalog(replacement)
    for (const l of [this.#layout, this.#saved, ...this.#undo, ...this.#redo]) {
      if (l) validateLayout(replacement, l, true)
    }
  }
  previewCatalog(replacement: Catalog) {
    return this.#run(undefined, () => {
      this.#checkCatalog(replacement)
      return this.#ok()
    })
  }
  refreshCatalog(replacement: Catalog) {
    return this.#run(undefined, () => {
      this.#checkCatalog(replacement)
      this.#catalog = structuredClone(replacement)
      this.#catalogRevision++
      return this.#ok()
    })
  }
}
