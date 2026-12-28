import { createHash, type Hash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { z } from 'zod'
import type { Catalog, Item, Session } from '@bluecafe/core'
import {
  PackError,
  atomicWrite,
  decode,
  describe,
  normalizePath,
  normalizeRoots,
  parseFile,
  protectRoots,
  readAsset,
  rejectLinks,
  resolveAsset,
  sha256,
} from './files'
import { readAnimation, readCatalog, readMesh, validatePng } from './formats'

export interface PackItem extends Item {
  ownerSourceId: string
  sourceIds: string[]
  diagnostics: string[]
  thumbnailAvailable: boolean
}
export interface PackSource {
  sourceId: string
  root: string
  region: string
  gameVersion: string
  fingerprint: string
  available: boolean
  error?: string
  itemCount: number
  availableCount: number
  animationCount: number
  animationStatuses: Record<string, number>
  meshCount: number
  imageCount: number
}
export interface PackInfo {
  sources: PackSource[]
  fingerprint: string
  catalog: Omit<Catalog, 'items'> & { items: PackItem[] }
}

interface Source {
  info: PackSource
  catalog?: Catalog
  catalogJson?: string
  hashes: Map<string, string>
  files: Map<string, string>
}
interface LoadOptions {
  snapshotDir?: string
  saveSnapshots?: boolean
  requireKnown?: boolean
  signal?: AbortSignal
  /** Content digests validated previously in this process. Bytes are rehashed on each scan. */
  verified?: Set<string>
}

const snapshot = z.object({
  version: z.literal(1),
  sourceId: z.string(),
  catalogJson: z.string(),
  fingerprint: z.string(),
  paths: z.array(z.string()),
  hashes: z.array(z.string()),
})

function restoreSnapshot(source: Source, directory: string) {
  const path = resolveAsset(directory, source.info.sourceId + '.json')
  if (!existsSync(path)) return
  try {
    const data = snapshot.parse(parseFile(path))
    if (data.sourceId !== source.info.sourceId || data.hashes.length !== data.paths.length)
      throw new Error('Snapshot identity or path counts disagree.')
    source.catalog = readCatalog(data.catalogJson)
    source.info.fingerprint = data.fingerprint
    data.paths.forEach((p, i) => source.hashes.set(p, data.hashes[i]!))
    collectFiles(source.catalog)
    for (const item of source.catalog.items) {
      item.available = item.thumbnailAvailable = false
      delete item.animationPath
      item.animationStatus = 'unavailable'
      item.animationReason = source.info.error
      item.diagnostics = [source.info.error!]
    }
  } catch (err) {
    throw new PackError('INVALID_SNAPSHOT', 'Cannot read retained pack metadata: ' + describe(err))
  }
}

function collectFiles(catalog: Catalog) {
  const meshes = new Set<string>(),
    images = new Set<string>(),
    models = new Set<string>()
  function register(files: Set<string>, path: string | undefined) {
    if (!path) return ''
    const normalized = normalizePath(path)
    files.add(normalized)
    return normalized
  }
  for (const item of catalog.items) {
    item.category ??= ''
    item.theme ??= ''
    item.modelPath = register(models, item.modelPath)
    item.thumbnailPath = register(images, item.thumbnailPath)
    for (const part of item.parts ?? []) {
      part.name ??= ''
      part.modelPath = register(models, part.modelPath)
      part.meshJsonPath = register(meshes, part.meshJsonPath)
      for (const m of part.materials) {
        m.name ??= ''
        m.transparent ??= false
        m.cutoff ??= 0
        m.cull ??= 0
        m.textureOffset ??= [0, 0]
        m.textureScale ??= [1, 1]
        m.texturePath = register(images, m.texturePath)
      }
    }
  }
  return { meshes, images, paths: [...new Set([...meshes, ...images, ...models])].sort() }
}

function inspectAnimation(source: Source, item: Item, fingerprint: Hash) {
  const explicit = Object.hasOwn(item, 'animationPath')
  const raw = explicit ? item.animationPath : 'Animations/' + item.id + '.anim.json'
  delete item.animationPath
  item.animationStatus = 'none'
  item.animationReason = 'No animation sidecar was supplied.'
  const digests: string[] = []
  try {
    if (typeof raw !== 'string') throw new Error('Invalid animation path.')
    const path = normalizePath(raw)
    if (!explicit && !existsSync(resolveAsset(source.info.root, path))) return
    const bytes = readAsset(source.info.root, path, 8388608)
    digests.push(sha256(bytes))
    const data = readAnimation(bytes, item)
    item.animationStatus = data.status
    const reasons = [...data.unsupportedReasons, ...data.missingDependencies].join(', ')
    if (data.status === 'unsupported' || data.status === 'missing_dependency') {
      item.animationReason = data.status + ': ' + reasons
    } else {
      const textures = new Set(data.screenTracks.map((t) => t.texturePath))
      for (const name of textures) {
        const png = readAsset(source.info.root, name)
        const digest = sha256(png)
        digests.push(digest)
        validatePng(png)
        source.files.set(normalizePath(name), digest)
      }
      source.files.set(path, digests[0]!)
      source.hashes.set('animation:' + item.id, sha256(digests.join('')))
      item.animationPath = path
      item.animationReason = reasons || undefined
    }
  } catch (err) {
    item.animationStatus = 'unavailable'
    item.animationReason = describe(err)
  }
  fingerprint.update('\nanimation:' + item.id + '\n' + digests.join(''))
}

async function verify(source: Source, raw: Buffer, opts: LoadOptions) {
  const catalog = source.catalog!
  const { meshes, images, paths } = collectFiles(catalog)
  const info = source.info
  info.meshCount = meshes.size
  info.imageCount = images.size
  const errors = new Map<string, string>()
  const fingerprint = createHash('sha256').update('BlueCafe.PreparedPack.v1\n').update(raw)
  let deadline = performance.now() + 16
  for (const path of paths) {
    opts.signal?.throwIfAborted()
    let digest = 'missing'
    try {
      const bytes = readAsset(info.root, path)
      digest = sha256(bytes)
      // Compare roles separately. An image digest cannot satisfy a mesh check.
      for (const [kind, files, check] of [
        ['mesh', meshes, readMesh],
        ['png', images, validatePng],
      ] as const) {
        if (!files.has(path)) continue
        const key = kind + ':' + digest
        if (!opts.verified?.has(key)) check(bytes)
        opts.verified?.add(key)
        source.files.set(path, digest)
      }
    } catch (err) {
      if (err instanceof PackError || (err as NodeJS.ErrnoException).code === 'ELOOP') throw err
      errors.set(path, 'Missing or invalid source file ' + path + ': ' + describe(err))
    }
    source.hashes.set(path, digest)
    fingerprint.update('\n' + path + '\n' + digest)
    // Keep the active server responsive while verifying an independently staged pack.
    if (performance.now() >= deadline) {
      await setImmediate()
      deadline = performance.now() + 16
    }
  }
  for (const item of catalog.items) {
    opts.signal?.throwIfAborted()
    inspectAnimation(source, item, fingerprint)
    const problems: string[] = []
    if (!item.available) problems.push('The prepared catalog declares this item unavailable.')
    else if (!item.parts?.length) problems.push('No prepared mesh parts were supplied.')
    else
      for (const part of item.parts) {
        if (!part.meshJsonPath) problems.push('Missing mesh JSON. Raw model import is unsupported.')
        for (const path of [part.meshJsonPath, ...part.materials.map((m) => m.texturePath)]) {
          const error = errors.get(path)
          if (error) problems.push(error)
        }
      }
    item.available = !problems.length
    item.thumbnailAvailable = !!item.thumbnailPath && !errors.has(item.thumbnailPath)
    if (!item.thumbnailAvailable)
      problems.push(errors.get(item.thumbnailPath ?? '') ?? 'No thumbnail was supplied.')
    item.diagnostics = [...new Set(problems)]
  }
  info.fingerprint = fingerprint.digest('hex')
}

async function loadSource(root: string, opts: LoadOptions): Promise<Source> {
  rejectLinks(root)
  const sourceId = sha256(process.platform === 'win32' ? root.toUpperCase() : root)
  const info: PackSource = {
    sourceId,
    root,
    available: false,
    fingerprint: '',
    region: '',
    gameVersion: '',
    itemCount: 0,
    availableCount: 0,
    animationCount: 0,
    animationStatuses: {},
    meshCount: 0,
    imageCount: 0,
  }
  const source: Source = { info, hashes: new Map(), files: new Map() }
  if (!existsSync(root)) {
    info.error = 'Missing prepared pack folder: ' + root
    if (opts.snapshotDir) restoreSnapshot(source, opts.snapshotDir)
    if (opts.requireKnown && !source.catalog)
      throw new PackError('PACK_NOT_FOUND', info.error + '. No retained catalog is available.')
  } else {
    if (!statSync(root).isDirectory()) throw new PackError('PACK_NOT_FOUND', 'Expected a pack directory.')
    if (!existsSync(resolveAsset(root, 'catalog.json')))
      throw new PackError('CATALOG_NOT_FOUND', 'Missing catalog.json in ' + root)
    const raw = readAsset(root, 'catalog.json')
    source.files.set('catalog.json', sha256(raw))
    try {
      source.catalogJson = decode(raw)
      source.catalog = readCatalog(source.catalogJson)
    } catch (err) {
      throw new PackError(
        err instanceof PackError ? err.code : 'INVALID_CATALOG',
        'Invalid prepared catalog in ' + root + ': ' + describe(err),
      )
    }
    info.available = true
    await verify(source, raw, opts)
  }
  if (source.catalog) {
    info.region = source.catalog.region ?? ''
    info.gameVersion = source.catalog.gameVersion ?? ''
    info.itemCount = source.catalog.items.length
    info.availableCount = source.catalog.items.filter((i) => i.available).length
    info.animationCount = source.catalog.items.filter((i) => i.animationPath).length
    for (const { animationStatus } of source.catalog.items) {
      if (animationStatus && animationStatus !== 'none')
        info.animationStatuses[animationStatus] = (info.animationStatuses[animationStatus] ?? 0) + 1
    }
  }
  return source
}

type Entry = { source: Source; item: Item }
function rank({ item, source }: Entry) {
  if (!source.info.available) return 0
  return (item.available ? 5 : 1) + (item.animationPath ? 2 : 0) + (item.thumbnailAvailable ? 1 : 0)
}

function conflict(id: string, a: Source, b: Source, fields: string) {
  throw new PackError(
    'CONFLICTING_ITEM',
    'Furniture ' + id + ' differs between ' + a.info.root + ' and ' + b.info.root + ': ' + fields,
  )
}

// Match by role and content, including renamed copies. Ignore volatile provenance fields.
function checkEquivalent(left: Entry, right: Entry) {
  const differences: string[] = []
  const compare = (path: string, a: unknown, b: unknown) => {
    if (typeof a === 'number' && typeof b === 'number' && Math.fround(a) === Math.fround(b)) return
    if (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((x, i) => Math.fround(x) === Math.fround(b[i]))
    )
      return
    if (a !== b) differences.push(path)
  }
  const content = (field: string, a: string | undefined, b: string | undefined) => {
    const digest = (source: Source, path?: string) => {
      if (!path) return ''
      const value = source.hashes.get(path)
      return !value || value === 'missing' ? 'missing:' + path : value
    }
    compare(field + ' SHA-256', digest(left.source, a), digest(right.source, b))
  }
  const a = left.item,
    b = right.item
  for (const key of [
    'name',
    'category',
    'theme',
    'placement',
    'sourcePrefab',
    'width',
    'depth',
    'height',
  ] as const)
    compare(key, a[key], b[key])
  for (const key of ['min', 'max'] as const) compare('bounds.' + key, a.bounds?.[key], b.bounds?.[key])
  for (const key of ['modelPath', 'thumbnailPath'] as const) content(key, a[key], b[key])
  compare('parts.length', a.parts?.length ?? 0, b.parts?.length ?? 0)
  a.parts?.forEach((part, i) => {
    const other = b.parts?.[i]
    if (!other) return
    const field = 'parts[' + i + '].'
    for (const key of ['name', 'position', 'rotation', 'scale'] as const)
      compare(field + key, part[key], other[key])
    compare(field + 'skinned', !!part.skinned, !!other.skinned)
    for (const key of ['modelPath', 'meshJsonPath'] as const) content(field + key, part[key], other[key])
    compare(field + 'materials.length', part.materials.length, other.materials.length)
    part.materials.forEach((mat, j) => {
      const alt = other.materials[j]
      if (!alt) return
      const prefix = field + 'materials[' + j + '].'
      for (const key of [
        'name',
        'sourceShader',
        'color',
        'textureScale',
        'textureOffset',
        'transparent',
        'cutoff',
        'cull',
      ] as const)
        compare(prefix + key, mat[key], alt[key])
      content(prefix + 'texturePath', mat.texturePath, alt.texturePath)
    })
  })
  if (differences.length) conflict(a.id, left.source, right.source, differences.join(', '))
}

function compose(sources: Source[]): PackInfo {
  const first = sources.find((s) => s.catalog)
  const owners = new Map<string, Entry>()
  const provenance = new Map<string, string[]>()
  const animations = new Map<string, Source>()
  for (const source of sources) {
    if (!source.catalog) continue
    if (Math.fround(source.catalog.gridUnit) !== Math.fround(first!.catalog!.gridUnit))
      throw new PackError(
        'INCOMPATIBLE_CATALOG',
        'Incompatible grid in ' + first!.info.root + ' and ' + source.info.root,
      )
    for (const item of source.catalog.items) {
      const key = 'animation:' + item.id
      const prior = animations.get(item.id)
      if (source.hashes.has(key)) {
        if (prior && prior.hashes.get(key) !== source.hashes.get(key))
          conflict(item.id, prior, source, 'animation SHA-256')
        animations.set(item.id, source)
      }
      const entry = { source, item }
      const owner = owners.get(item.id)
      if (owner) checkEquivalent(owner, entry)
      if (!owner || rank(entry) > rank(owner)) owners.set(item.id, entry)
      if (!provenance.has(item.id)) provenance.set(item.id, [])
      provenance.get(item.id)!.push(source.info.sourceId)
    }
  }
  const items = [...owners.values()].map(({ item, source }) => ({
    ...item,
    ownerSourceId: source.info.sourceId,
    sourceIds: provenance.get(item.id)!,
    diagnostics: item.diagnostics ?? [],
    thumbnailAvailable: !!item.thumbnailAvailable,
  }))
  const metadata = sources.map((s) => s.info)
  const fingerprint = sha256(
    metadata.map((s) => [s.sourceId, s.available ? 'online' : 'offline', s.fingerprint].join(':')).join('\n'),
  )
  return { catalog: { version: 1, gridUnit: 0.6, ...first?.catalog, items }, sources: metadata, fingerprint }
}

export class Pack {
  readonly info: PackInfo
  private constructor(private readonly sources: Source[]) {
    this.info = compose(sources)
  }
  get catalog() {
    return this.info.catalog
  }
  get fingerprint() {
    return this.info.fingerprint
  }

  static async loadMany(roots: string[], opts: LoadOptions = {}) {
    const sources: Source[] = []
    for (const root of normalizeRoots(roots)) {
      opts.signal?.throwIfAborted()
      sources.push(await loadSource(root, opts))
    }
    opts.signal?.throwIfAborted()
    const pack = new Pack(sources)
    if (opts.snapshotDir && opts.saveSnapshots !== false) pack.saveSnapshots(opts.snapshotDir)
    return pack
  }

  static async stageAdoption(roots: string[], session: Session, snapshotDir?: string) {
    const pack = await this.loadMany(roots, { snapshotDir, saveSnapshots: false, requireKnown: true })
    const result = session.previewCatalog(pack.catalog)
    if (!result.success) throw new PackError(result.code, result.message)
    return pack
  }

  saveSnapshots(directory: string, saveSettings?: () => void) {
    protectRoots(
      this.info.sources.map((s) => s.root),
      directory,
    )
    const changed = new Map<string, Buffer | undefined>()
    try {
      for (const { info, catalogJson, hashes } of this.sources) {
        if (!info.available) continue
        const path = resolveAsset(directory, info.sourceId + '.json')
        const before = existsSync(path) ? readFileSync(path) : undefined
        const bytes = Buffer.from(
          JSON.stringify({
            version: 1,
            sourceId: info.sourceId,
            fingerprint: info.fingerprint,
            catalogJson,
            paths: [...hashes.keys()],
            hashes: [...hashes.values()],
          }),
        )
        if (before?.equals(bytes)) continue
        atomicWrite(path, bytes)
        changed.set(path, before)
      }
      saveSettings?.()
    } catch (error) {
      // A rejected settings update must not change the last known offline catalog.
      for (const [path, prior] of changed) {
        if (prior) atomicWrite(path, prior)
        else rmSync(path, { force: true })
      }
      throw error
    }
  }

  readFile(sourceId: string, rawPath: string) {
    const source = this.sources.find((s) => s.info.sourceId === sourceId)
    if (!source) throw new PackError('UNKNOWN_SOURCE', 'Unknown pack source.')
    if (!source.info.available) throw new PackError('PACK_NOT_FOUND', source.info.error!)
    const path = normalizePath(rawPath)
    const expected = source.files.get(path)
    if (!expected) throw new PackError('MISSING_ASSET', 'No verified resource at ' + path)
    const bytes = readAsset(source.info.root, path)
    if (sha256(bytes) !== expected)
      throw new PackError('ASSET_CHANGED', 'File changed after verification. Verify the pack again: ' + path)
    return { bytes, digest: expected }
  }
}
