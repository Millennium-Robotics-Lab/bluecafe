import { readLayout, search, type Area, type WallOpening } from '@bluecafe/core'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { get, apply, open, save, set, viewport, notify, api, type Cafe } from './state'

async function dispatch(input: Record<string, unknown>, deadline: number) {
  const { session: s, layout, items, packs, examples, documentId, busy, dialog } = get()
  const text = (k: string) => {
    const v = input[k]
    if (typeof v !== 'string') throw Error('Missing ' + k)
    return v
  }
  const num = (k: string, otherwise?: number) => {
    const v = input[k] ?? otherwise
    if (typeof v !== 'number' || !Number.isFinite(v)) throw Error('Missing ' + k)
    return v
  }
  const ids = () =>
    Array.isArray(input.instanceIds) && input.instanceIds.every((v) => typeof v === 'string')
      ? input.instanceIds
      : [text('instanceId')]
  const ok = { success: true, revision: s.revision }
  if (input.expectedRevision !== undefined && input.expectedRevision !== s.revision)
    return { success: false, code: 'REVISION_CONFLICT', revision: s.revision }
  switch (input.op) {
    case 'status':
      return {
        ...ok,
        dirty: s.isDirty,
        documentId,
        cafeId: get().bound ? undefined : get().cafeId,
        rendering: get().rendering,
        count: items.size,
        fingerprint: packs.fingerprint,
        camera: viewport.current?.state(),
        diagnostics: get().diagnostics,
      }
    case 'inspect':
    case 'export':
      return { ...ok, layout }
    case 'catalog':
      return {
        ...ok,
        items: search(
          packs.catalog,
          String(input.query ?? ''),
          String(input.category ?? ''),
          String(input.theme ?? ''),
        ).map(
          ({
            id,
            name,
            category,
            theme,
            width,
            height,
            depth,
            placement,
            available,
            animationStatus,
            ownerSourceId,
          }) => ({
            id,
            name,
            category,
            theme,
            width,
            height,
            depth,
            placement,
            available,
            animationStatus,
            ownerSourceId,
          }),
        ),
      }
  }
  if (busy || dialog || get().profiles || get().preview) return { success: false, code: 'BUSY' }
  switch (input.op) {
    case 'open': {
      if (s.isDirty) return { success: false, code: 'DIRTY_DOCUMENT' }
      const id = text('cafeId')
      if (!/^[a-f\d]{32}$/i.test(id)) return { success: false, code: 'INVALID_DOCUMENT_ID' }
      const record = await api<Cafe>('cafes/' + id)
      // Recheck after disk I/O, since the user can edit or switch documents while waiting.
      const current = get()
      if (Date.now() >= deadline) return { success: false, code: 'EXPIRED' }
      if (current.documentId !== documentId || s.revision !== ok.revision)
        return { success: false, code: 'REVISION_CONFLICT', revision: current.session.revision }
      if (current.busy || current.dialog || current.profiles || current.preview)
        return { success: false, code: 'BUSY' }
      if (s.isDirty) return { success: false, code: 'DIRTY_DOCUMENT' }
      return open(readLayout(record.layout, current.packs.catalog), id)
    }
    case 'import':
    case 'example': {
      if (s.isDirty) return { success: false, code: 'DIRTY_DOCUMENT' }
      const doc = input.op === 'import' ? input.layout : examples.find((e) => e.id === input.id)?.layout
      return open(readLayout(doc, packs.catalog))
    }
    case 'save': {
      const bound = get().bound
      const record = await save()
      // A file opened in place may contain an envelope ID from another library.
      return { ...ok, cafeId: bound ? undefined : record.cafeId }
    }
    case 'capture': {
      if (!viewport.current) throw Error('No active view')
      const png = await viewport.current.capture(
        num('width', 1600),
        num('height', 1000),
        num('captureTime', 0),
        input.fit !== false,
        input.linear === true,
      )
      return { ...ok, png: png.split(',')[1], diagnostics: get().diagnostics }
    }
    case 'pause':
      set({ paused: input.paused !== false })
      return ok
    case 'place':
      return apply(
        s.place(text('furnitureId'), num('x'), num('z'), num('quarterTurns', 0), num('elevation', -1)),
      )
    case 'move':
      return apply(s.move(ids(), num('dx'), num('dz')))
    case 'rotate':
      return apply(s.rotate(ids(), num('steps', 1)))
    case 'duplicate':
      return apply(s.duplicate(ids(), num('dx', 0), num('dz', 0)))
    case 'delete':
      return apply(s.delete(ids()))
    case 'stackAbove':
      return apply(s.stackAbove(text('instanceId'), text('supportId')))
    case 'setFloorElevation':
      return apply(s.setFloorElevation(text('instanceId'), num('elevation')))
    case 'placeOnWall':
      return apply(s.placeOnWall(text('furnitureId'), text('wallId'), num('along'), num('elevation')))
    case 'setWallAttachment':
      return apply(s.setWallAttachment(text('instanceId'), text('wallId'), num('along'), num('elevation')))
    case 'setExtent':
      return apply(s.setExtent(num('centerX'), num('centerZ'), num('extentWidth'), num('extentDepth')))
    case 'setWallHeight':
      return apply(s.setWallHeight(num('wallHeight')))
    case 'setAreas':
      return apply(s.setAreas(input.areas as Area[]))
    case 'setWallOpenings':
      return apply(s.setWallOpenings(input.openings as WallOpening[]))
    case 'translateArea':
      return apply(s.translateArea(text('areaId'), num('dx'), num('dz'), input.includeFurniture === true))
    case 'splitArea':
      return apply(
        s.splitArea(
          text('areaId'),
          { x: num('fromX'), y: 0, z: num('fromZ') },
          { x: num('toX'), y: 0, z: num('toZ') },
        ),
      )
    case 'mergeAreas':
      return apply(
        s.mergeAreas(
          text('areaId'),
          text('otherId'),
          input.styleAreaId === undefined ? undefined : text('styleAreaId'),
        ),
      )
    case 'setAreaVertex':
      return apply(s.setAreaVertex(text('areaId'), num('index'), num('x'), num('z')))
    case 'resizeAreaCorner':
      return apply(s.resizeAreaCorner(text('areaId'), num('index'), num('x'), num('z')))
    case 'undo':
      return apply(s.undo())
    case 'redo':
      return apply(s.redo())
    default:
      return { success: false, code: 'UNKNOWN_COMMAND' }
  }
}
interface Request {
  id: string
  command: Record<string, unknown>
  deadline: number
}

// Check the deadline and expected revision when a command reaches the front of
// the queue. A long capture can otherwise let a stale edit through.
function dispatcher(
  claim: (id: string) => Promise<boolean> | boolean,
  reply: (id: string, result: unknown) => Promise<void> | void,
) {
  let queue = Promise.resolve()
  return ({ id, command, deadline }: Request) => {
    queue = queue
      .then(async () => {
        if (!(await claim(id))) return
        let result
        try {
          result =
            Date.now() >= deadline ? { success: false, code: 'EXPIRED' } : await dispatch(command, deadline)
        } catch (error) {
          result = {
            success: false,
            code: (error as { code?: string }).code ?? 'INVALID_COMMAND',
            message: String(error),
          }
        }
        await reply(id, result)
      })
      .catch(() => notify('Lost the local agent connection. Check the cafe before retrying.'))
  }
}

async function connectNative() {
  const enqueue = dispatcher(
    (id) => invoke<boolean>('bridge_claim', { id }),
    (id, result) => invoke<void>('bridge_reply', { id, result }),
  )
  const unlisten = await listen<Request>('bluecafe-command', ({ payload }) => enqueue(payload))
  window.addEventListener(
    'pagehide',
    () => {
      unlisten()
      void invoke('bridge_ready', { ready: false })
    },
    { once: true },
  )
  await invoke('bridge_ready', { ready: true })
}

export function connect() {
  if (isTauri()) {
    void connectNative().catch(() => notify('Local agent commands are unavailable.'))
    return
  }
  const ws = new WebSocket('ws://' + location.host + '/api/bridge')
  const enqueue = dispatcher(
    () => ws.readyState === ws.OPEN,
    (id, result) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ id, result }))
    },
  )
  ws.onmessage = (event) => enqueue(JSON.parse(event.data))
  ws.onclose = () => window.setTimeout(connect, 2000)
}
