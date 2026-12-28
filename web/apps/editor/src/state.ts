import { api, desktop } from './transport'
export { api, fileUrl } from './transport'
import { create } from 'zustand'
import { temporal } from 'zundo'
import {
  Session,
  parseLayout,
  readLayout,
  emptyLayout,
  isRoomStyle,
  type Area,
  type Catalog,
  type CommandPreview,
  type CommandResult,
  type Item,
  type Layout,
  type WallOpening,
} from '@bluecafe/core'

export interface Source {
  sourceId: string
  root: string
  available: boolean
  error?: string
  region: string
  gameVersion: string
  itemCount: number
  availableCount: number
  animationCount: number
  fingerprint: string
}
export interface Packs {
  catalog: Catalog
  fingerprint: string
  sources: Source[]
  stageId?: string
}
export interface Cafe {
  cafeId: string
  layout: Layout
  name: string
  updatedUtc: string
}
export interface Example {
  id: string
  layout: Layout
  name: string
}
interface Recovery {
  externalPath?: string
  documentId: string
  revision: number
  layout: Layout
  cafeId?: string
}
export type Panel = 'Furnish' | 'Rooms' | 'Presets' | 'Assets' | 'Settings'
export type View = '3D' | '2D' | 'Split'
export type Tool = 'Select' | 'Move' | 'Rotate' | 'Box select' | 'Pan' | 'Draw area'
export type Preview = { candidate: Layout; result: CommandResult; ids: string[] }
export type CameraControl = {
  fit: (wall?: string) => void
  zoom: (factor: number) => void
  overhead: () => void
  capture: (
    width: number,
    height: number,
    seconds?: number,
    fit?: boolean,
    linear?: boolean,
  ) => Promise<string>
  state: () => unknown
}
export const viewport: { current?: CameraControl } = {}
export const uid = () => crypto.randomUUID().replaceAll('-', '')
export interface Destination {
  token: string
  path: string
}
export interface Profile {
  profileId: string
  label: string
  root: string
  cafeStoragePath?: string
  cafes: Cafe[]
  packRoots: string[]
  defaultCafeId: string
  skipped: number
  issues: string[]
  recovery?: Recovery
  previousRecovery?: Recovery
  blocked?: boolean
  completed: boolean
}
export const useFilters = create(
  temporal(
    () => ({ query: '', category: '', theme: '', availability: 'All', sort: 'Catalog', inCafe: false }),
    { limit: 16 },
  ),
)
interface Editor {
  session: Session
  layout: Layout
  packs: Packs
  items: Map<string, Item>
  examples: Example[]
  cafes: Cafe[]
  startup: string
  libraryIssues: string[]
  bound?: Destination
  profiles?: Profile[]
  startupError?: string
  documentId: string
  cafeId?: string
  recovery?: Recovery | null
  dialog?: 'guide' | 'palette' | 'recovery' | 'replace'
  pending?: () => void
  panel: Panel | null
  view: View
  tool: Tool
  selection: string[]
  area?: string
  opening?: string
  include: boolean
  placing?: string
  turns: number
  preview?: Preview
  blockers: string[]
  toast?: string
  busy?: string
  autoCheck: boolean
  pixelRatio: number
  mode: 'Original' | 'Studio'
  paused: boolean
  grid: boolean
  guides: boolean
  tips: boolean
  snapshot: boolean
  walk: boolean
  ready: boolean
  error?: string
  diagnostics: string[]
  rendering: boolean
}
export const useEditor = create<Editor>(() => ({
  session: null!,
  layout: emptyLayout(),
  packs: null!,
  items: new Map(),
  examples: [],
  cafes: [],
  startup: '',
  libraryIssues: [],
  documentId: uid(),
  panel: 'Furnish',
  view: '3D',
  tool: 'Select',
  selection: [],
  include: false,
  turns: 0,
  blockers: [],
  autoCheck: false,
  pixelRatio: 2,
  mode: 'Original',
  paused: false,
  grid: false,
  guides: true,
  tips: true,
  snapshot: false,
  walk: false,
  ready: false,
  diagnostics: [],
  rendering: true,
}))
export const get = useEditor.getState,
  set = useEditor.setState
let toastTimer: number
export function notify(message: unknown) {
  set({ toast: message instanceof Error ? message.message : String(message) })
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => set({ toast: undefined }), 4800)
}
export async function run<T>(operation: () => Promise<T>) {
  try {
    return await operation()
  } catch (err) {
    notify(err)
  }
}
export async function loadLibrary() {
  const [cafes, settings] = await Promise.all([
    api<Cafe[]>('cafes'),
    api<{ defaultCafeId: string; libraryIssues?: string[] }>('settings'),
  ])
  set({ cafes, startup: settings.defaultCafeId, libraryIssues: settings.libraryIssues ?? [] })
}
export function starter(packs: Packs, name = 'Empty room') {
  const layout = emptyLayout(name)
  layout.room = { ...layout.room, width: 12, depth: 12 }
  for (const furnitureId of ['1', '2'])
    if (packs.catalog.items.some((item) => item.id === furnitureId && item.available))
      layout.instances.push({
        instanceId: uid(),
        furnitureId,
        position: { x: 0, y: 0, z: 0 },
        quarterTurns: 0,
      })
  return layout
}
export async function boot() {
  if (desktop) {
    const settings = await api<{ migrationDeferred?: boolean }>('settings')
    const profiles = settings.migrationDeferred
      ? []
      : (await api<Profile[]>('migration')).filter((p) => !p.completed)
    if (profiles.length) {
      set({ profiles })
      return
    }
  }
  // Vite can start before the local server finishes verifying large packs.
  const start = Date.now()
  while (!desktop) {
    try {
      await api('health')
      break
    } catch {
      if (Date.now() - start > 30000)
        throw Error('The local server is unavailable. Check that the server and editor are both running.')
    }
    await new Promise((done) => setTimeout(done, 500))
  }
  const packs = await api<Packs>('packs')
  if (desktop && !packs.catalog.items.length) {
    set({
      packs,
      startupError: 'Set up your furniture to open BlueCafe. Your saved cafes stay in place.',
    })
    return
  }
  const [examples, recovery] = await Promise.all([
    api<Example[]>('examples'),
    api<Recovery | null>('recovery'),
  ])
  let record: Cafe, session: Session
  try {
    record = await api<Cafe>('startup', 'GET', desktop ? { layout: starter(packs) } : undefined)
    session = new Session(packs.catalog, readLayout(record.layout, packs.catalog))
  } catch (error) {
    if (!desktop) throw error
    // A damaged startup record must not prevent relinking, recovery or
    // opening another library record. Do not overwrite the stored choice.
    session = new Session(packs.catalog, emptyLayout())
    record = { name: '', cafeId: '', updatedUtc: '', layout: session.layout }
    set({ startupError: 'Could not open the startup cafe. ' + String(error) })
  }
  await loadLibrary()
  const preferences = desktop ? loadPreferences() : {}
  set({
    ...preferences,
    packs,
    items: new Map(packs.catalog.items.map((i) => [i.id, i])),
    session,
    layout: session.layout,
    examples,
    cafeId: record.cafeId || undefined,
    recovery,
    panel: packs.sources.some((s) => !s.available) ? 'Assets' : get().startupError ? 'Presets' : 'Furnish',
    dialog: recovery ? 'recovery' : undefined,
    ready: true,
  })
  if (desktop) useEditor.subscribe(persistPreferences)
}

function preferences({ grid, guides, tips, pixelRatio, paused, mode, autoCheck }: Editor) {
  return { grid, guides, tips, pixelRatio, paused, mode, autoCheck: autoCheck === true }
}
function loadPreferences() {
  try {
    const v = JSON.parse(localStorage.getItem('workspace') || 'null')
    if (
      v &&
      [v.grid, v.guides, v.tips, v.paused].every((b) => typeof b === 'boolean') &&
      ['Original', 'Studio'].includes(v.mode) &&
      Number.isFinite(v.pixelRatio) &&
      v.pixelRatio >= 1 &&
      v.pixelRatio <= 2
    )
      return preferences(v)
  } catch {
    /* Use defaults when the WebView storage is unavailable. */
  }
  return {}
}
function persistPreferences(s: Editor, previous: Editor) {
  if (
    s.grid === previous.grid &&
    s.guides === previous.guides &&
    s.tips === previous.tips &&
    s.pixelRatio === previous.pixelRatio &&
    s.paused === previous.paused &&
    s.autoCheck === previous.autoCheck &&
    s.mode === previous.mode
  )
    return
  try {
    localStorage.setItem('workspace', JSON.stringify(preferences(s)))
  } catch {
    notify('Could not save workspace preferences.')
  }
}

let autosave: number
let writes = Promise.resolve()
function recoveryWrite(method: string, data: unknown) {
  writes = writes
    .then(() => api<void>('recovery', method, data))
    .catch((err) => notify('Recovery failed. ' + err.message))
  return writes
}
export function scheduleRecovery() {
  clearTimeout(autosave)
  if (get().recovery) return
  const { session, documentId, cafeId, bound } = get()
  if (!session.isDirty) {
    void recoveryWrite('DELETE', { documentId, revision: session.revision })
    return
  }
  autosave = window.setTimeout(
    () =>
      void recoveryWrite('PUT', {
        documentId,
        revision: session.revision,
        cafeId,
        token: bound?.token,
        layout: session.layout,
      }),
    500,
  )
}
export function select(selection: string[] = [], area?: string, opening?: string) {
  set({
    selection,
    area,
    opening,
    blockers: [],
    preview: undefined,
    placing: undefined,
    tool: 'Select',
    turns: 0,
  })
}
export function tool(tool: Tool) {
  set({ tool, preview: undefined, placing: undefined, turns: 0 })
}
export function panel(panel: Panel | null) {
  const s = get()
  set({
    panel,
    view: panel === 'Rooms' && s.view === '3D' ? 'Split' : s.view,
    placing: undefined,
    preview: undefined,
    tool: 'Select',
    area: undefined,
    opening: undefined,
    selection: [],
  })
}
export function apply(result: CommandResult, selection?: string[]) {
  const { session, area, opening } = get()
  if (!result.success) {
    set({ blockers: result.affectedIds, preview: undefined })
    notify(result.message || result.code)
    return result
  }
  const layout = session.layout
  set({
    layout,
    preview: undefined,
    blockers: [],
    area: layout.areas?.some((a) => a.id === area) ? area : undefined,
    opening: layout.openings?.some((o) => o.id === opening) ? opening : undefined,
    selection: (selection ?? get().selection).filter((id) =>
      layout.instances.some((i) => i.instanceId === id),
    ),
  })
  if (result.code !== 'NO_CHANGE') scheduleRecovery()
  return result
}
export function placeItem(item: Item) {
  if (!item.available) {
    notify(item.diagnostics?.join(' ') || item.availability || 'Model unavailable')
    return
  }
  select()
  if (isRoomStyle(item)) apply(get().session.place(item.id, 0, 0))
  else set({ placing: item.id, panel: matchMedia('(max-width: 760px)').matches ? null : get().panel })
}
export function preview(command: CommandPreview, ids = command.result.instanceIds) {
  set({ preview: { ...command, ids } })
}
export function duplicate() {
  const { selection, session } = get()
  const result = session.duplicate(selection)
  apply(result, result.instanceIds)
  if (result.success) tool('Move')
}
export function rotate(steps = 1) {
  const { placing, turns, selection, session } = get()
  if (placing) set({ turns: (turns + steps + 4) % 4 })
  else apply(session.rotate(selection, steps))
}
export function remove() {
  const { area, opening, session, selection, layout } = get()
  if (area) apply(session.setAreas(layout.areas!.filter((a) => a.id !== area)))
  else if (opening) apply(session.setWallOpenings(layout.openings!.filter((o) => o.id !== opening)))
  else apply(session.delete(selection))
}
export function editArea(area: Area) {
  apply(get().session.setAreas(get().layout.areas!.map((a) => (a.id === area.id ? area : a))))
}
export function editOpening(o: WallOpening) {
  apply(get().session.setWallOpenings(get().layout.openings!.map((a) => (a.id === o.id ? o : a))))
}
export function rename(name: string) {
  if (name.trim()) apply(get().session.replace({ ...get().layout, name: name.trim() }))
}
export async function saveCopy() {
  const { cafes, layout, busy, session, documentId } = get()
  if (busy) throw Error(busy)
  const names = new Set(cafes.map((c) => c.name.toUpperCase()))
  let name = layout.name + ' copy'
  for (let n = 2; names.has(name.toUpperCase()); n++) name = layout.name + ' copy ' + n
  const revision = session.revision
  set({ busy: 'Saving a copy…' })
  try {
    const copy = await api<Cafe>('cafes', 'POST', { layout: { ...layout, name } })
    await loadLibrary()
    if (get().documentId === documentId && session.revision === revision) open(copy.layout, copy.cafeId)
    notify('Saved ' + copy.name)
  } finally {
    set({ busy: undefined })
  }
}
export async function save() {
  const { session, cafeId, documentId, layout, busy, bound } = get()
  if (busy) throw Error(busy)
  const revision = session.revision
  set({ busy: 'Saving cafe…' })
  try {
    const record = bound
      ? await api<Cafe>('files/save', 'POST', { token: bound.token, layout })
      : await api<Cafe>('cafes', 'POST', { cafeId, layout })
    if (get().documentId === documentId) {
      if (!bound) set({ cafeId: record.cafeId })
      if (session.revision === revision) {
        session.markSaved(revision)
        set({ layout: session.layout })
        notify('Cafe saved')
      }
      scheduleRecovery()
    }
    await loadLibrary()
    return record
  } finally {
    set({ busy: undefined })
  }
}
export function open(layout: Layout, cafeId?: string, restored = false, bound?: Destination) {
  const { session, documentId, recovery } = get()
  const result = session.openDocument(layout, !!(cafeId || bound) && !restored)
  if (!result.success) {
    notify(result.message)
    return result
  }
  clearTimeout(autosave)
  if (!recovery) void recoveryWrite('DELETE', { documentId })
  select()
  set({
    documentId: uid(),
    layout: session.layout,
    cafeId,
    bound,
    startupError: undefined,
    dialog: undefined,
    pending: undefined,
    view: '3D',
    walk: false,
    panel: 'Furnish',
    rendering: true,
  })
  if (restored && recovery) {
    set({ recovery: null })
    const fresh = {
      documentId: get().documentId,
      revision: session.revision,
      cafeId,
      token: bound?.token,
      layout: session.layout,
    }
    writes = writes
      .then(async () => {
        await api('recovery', 'PUT', fresh)
        await api('recovery', 'DELETE', { documentId: recovery.documentId, revision: recovery.revision })
      })
      .catch((err) => notify('Recovery failed. ' + err.message))
  } else if (!cafeId && !bound) scheduleRecovery()
  return result
}
export function protect(action: () => void) {
  if (get().busy) return
  if (get().session.isDirty) set({ dialog: 'replace', pending: action })
  else action()
}
export async function relinkRecovery() {
  const record = get().recovery
  if (!record?.externalPath) return
  const file = await api<(Destination & { text: string }) | null>('files/open', 'POST')
  if (!file) return
  if (file.path !== record.externalPath) throw Error('Select the original file or restore a separate copy.')
  if (get().recovery !== record) throw Error('Review the current recovery first.')
  parseLayout(file.text, get().packs.catalog)
  restore({ token: file.token, path: file.path })
}
export function restore(bound?: Destination) {
  const record = get().recovery!
  set({ dialog: undefined })
  protect(() =>
    open(
      record.layout,
      !record.externalPath && get().cafes.some((c) => c.cafeId === record.cafeId) ? record.cafeId : undefined,
      true,
      bound,
    ),
  )
}
export async function discardRecovery() {
  const { documentId, revision } = get().recovery!
  await api('recovery', 'DELETE', { documentId, revision })
  set({ recovery: null, dialog: undefined })
  scheduleRecovery()
}
export async function importFile(file: File) {
  const layout = parseLayout(await file.text(), get().packs.catalog)
  protect(() => open(layout))
}
export function newCafe() {
  protect(() => open(starter(get().packs, 'Untitled cafe')))
}

export async function chooseFile(bind: boolean) {
  const file = await api<(Destination & { text: string }) | null>(
    bind ? 'files/open' : 'files/import',
    'POST',
  )
  if (!file) return
  const layout = parseLayout(file.text, get().packs.catalog)
  protect(() => open(layout, undefined, false, bind ? { token: file.token, path: file.path } : undefined))
}
export async function changeLibrary() {
  const { cafeId, busy } = get()
  if (busy) return
  set({ busy: 'Selecting a cafe folder…' })
  try {
    const result = await api<{ bound?: Destination } | null>('library/choose', 'POST', { cafeId })
    if (!result) return
    if (result.bound) {
      set({ bound: result.bound, cafeId: undefined })
      scheduleRecovery()
    }
    await loadLibrary()
  } finally {
    set({ busy: undefined })
  }
}

export async function pauseRecovery() {
  clearTimeout(autosave)
  await writes
}
export async function finishDocument() {
  await pauseRecovery()
  const { recovery, documentId, session } = get()
  if (!recovery) await api('recovery', 'DELETE', { documentId, revision: session.revision })
}

export async function deleteCafe(cafe: Cafe, name: string) {
  const id = cafe.cafeId
  await api('cafes/' + id, 'DELETE', { name })
  if (get().cafeId === id) {
    set({ cafeId: undefined })
    const result = get().session.openDocument(get().layout, false)
    apply(result)
  }
  await loadLibrary()
}
export async function adopt(stage: Packs) {
  const { session } = get()
  const check = session.previewCatalog(stage.catalog)
  if (!check.success) throw Error(check.message)
  set({ busy: 'Applying asset folders…' })
  try {
    const packs = await api<Packs>('packs/adopt', 'POST', { stageId: stage.stageId })
    const result = session.refreshCatalog(packs.catalog)
    if (!result.success) throw Error(result.message)
    set({
      packs,
      items: new Map(packs.catalog.items.map((i) => [i.id, i])),
      preview: undefined,
      placing: undefined,
    })
  } finally {
    set({ busy: undefined })
  }
}
export async function download(name: string, href: string) {
  if (desktop) {
    if (!href.startsWith('data:image/png;base64,')) throw Error('Expected a PNG snapshot.')
    await api('files/export', 'POST', { name, png: href.split(',')[1] })
    return
  }
  const link = document.createElement('a')
  link.download = name
  link.href = href
  link.click()
}
export function exportLayout(layout = get().layout) {
  if (desktop) {
    void run(() => api('files/export', 'POST', { layout, name: layout.name + '.layout.json' }))
    return
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify(layout, null, 2)], { type: 'application/json' }))
  download(layout.name + '.layout.json', url)
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
