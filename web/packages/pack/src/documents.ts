import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { readLayout, type Layout } from '@bluecafe/core'
import {
  PackError,
  atomicWrite,
  describe,
  guid,
  normalizeRoots,
  parseFile,
  protectRoots,
  rejectLinks,
} from './files'

const settingsSchema = z
  .object({
    version: z.union([z.literal(1), z.literal(2)]),
    packRoot: z.string().optional(),
    packRoots: z.array(z.string()).optional(),
    defaultCafeId: z.string().default(''),
    emptyCafeId: z.string().default(''),
    cafeStoragePath: z.string().default(''),
  })
  .passthrough()
export interface Settings {
  version: 2
  packRoot: string
  packRoots: string[]
  defaultCafeId: string
  emptyCafeId: string
  cafeStoragePath: string
  [key: string]: unknown
}
export interface CafeRecord {
  version: 1
  cafeId: string
  layout: Layout
  name: string
  updatedUtc: string
}
export interface RecoveryRecord {
  version: 1
  documentId: string
  revision: number
  layout: Layout
  cafeId?: string | null
  writtenUtc: string
  externalPath?: string | null
}
const identity = /^[a-f\d]{32}$/i
function checkId(id: string) {
  if (typeof id !== 'string' || !identity.test(id))
    throw new PackError('INVALID_DOCUMENT_ID', 'Expected a saved-cafe GUID.')
}
function checkRevision(revision: number) {
  if (!Number.isSafeInteger(revision) || revision < 0)
    throw new PackError('INVALID_REVISION', 'Expected a nonnegative revision.')
}
function parseCafe(value: unknown, expectedId?: string): CafeRecord {
  const record = value as CafeRecord
  if (
    record?.version !== 1 ||
    typeof record.name !== 'string' ||
    (expectedId !== undefined && record.cafeId !== expectedId)
  )
    throw new PackError('INVALID_CAFE', 'Invalid saved-cafe identity or version.')
  checkId(record.cafeId)
  return { ...record, layout: readLayout(record.layout) }
}

export function loadProject(path: string): Layout {
  const value = parseFile(path)
  return value && typeof value === 'object' && 'layout' in value ? parseCafe(value).layout : readLayout(value)
}
export function saveProject(path: string, layout: Layout) {
  const portable = readLayout(layout)
  const value = existsSync(path) ? parseFile(path) : null
  if (value && typeof value === 'object' && 'layout' in value) {
    const record = parseCafe(value)
    atomicWrite(
      path,
      JSON.stringify(
        { ...record, layout: portable, name: portable.name, updatedUtc: new Date().toISOString() },
        null,
        2,
      ),
    )
  } else {
    atomicWrite(path, JSON.stringify(portable, null, 2))
  }
}

// Small synchronous transactions keep collision checks and mutations in one event-loop turn.
export class DocumentStore {
  readonly root: string
  private readonly invalidated = new Map<string, number>()
  private readonly settingsPath: string
  private readonly recoveryPath: string
  constructor(root: string) {
    if (!root?.trim()) throw new PackError('INVALID_STORAGE_PATH', 'Choose an application data directory.')
    this.root = resolve(root)
    rejectLinks(this.root)
    this.settingsPath = join(this.root, 'settings.json')
    this.recoveryPath = join(this.root, 'automatic-recovery.json')
  }
  get snapshotDir() {
    return join(this.root, 'pack-snapshots')
  }
  get cafesRoot() {
    const folder = resolve(this.loadSettings().cafeStoragePath || join(this.root, 'cafes'))
    rejectLinks(folder)
    return folder
  }

  loadSettings(): Settings {
    rejectLinks(this.settingsPath)
    const raw = existsSync(this.settingsPath) ? parseFile(this.settingsPath) : { version: 2, packRoots: [] }
    const result = settingsSchema.safeParse(raw)
    if (
      !result.success ||
      (result.data.version === 1 ? result.data.packRoot === undefined : !result.data.packRoots)
    )
      throw new PackError(
        'INVALID_SETTINGS',
        'Expected settings version 1 with packRoot or 2 with packRoots.',
      )
    const stored = result.data
    const roots =
      stored.version === 1 ? (stored.packRoot?.trim() ? [stored.packRoot] : []) : stored.packRoots!
    const packRoots = normalizeRoots(roots)
    return { ...stored, version: 2, packRoots, packRoot: packRoots[0] ?? '' }
  }

  saveSettings(settings: Settings) {
    const previous = this.loadSettings()
    const packRoots = [...settings.packRoots]
    if (settings.packRoot !== previous.packRoot && (packRoots[0] ?? '') === previous.packRoot) {
      packRoots.splice(0, 1, ...(settings.packRoot ? [settings.packRoot] : []))
    }
    const roots = normalizeRoots(packRoots)
    protectRoots(roots, this.root)
    protectRoots(roots, settings.cafeStoragePath || join(this.root, 'cafes'))
    const next = settingsSchema.parse({ ...settings, version: 2, packRoots: roots, packRoot: roots[0] ?? '' })
    const backup = join(this.root, 'settings.v1.backup.json')
    if (
      existsSync(this.settingsPath) &&
      !existsSync(backup) &&
      settingsSchema.parse(parseFile(this.settingsPath)).version === 1
    )
      atomicWrite(backup, readFileSync(this.settingsPath))
    atomicWrite(this.settingsPath, JSON.stringify(next))
  }

  setCafeStoragePath(path: string) {
    if (!path?.trim()) throw new PackError('INVALID_STORAGE_PATH', 'Choose a cafe storage folder.')
    const settings = this.loadSettings()
    const folder = resolve(path)
    protectRoots(settings.packRoots, folder)
    const probe = join(folder, '.bluecafe-write-check-' + guid())
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      atomicWrite(probe, '')
      unlinkSync(probe)
    } catch (err) {
      throw new PackError('STORAGE_UNAVAILABLE', 'Cannot write to selected cafe folder: ' + describe(err))
    }
    this.saveSettings({ ...settings, cafeStoragePath: folder })
  }

  getCafePath(id: string) {
    checkId(id)
    const path = join(this.cafesRoot, id + '.json')
    rejectLinks(path)
    return path
  }
  loadCafe(id: string) {
    return parseCafe(parseFile(this.getCafePath(id)), id)
  }
  listCafes() {
    const root = this.cafesRoot
    if (!existsSync(root)) return []
    return readdirSync(root)
      .filter((file) => file.endsWith('.json') && identity.test(file.slice(0, -5)))
      .map((file) => this.loadCafe(file.slice(0, -5)))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  }

  saveCafe(input: Layout, cafeId?: string): CafeRecord {
    const layout = readLayout(input)
    if (!layout.name?.trim()) throw new PackError('NAME_REQUIRED', 'Choose a name for this cafe.')
    const id = cafeId ?? guid()
    const path = this.getCafePath(id)
    if (cafeId !== undefined && !existsSync(path))
      throw new PackError('CAFE_NOT_FOUND', 'The cafe was deleted. Save it as a new copy.')
    if (this.listCafes().some((c) => c.cafeId !== id && c.name.toUpperCase() === layout.name.toUpperCase()))
      throw new PackError('NAME_COLLISION', 'Another saved cafe has this name.')
    const record: CafeRecord = {
      version: 1,
      cafeId: id,
      name: layout.name,
      updatedUtc: new Date().toISOString(),
      layout,
    }
    atomicWrite(path, JSON.stringify(record, null, 2))
    return record
  }

  renameCafe(id: string, name: string) {
    const record = this.loadCafe(id)
    const trimmed = name.trim()
    return record.name === trimmed ? record : this.saveCafe({ ...record.layout, name: trimmed }, id)
  }

  deleteCafe(id: string, typedName: string) {
    const record = this.loadCafe(id)
    if (record.name !== typedName)
      throw new PackError('NAME_MISMATCH', 'Type the exact saved cafe name to confirm deletion.')
    const path = this.getCafePath(id)
    const before = this.loadSettings()
    const next = { ...before }
    if (id === next.emptyCafeId) next.emptyCafeId = ''
    if (id === next.defaultCafeId) next.defaultCafeId = next.emptyCafeId
    const repair = before.defaultCafeId !== next.defaultCafeId || before.emptyCafeId !== next.emptyCafeId
    if (repair) this.saveSettings(next)
    try {
      unlinkSync(path)
    } catch (err) {
      if (repair) this.saveSettings(before)
      throw err
    }
  }

  ensureDefaultCafe(starter: Layout) {
    const empty = readLayout(starter)
    if (empty.instances.some((i) => !['1', '2'].includes(i.furnitureId)))
      throw new PackError(
        'EMPTY_LAYOUT_REQUIRED',
        'The starter may only contain the original floor and wall.',
      )
    const settings = this.loadSettings()
    const has = (id: string) => identity.test(id) && existsSync(this.getCafePath(id))
    if (has(settings.defaultCafeId)) return this.loadCafe(settings.defaultCafeId)
    let record: CafeRecord
    if (has(settings.emptyCafeId)) record = this.loadCafe(settings.emptyCafeId)
    else {
      const names = new Set(this.listCafes().map((c) => c.name.toUpperCase()))
      let name = 'Empty room'
      for (let n = 2; names.has(name.toUpperCase()); n++) name = 'Empty room (' + n + ')'
      record = this.saveCafe({ ...empty, name })
      settings.emptyCafeId = record.cafeId
    }
    settings.defaultCafeId = record.cafeId
    this.saveSettings(settings)
    return record
  }

  private readRecoveryFile(path: string): RecoveryRecord | null {
    rejectLinks(path)
    if (!existsSync(path)) return null
    try {
      const record = parseFile(path) as RecoveryRecord
      if (record.version !== 1) return null
      checkId(record.documentId)
      checkRevision(record.revision)
      if (record.cafeId) checkId(record.cafeId)
      return { ...record, layout: readLayout(record.layout) }
    } catch {
      return null
    }
  }
  loadRecovery() {
    return this.readRecoveryFile(this.recoveryPath) ?? this.readRecoveryFile(this.recoveryPath + '.previous')
  }
  writeRecovery(
    input: Layout,
    documentId: string,
    revision: number,
    cafeId?: string | null,
    externalPath?: string,
  ) {
    checkId(documentId)
    checkRevision(revision)
    if (cafeId != null) checkId(cafeId)
    const layout = readLayout(input)
    if ((this.invalidated.get(documentId) ?? -1) >= revision) return false
    const current = this.loadRecovery()
    if (current?.documentId === documentId && current.revision >= revision) return false
    const record: RecoveryRecord = {
      version: 1,
      layout,
      documentId,
      revision,
      cafeId,
      writtenUtc: new Date().toISOString(),
      externalPath: externalPath?.trim() ? resolve(externalPath) : null,
    }
    if (this.readRecoveryFile(this.recoveryPath))
      atomicWrite(this.recoveryPath + '.previous', readFileSync(this.recoveryPath))
    atomicWrite(this.recoveryPath, JSON.stringify(record))
    return true
  }
  clearRecovery(documentId: string, revision = Number.MAX_SAFE_INTEGER) {
    checkId(documentId)
    checkRevision(revision)
    for (const path of [this.recoveryPath + '.previous', this.recoveryPath]) {
      const record = this.readRecoveryFile(path)
      if (record && record.documentId === documentId && record.revision <= revision)
        rmSync(path, { force: true })
    }
    this.invalidated.set(documentId, Math.max(revision, this.invalidated.get(documentId) ?? -1))
  }
}
