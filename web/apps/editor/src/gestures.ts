import {
  along,
  extent,
  footprint,
  snap,
  wallPosition,
  wallTurns,
  isRoomStyle,
  type Instance,
  type Item,
  type Position,
  type Room,
} from '@bluecafe/core'
import { apply, get, placeItem, preview, select, set } from './state'
import type { Engine } from './engine'

// Let the pointer cross into either viewport without a browser drag image.
let catalogPointer: number | undefined
export function takeCatalogDrop(pointerId: number) {
  if (catalogPointer !== pointerId) return false
  catalogPointer = undefined
  return true
}

export function startCatalogDrag(start: PointerEvent, item: Item) {
  if (!start.isPrimary || start.button !== 0 || get().busy || !item.available || isRoomStyle(item)) return
  const { pointerId, clientX, clientY } = start
  const source = start.target as Element
  if (source.hasPointerCapture(pointerId)) source.releasePointerCapture(pointerId)
  const controller = new AbortController()
  const { signal } = controller
  let moved = false
  const stop = () => {
    controller.abort()
    if (takeCatalogDrop(pointerId)) set({ placing: undefined, preview: undefined })
  }
  const end = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return
    stop()
    // A drag back to the same tile can generate a click after pointerup.
    if (moved && e.type === 'pointerup') {
      const block = (event: MouseEvent) => {
        if (source.closest('button')?.contains(event.target as Node)) event.stopPropagation()
      }
      window.addEventListener('click', block, { capture: true, once: true })
      setTimeout(() => window.removeEventListener('click', block, true), 0)
    }
  }
  window.addEventListener(
    'pointermove',
    (e) => {
      if (moved || e.pointerId !== pointerId || Math.hypot(e.clientX - clientX, e.clientY - clientY) < 4)
        return
      moved = true
      catalogPointer = pointerId
      placeItem(item)
    },
    { capture: true, signal },
  )
  window.addEventListener('pointerup', end, { signal })
  window.addEventListener('pointercancel', end, { signal })
  window.addEventListener('blur', stop, { signal })
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') stop()
    },
    { signal },
  )
}

export type WallPoint = { wallId: string; along: number; elevation: number }
export function nearestWall(p: Position, r: Room): WallPoint {
  const [lo, , hi] = extent(r)
  const distances = {
    left: Math.abs(p.x - lo.x),
    back: Math.abs(p.z - hi.z),
    right: Math.abs(p.x - hi.x),
    front: Math.abs(p.z - lo.z),
  }
  const wallId = Object.entries(distances).sort((a, b) => a[1] - b[1])[0][0]
  return { wallId, along: along(r, wallId, p), elevation: r.wallHeight / 2 }
}
export function placeAt(p: Position, wall: WallPoint, commit: boolean, repeat = false, elevation = 0) {
  const { placing, session, turns, items, layout } = get()
  if (!placing) return
  const isWall = items.get(placing)?.placement === 'wall'
  const args = [placing, wall.wallId, wall.along, wall.elevation] as const
  const floor = [placing, p.x, p.z, turns, elevation] as const
  if (commit) {
    const result = isWall ? session.placeOnWall(...args) : session.place(...floor)
    if (apply(result).success && !repeat) select(result.instanceIds)
  } else {
    const command = isWall ? session.previewPlaceOnWall(...args) : session.previewPlace(...floor)
    const id = 'preview-' + placing
    const r = layout.room
    const created = command.candidate.instances[layout.instances.length]
    if (created) created.instanceId = id
    else {
      const position = isWall
        ? wallPosition(r, wall.wallId, snap(wall.along, r.grid), snap(wall.elevation, r.grid))
        : { x: snap(p.x, r.grid / 2), z: snap(p.z, r.grid / 2), y: elevation }
      command.candidate.instances.push({
        furnitureId: placing,
        instanceId: id,
        position,
        quarterTurns: isWall ? wallTurns(wall.wallId) : turns,
      })
    }
    preview(command, [id])
  }
}
export function selectBox(a: Position, b: Position, add: boolean) {
  const { layout, items, selection } = get()
  const ids = layout.instances
    .filter(
      (i) =>
        !isRoomStyle(items.get(i.furnitureId)!) &&
        (i.position.x - a.x) * (i.position.x - b.x) <= 0 &&
        (i.position.z - a.z) * (i.position.z - b.z) <= 0,
    )
    .map((i) => i.instanceId)
  select([...new Set([...(add ? selection : []), ...ids])])
}
type Gesture = {
  x: number
  y: number
  px: number
  py: number
  start: Position
  revision: number
  mode: string
  ids: string[]
  hits: string[]
  dragging: boolean
  shift: boolean
}
export function interactions(engine: Engine, draw: (box?: [Position, Position]) => void) {
  const { canvas, rig } = engine
  let drag: Gesture | undefined
  const loc = (e: MouseEvent) => {
    const rect = canvas.getBoundingClientRect()
    return [
      Math.max(0, Math.min(rect.width, e.clientX - rect.left)),
      Math.max(0, Math.min(rect.height, e.clientY - rect.top)),
    ] as const
  }
  // Only the latest furniture preview can reach the screen. Commits always
  // use the release event directly, even if the next frame hasn't run yet.
  let pending: (() => void) | undefined
  let frame: number | undefined
  const clearPreviewFrame = () => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    pending = undefined
  }
  const queuePreview = (update: () => void) => {
    pending = update
    if (frame !== undefined) return
    frame = requestAnimationFrame(() => {
      const run = pending
      pending = undefined
      frame = undefined
      run?.()
    })
  }
  const cancel = () => {
    clearPreviewFrame()
    drag = undefined
    draw()
    set({ preview: undefined })
    rig.keys.clear()
  }
  const down = (e: PointerEvent) => {
    if (drag || get().busy) return
    clearPreviewFrame()
    const [x, y] = loc(e)
    const { tool, selection, placing, walk, session } = get()
    const hits = engine.pick(x, y)
    const chosen = hits.find((id) => selection.includes(id)) ?? hits[0]
    const ids = chosen && !selection.includes(chosen) ? [chosen] : selection
    const mode = walk
      ? 'Look'
      : e.button === 2 || tool === 'Pan'
        ? 'Pan'
        : e.button === 1
          ? 'Orbit'
          : placing
            ? 'Place'
            : tool === 'Box select'
              ? 'Box'
              : tool === 'Rotate'
                ? 'Rotate'
                : chosen || tool === 'Move'
                  ? 'Move'
                  : 'Select'
    drag = {
      mode,
      ids,
      hits,
      x,
      y,
      px: x,
      py: y,
      start: rig.floor(x, y),
      revision: session.revision,
      dragging: false,
      shift: e.shiftKey,
    }
    canvas.setPointerCapture(e.pointerId)
  }
  const placing = (x: number, y: number, commit: boolean, shift: boolean, stack: boolean) => {
    const { layout, items, placing } = get()
    if (!placing) return
    let height = 0
    if (stack && items.get(placing)?.placement === 'floor') {
      const hits = engine.pick(x, y)
      const support = hits
        .map((id) => layout.instances.find((i) => i.instanceId === id))
        .find((i) => i && items.get(i.furnitureId)?.placement === 'floor')
      if (support)
        height =
          support.position.y +
          (items.get(support.furnitureId)?.bounds?.max[1] ?? 0) -
          (items.get(placing)?.bounds?.min[1] ?? 0) +
          0.002
    }
    const p = rig.floor(x, y, height)
    placeAt(p, rig.top ? nearestWall(p, layout.room) : rig.wall(x, y, layout.room), commit, shift, height)
  }
  function step(e: PointerEvent, commit: boolean) {
    const [x, y] = loc(e)
    const d = drag
    const { layout, session, items, selection } = get()
    if (!d) {
      if (!commit) placing(x, y, false, e.shiftKey, e.altKey)
      return
    }
    if (d.revision !== session.revision) {
      cancel()
      return
    }
    const dx = x - d.px,
      dy = y - d.py
    d.px = x
    d.py = y
    d.dragging ||= Math.hypot(x - d.x, y - d.y) > 4
    if (d.mode === 'Look' || d.mode === 'Pan' || d.mode === 'Orbit') {
      if (d.dragging) {
        engine.following = false
        rig.drag(dx, dy, d.mode !== 'Pan', layout.room)
        engine.invalidate()
      }
      return
    }
    if (d.mode === 'Place') {
      placing(x, y, commit, e.shiftKey, e.altKey)
      return
    }
    const p = rig.floor(x, y)
    if (d.mode === 'Box') {
      if (commit) selectBox(d.start, p, d.shift)
      else draw([d.start, p])
      return
    }
    if (!d.dragging && d.mode !== 'Rotate') {
      if (commit) {
        const n = d.hits.findIndex((id) => selection.includes(id))
        const id = d.hits[(n + 1) % d.hits.length]
        select(
          d.shift && id
            ? selection.includes(id)
              ? selection.filter((i) => i !== id)
              : [...selection, id]
            : id
              ? [id]
              : [],
        )
      }
      return
    }
    if (!d.ids.length) return
    if (d.mode === 'Rotate') {
      const steps = d.dragging ? Math.round((x - d.x) / 48) : 1
      if (commit) {
        apply(session.rotate(d.ids, steps, d.revision), d.ids)
        set({ tool: 'Select' })
      } else preview(session.previewRotate(d.ids, steps, d.revision), d.ids)
    } else if (d.mode === 'Move') {
      const i = layout.instances.find((i) => i.instanceId === d.ids[0])
      if (i && d.ids.length === 1 && items.get(i.furnitureId)?.placement === 'wall') {
        const w = rig.top ? nearestWall(p, layout.room) : rig.wall(x, y, layout.room)
        const args = [i.instanceId, w.wallId, w.along, w.elevation, d.revision] as const
        if (commit) apply(session.setWallAttachment(...args), d.ids)
        else preview(session.previewSetWallAttachment(...args), d.ids)
      } else {
        const args = [d.ids, p.x - d.start.x, p.z - d.start.z, d.revision] as const
        if (commit) apply(session.move(...args), d.ids)
        else preview(session.previewMove(...args), d.ids)
      }
    }
  }
  let hover: PointerEvent | undefined
  const move = (e: PointerEvent) => {
    hover = e
    if (drag && ['Move', 'Rotate', 'Place'].includes(drag.mode)) {
      const [x, y] = loc(e)
      drag.dragging ||= Math.hypot(x - drag.x, y - drag.y) > 4
      queuePreview(() => step(e, false))
    } else if (drag) step(e, false)
    else if (get().placing) queuePreview(() => step(e, false))
  }
  const up = (e: PointerEvent) => {
    if (takeCatalogDrop(e.pointerId)) {
      clearPreviewFrame()
      placing(...loc(e), true, e.shiftKey, e.altKey)
      return
    }
    if (!drag) return
    clearPreviewFrame()
    step(e, true)
    drag = undefined
    draw()
  }
  const lost = () => {
    if (drag) cancel()
  }
  const wheel = (e: WheelEvent) => {
    e.preventDefault()
    engine.zoom(Math.exp(-e.deltaY * 0.0014), ...loc(e))
  }
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape' || e.type === 'blur') cancel()
    else if (hover && get().placing && get().preview && (e.key === 'Alt' || e.key.toLowerCase() === 'r')) {
      const at = loc(hover)
      queueMicrotask(() => placing(...at, false, e.shiftKey, e.altKey))
    } else if (e.type === 'keydown' && get().walk) rig.keys.add(e.key.toLowerCase())
    else rig.keys.delete(e.key.toLowerCase())
  }
  const leave = () => {
    hover = undefined
    if (!drag) clearPreviewFrame()
    if (!drag && get().placing) set({ preview: undefined })
  }
  const events = {
    pointerdown: down,
    pointermove: move,
    pointerup: up,
    pointerleave: leave,
    lostpointercapture: lost,
    pointercancel: cancel,
    wheel,
  }
  const off = Object.entries(events).map(([type, fn]) => {
    canvas.addEventListener(type, fn as EventListener, { passive: false })
    return () => canvas.removeEventListener(type, fn as EventListener)
  })
  window.addEventListener('keydown', key)
  window.addEventListener('keyup', key)
  window.addEventListener('blur', cancel)
  return () => {
    clearPreviewFrame()
    off.forEach((f) => f())
    window.removeEventListener('keydown', key)
    window.removeEventListener('keyup', key)
    window.removeEventListener('blur', cancel)
  }
}
export function furnitureBox(i: Instance) {
  const { items, packs } = get(),
    item = items.get(i.furnitureId)!
  return footprint(packs.catalog, item, i.quarterTurns)
}
