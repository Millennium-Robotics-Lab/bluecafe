import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { emptyLayout, parseLayout, type Layout } from '@bluecafe/core'
import { DocumentStore, loadProject, saveProject } from './documents'
import { guid } from './files'

function design(name = 'My cafe'): Layout {
  return {
    ...emptyLayout(name),
    instances: [
      {
        instanceId: 'original-instance-id',
        furnitureId: '1095',
        quarterTurns: 3,
        position: { x: 1.2, y: 0.306909, z: -1.8 },
      },
    ],
  }
}
describe('DocumentStore', () => {
  let root: string, settings: string, recovery: string, store: DocumentStore
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'bluecafe-store-'))
    settings = join(root, 'settings.json')
    recovery = join(root, 'automatic-recovery.json')
    store = new DocumentStore(root)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it.each([1, 2])('round-trips v%s room data, elevation and stable local identities', (version) => {
    const layout = design()
    layout.version = version
    layout.room.wallHeight = version === 2 ? 1001 : 0.35
    if (version === 2) {
      layout.room.centerX = 2
      layout.room.centerZ = 1
      layout.instances.push({
        instanceId: 'screen',
        furnitureId: '102',
        wallId: 'left',
        wallAlong: 4.5,
        wallGridPhase: 0.3,
        legacyWallFootprint: true,
        position: { x: -7, y: 2.4, z: -3.5 },
        quarterTurns: 0,
      })
      layout.areas = [
        {
          id: 'reading',
          name: 'Reading',
          color: '#123456',
          flooringId: 'floor',
          wallpaperId: 'paper',
          vertices: [
            { x: 0, y: 0, z: 0 },
            { x: 3, y: 0, z: 0 },
            { x: 3, y: 0, z: 3 },
          ],
        },
      ]
      layout.openings = [{ id: 'door', wallId: 'back', along: 2, width: 1, bottom: 0, height: 2 }]
    }
    const saved = store.saveCafe(layout)
    const path = store.getCafePath(saved.cafeId)
    saveProject(path, loadProject(path))
    store.writeRecovery(layout, guid(), 12, saved.cafeId)
    for (const value of [
      store.loadCafe(saved.cafeId).layout,
      store.loadRecovery()?.layout,
      loadProject(path),
    ])
      expect(JSON.stringify(value)).toBe(JSON.stringify(layout))
    expect(store.saveCafe({ ...layout, name: 'Updated' }, saved.cafeId).cafeId).toBe(saved.cafeId)
    expect(store.listCafes()).toHaveLength(1)
    for (const bad of ['"0.3"', '1e50', 'null', 'NaN']) {
      expect(() =>
        parseLayout(
          JSON.stringify(layout).replace('"quarterTurns":3', '"wallGridPhase":' + bad + ',"quarterTurns":3'),
        ),
      ).toThrow()
    }
  })

  it('preserves exact exported transforms and separates portable projects from library metadata', () => {
    const path = join(root, 'external/project.json')
    const layout = design()
    saveProject(path, layout)
    expect(loadProject(path)).toEqual(layout)
    expect(readFileSync(path, 'utf8')).not.toMatch(/cafeId|packRoot|revision/)
    layout.instances[0].position.z = 0.25
    saveProject(path, layout)
    expect(loadProject(path)).toEqual(layout)
    expect(store.listCafes()).toEqual([])
    expect(existsSync(store.cafesRoot)).toBe(false)
  })

  it('updates external envelopes independently of their original saved-cafe record', () => {
    const saved = store.saveCafe(design())
    const path = join(root, 'renamed.json')
    copyFileSync(store.getCafePath(saved.cafeId), path)
    const layout = loadProject(path)
    layout.name = 'External edit'
    saveProject(path, layout)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
      cafeId: saved.cafeId,
      layout,
      name: layout.name,
      version: 1,
    })
    expect(store.loadCafe(saved.cafeId)).toEqual(saved)
    const id = guid()
    store.writeRecovery(layout, id, 1, undefined, path)
    store.setCafeStoragePath(join(root, 'another'))
    expect(new DocumentStore(root).loadRecovery()?.externalPath).toBe(path)
  })

  it('keeps existing bytes through malformed external saves and leaves no temporary files', () => {
    const layout = design()
    const path = join(root, 'export.json')
    saveProject(path, layout)
    const before = readFileSync(path)
    layout.instances[0].position.x = Number.NaN
    expect(() => saveProject(path, layout)).toThrow()
    expect(readFileSync(path)).toEqual(before)
    writeFileSync(path, '{truncated')
    expect(() => saveProject(path, design())).toThrow()
    expect(readFileSync(path, 'utf8')).toBe('{truncated')
    expect(readdirSync(root)).toEqual(['export.json'])
  })

  it('checks case-insensitive collisions before replacing either record', () => {
    const first = store.saveCafe(design('First'))
    const second = store.saveCafe(design('Second'))
    const before = store.listCafes()
    expect(() => store.saveCafe(design('FIRST'))).toThrow()
    expect(() => store.renameCafe(first.cafeId, 'second')).toThrow()
    expect(() => store.renameCafe(first.cafeId, ' ')).toThrow()
    expect(store.listCafes()).toEqual(before)
    const renamed = store.renameCafe(first.cafeId, '  New name  ')
    expect(renamed.name).toBe('New name')
    expect(renamed.cafeId).toBe(first.cafeId)
    expect(new DocumentStore(root).loadCafe(first.cafeId).layout).toEqual(design('New name'))
    expect(store.loadCafe(second.cafeId)).toEqual(second)
  })

  it('requires an exact name and a saved identity, detaches a deleted cafe, and preserves unrelated work', () => {
    const saved = store.saveCafe(design('First'))
    const sibling = store.saveCafe(design('Second'))
    store.writeRecovery(design('Current changes'), guid(), 1, saved.cafeId)
    const before = readFileSync(recovery)
    expect(() => store.deleteCafe(saved.cafeId, 'first')).toThrow()
    expect(() => store.deleteCafe('../outside', 'First')).toThrow()
    expect(store.loadCafe(saved.cafeId)).toEqual(saved)
    store.deleteCafe(saved.cafeId, 'First')
    expect(store.listCafes()).toEqual([sibling])
    expect(() => store.saveCafe(saved.layout, saved.cafeId)).toThrow()
    expect(store.saveCafe(saved.layout).cafeId).not.toEqual(saved.cafeId)
    expect(readFileSync(recovery)).toEqual(before)
  })

  it('does not follow symbolic links or accept record identity mismatches', () => {
    const saved = store.saveCafe(design())
    const path = store.getCafePath(saved.cafeId)
    const second = guid()
    const duplicate = store.getCafePath(second)
    copyFileSync(path, duplicate)
    expect(() => store.deleteCafe(second, saved.name)).toThrow()
    rmSync(duplicate)
    symlinkSync(path, duplicate)
    expect(() => store.deleteCafe(second, saved.name)).toThrow(/symbolic link/)
    expect(store.loadCafe(saved.cafeId)).toEqual(saved)
  })

  it('rejects older recovery revisions without changing the named cafe', () => {
    const id = guid()
    const saved = store.saveCafe(design())
    expect(store.writeRecovery(design('Unsaved'), id, 10, saved.cafeId)).toBe(true)
    expect(store.writeRecovery(design('Old'), id, 9, saved.cafeId)).toBe(false)
    expect(store.loadRecovery()).toMatchObject({ documentId: id, revision: 10, layout: design('Unsaved') })
    expect(store.loadCafe(saved.cafeId)).toEqual(saved)
    store.clearRecovery(id, 10)
    expect(store.writeRecovery(design(), id, 10)).toBe(false)
    expect(store.writeRecovery(design('Newer'), id, 11)).toBe(true)
    store.clearRecovery(id)
    expect(store.writeRecovery(design(), id, 12)).toBe(false)
    expect(new DocumentStore(root).loadRecovery()).toBeNull()
  })

  it('keeps the last complete recovery when a subsequent write replaces a corrupt latest record', () => {
    const id = guid()
    store.writeRecovery(design('Previous'), id, 1)
    store.writeRecovery(design('Latest'), id, 2)
    writeFileSync(recovery, '{corrupt')
    expect(new DocumentStore(root).loadRecovery()?.revision).toBe(1)
    store.writeRecovery(design('Later'), id, 3)
    writeFileSync(recovery, '{corrupt')
    expect(store.loadRecovery()?.layout.name).toBe('Previous')
  })

  it('does not resurrect a discarded previous document through fallback', () => {
    const old = guid(),
      current = guid()
    store.writeRecovery(design(), old, 1)
    store.writeRecovery(design(), current, 1)
    store.clearRecovery(old)
    expect(store.loadRecovery()?.documentId).toBe(current)
    writeFileSync(recovery, '{corrupt')
    expect(store.loadRecovery()).toBeNull()
  })

  it('creates an empty starter once and retains later edits on startup', () => {
    const empty = emptyLayout('Unsaved')
    empty.instances = ['1', '2'].map((furnitureId) => ({
      furnitureId,
      instanceId: guid(),
      quarterTurns: 0,
      position: { x: 0, y: 0, z: 0 },
    }))
    const starter = store.ensureDefaultCafe(empty)
    expect(empty.name).toBe('Unsaved')
    expect(starter.name).toBe('Empty room')
    expect(starter.layout.instances).toEqual(empty.instances)
    expect(store.loadSettings()).toMatchObject({ defaultCafeId: starter.cafeId, emptyCafeId: starter.cafeId })
    const changed = store.saveCafe(design(), starter.cafeId)
    const before = readFileSync(settings)
    expect(new DocumentStore(root).ensureDefaultCafe(empty)).toEqual(changed)
    expect(readFileSync(settings)).toEqual(before)
  })

  it('does not overwrite a same-name cafe and repairs deleted startup and starter identities', () => {
    const existing = store.saveCafe(design('Empty room'))
    const starter = store.ensureDefaultCafe(emptyLayout())
    expect(starter.name).toBe('Empty room (2)')
    const chosen = store.saveCafe(design('Preferred'))
    store.saveSettings({ ...store.loadSettings(), defaultCafeId: chosen.cafeId })
    expect(store.ensureDefaultCafe(emptyLayout())).toEqual(chosen)
    store.deleteCafe(chosen.cafeId, chosen.name)
    expect(store.ensureDefaultCafe(emptyLayout())).toEqual(starter)
    store.deleteCafe(starter.cafeId, starter.name)
    const replacement = new DocumentStore(root).ensureDefaultCafe(emptyLayout())
    expect(replacement.cafeId).not.toBe(starter.cafeId)
    expect(store.loadCafe(existing.cafeId)).toEqual(existing)
  })

  it('reports corrupt defaults without silently replacing records or preferences', () => {
    expect(() => store.ensureDefaultCafe(design())).toThrow()
    expect(existsSync(settings)).toBe(false)
    const starter = store.ensureDefaultCafe(emptyLayout())
    const path = store.getCafePath(starter.cafeId)
    const before = readFileSync(settings)
    writeFileSync(path, '{truncated')
    expect(() => store.ensureDefaultCafe(emptyLayout())).toThrow()
    expect(readFileSync(settings)).toEqual(before)
    expect(readFileSync(path, 'utf8')).toBe('{truncated')
  })

  it('migrates v1 settings with a one-time backup, preserves extensions and reconciles legacy root edits', () => {
    const old = join(root, 'pack')
    const original = JSON.stringify({
      version: 1,
      packRoot: old + '/.',
      custom: { flag: true },
      defaultCafeId: 'selected',
      emptyCafeId: 'starter',
      cafeStoragePath: join(root, 'library'),
    })
    writeFileSync(settings, original)
    const backup = join(root, 'settings.v1.backup.json')
    const next = store.loadSettings()
    expect(next).toMatchObject({
      version: 2,
      packRoot: old,
      packRoots: [old],
      defaultCafeId: 'selected',
      emptyCafeId: 'starter',
    })
    expect(existsSync(backup)).toBe(false)
    const second = join(root, 'second')
    next.packRoots.push(old, second)
    store.saveSettings(next)
    expect(store.loadSettings()).toMatchObject({ packRoots: [old, second], custom: { flag: true } })
    const loaded = store.loadSettings()
    loaded.packRoot = join(root, 'changed')
    store.saveSettings(loaded)
    expect(store.loadSettings().packRoots).toEqual([loaded.packRoot, second])
    store.saveSettings({ ...store.loadSettings(), packRoots: [] })
    expect(store.loadSettings().packRoot).toBe('')
    expect(readFileSync(backup, 'utf8')).toBe(original)
  })

  it('supports blank legacy and list-only settings and rejects malformed settings', () => {
    writeFileSync(settings, '{"version":1,"packRoot":""}')
    expect(store.loadSettings().packRoots).toEqual([])
    writeFileSync(settings, JSON.stringify({ version: 2, packRoots: [join(root, 'pack')] }))
    expect(store.loadSettings().packRoot).toBe(join(root, 'pack'))
    for (const text of ['{"version":2,"packRoots":[42]}', '{"version":2}', '{"version":9,"packRoots":[]}']) {
      writeFileSync(settings, text)
      expect(() => store.loadSettings()).toThrow()
    }
  })

  it('switches only to writable storage, preserving existing records, settings and recovery', () => {
    const cafe = store.ensureDefaultCafe(emptyLayout())
    const path = store.getCafePath(cafe.cafeId)
    const before = readFileSync(path)
    store.writeRecovery(design(), guid(), 1)
    const work = readFileSync(recovery)
    const prefs = readFileSync(settings)
    expect(() => store.setCafeStoragePath('  ')).toThrow()
    expect(() => store.setCafeStoragePath(path)).toThrow()
    expect(readFileSync(settings)).toEqual(prefs)
    const custom = join(root, 'new library')
    store.setCafeStoragePath(custom)
    const next = new DocumentStore(root)
    expect(next.listCafes()).toEqual([])
    expect(next.cafesRoot).toBe(custom)
    next.saveCafe(design())
    expect(next.listCafes()).toHaveLength(1)
    expect(readFileSync(path)).toEqual(before)
    expect(readFileSync(recovery)).toEqual(work)
    expect(store.loadSettings().defaultCafeId).toBe(cafe.cafeId)
  })
})
