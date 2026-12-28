import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createServer as httpServer, type IncomingMessage } from 'node:http'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { z } from 'zod'
import { emptyLayout, parseLayout, parseStrictJson, readLayout } from '@bluecafe/core'
import { DocumentStore, Pack, PackError, protectRoots } from '@bluecafe/pack'

const project = fileURLToPath(new URL('../../../../', import.meta.url))
const schoolIcons = process.env.BLUECAFE_SCHOOL_ICONS || join(project, '../../libs/blueicons/icons/schools')
const defaultPack = join(project, 'Assets/BlueCafe/Content')
const bundledExamples = join(project, 'web/examples')
const maxBody = 8 * 1024 * 1024

export function defaultDataDir() {
  return resolve(
    process.env.BLUECAFE_DATA_DIR ||
      join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'bluecafe-web'),
  )
}

function checkRequest(req: IncomingMessage) {
  const { host, origin } = req.headers
  if (
    !host ||
    !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host) ||
    (origin !== undefined && origin !== 'http://' + host) ||
    req.headers['sec-fetch-site'] === 'cross-site'
  ) {
    throw new PackError('FORBIDDEN', 'The editor API accepts same-origin loopback requests only.')
  }
  if (req.method !== 'GET' && req.headers['content-type']?.split(';')[0].trim() !== 'application/json')
    throw new PackError('UNSUPPORTED_MEDIA_TYPE', 'Expected application/json.')
}
async function body(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBody) throw new PackError('BODY_LIMIT', 'Request exceeds 8 MiB.')
    chunks.push(chunk)
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
  return parseStrictJson(
    text,
    (key) => key === '.layout.version' || key === '.layout.instances[].quarterTurns',
  ) as Record<string, unknown>
}

async function discover(root: string) {
  const python = join(project, '.cache/asset-venv/bin/python')
  try {
    const { stdout } = await promisify(execFile)(
      existsSync(python) ? python : 'python3',
      ['-B', 'tools/bluecafe_sync.py', 'discover', '--pack', root],
      {
        cwd: project,
        timeout: 120000,
        maxBuffer: 16 * 1024 * 1024,
        encoding: 'utf8',
      },
    )
    // Return counts and item IDs only. Keep downloader receipts and remote URLs local.
    const { metadataCount, counts, newGlobal, newJP } = JSON.parse(stdout)
    return { metadataCount, counts, newGlobal, newJP }
  } catch {
    throw new PackError(
      'DISCOVERY_FAILED',
      'Discovery failed. Check the local downloader environment and connectivity.',
    )
  }
}

function examples() {
  return ['abydos', 'library', 'momo', 'ship'].map((id) => {
    const layout = parseLayout(readFileSync(join(bundledExamples, id + '.json'), 'utf8'))
    return { id, name: layout.name, layout }
  })
}

function starter(pack: Pack) {
  const layout = emptyLayout('Empty room')
  layout.room.width = layout.room.depth = 12
  for (const id of ['1', '2']) {
    if (pack.catalog.items.some((item) => item.id === id && item.available))
      layout.instances.push({
        instanceId: randomUUID().replaceAll('-', ''),
        furnitureId: id,
        position: { x: 0, y: 0, z: 0 },
        quarterTurns: 0,
      })
  }
  return layout
}

export interface ServerOptions {
  dataDir?: string
  roots?: string[]
  port?: number
}
const errors: Record<string, number> = {
  FORBIDDEN: 403,
  UNSAFE_PACK_PATH: 403,
  UNSUPPORTED_MEDIA_TYPE: 415,
  UNKNOWN_SOURCE: 404,
  MISSING_ASSET: 404,
  NOT_FOUND: 404,
  CAFE_NOT_FOUND: 404,
  ENOENT: 404,
  ASSET_CHANGED: 409,
  NAME_COLLISION: 409,
  STALE_STAGE: 409,
  BUSY: 409,
  BODY_LIMIT: 413,
  DISCOVERY_FAILED: 502,
}

export async function createServer(options: ServerOptions = {}) {
  const store = new DocumentStore(options.dataDir ?? defaultDataDir())
  const { snapshotDir } = store
  const settings = store.loadSettings()
  const roots =
    options.roots ??
    (process.env.BLUECAFE_PACKS
      ? process.env.BLUECAFE_PACKS.split(delimiter)
      : settings.packRoots.length
        ? settings.packRoots
        : [defaultPack])
  const verified = new Set<string>()
  function protectData(paths: string[]) {
    const protectedRoots = [...paths, join(project, 'Assets')]
    protectRoots(protectedRoots, store.root)
    protectRoots(protectedRoots, store.cafesRoot)
  }
  protectData(roots)
  let active = await Pack.loadMany(roots, { snapshotDir, verified })
  let staged: { stageId: string; pack: Pack } | null = null
  let scanning = false
  let discovery: ReturnType<typeof discover> | undefined
  const bundled = examples()

  return httpServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    const send = (data: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(data))
    }
    try {
      checkRequest(req)
      const method = req.method
      // Do not let URL parsing silently collapse dot segments before validating them.
      const path = req.url?.split('?')[0] ?? ''
      const logo = /^\/api\/schools\/([a-z]+)\.webp$/.exec(path)
      if (method === 'GET' && logo) {
        const bytes = await readFile(join(schoolIcons, 'school-icon-' + logo[1] + '.webp')).catch(() => null)
        if (!bytes) {
          res.writeHead(204)
          return res.end()
        }
        res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=3600' })
        return res.end(bytes)
      }
      const file = /^\/api\/pack\/([^/]+)\/file\/(.+)$/.exec(path)
      if (method === 'GET' && file) {
        const name = decodeURIComponent(file[2])
        const { bytes, digest } = active.readFile(file[1], name)
        const tag = '"' + digest + '"'
        res.setHeader('ETag', tag)
        res.setHeader('Cache-Control', 'private, no-cache')
        if (req.headers['if-none-match'] === tag) {
          res.writeHead(304)
          return res.end()
        }
        res.writeHead(200, {
          'Content-Type': name.toLowerCase().endsWith('.png') ? 'image/png' : 'application/json',
          'Content-Length': bytes.length,
        })
        return res.end(bytes)
      }
      const data = method === 'GET' ? {} : await body(req)
      const cafe = /^\/api\/cafes\/([\da-f]{32})$/i.exec(path)
      if (cafe) {
        const id = cafe[1]
        if (method === 'GET') return send(store.loadCafe(id))
        if (method === 'PATCH') return send(store.renameCafe(id, z.string().parse(data.name)))
        if (method === 'DELETE') {
          store.deleteCafe(id, z.string().parse(data.name))
          return send({ deleted: true })
        }
      }
      if (method === 'GET' && path.startsWith('/api/examples/')) {
        const entry = bundled.find((e) => path === '/api/examples/' + e.id)
        if (entry) return send(entry.layout)
      }
      switch (method + ' ' + path) {
        case 'GET /api/health':
          return send({ ok: true, fingerprint: active.fingerprint, itemCount: active.catalog.items.length })
        case 'GET /api/packs':
          return send(active.info)
        case 'POST /api/packs/stage': {
          if (scanning) throw new PackError('BUSY', 'Pack verification is in progress.')
          const paths = z.array(z.string().min(1)).min(1).max(64).parse(data.roots)
          protectData(paths)
          scanning = true
          staged = null
          try {
            const pack = await Pack.loadMany(paths, {
              snapshotDir,
              verified,
              saveSnapshots: false,
              requireKnown: true,
            })
            staged = { stageId: randomUUID(), pack }
            return send({ ...pack.info, stageId: staged.stageId })
          } finally {
            scanning = false
          }
        }
        case 'POST /api/packs/adopt': {
          // The editor checks Session.previewCatalog against the open layout and undo/redo
          // before returning the opaque ID of this exact, already verified candidate.
          if (!staged || staged.stageId !== data.stageId)
            throw new PackError('STALE_STAGE', 'Verify folders again.')
          const candidate = staged.pack
          const packRoots = candidate.info.sources.map((s) => s.root)
          protectData(packRoots)
          staged = null
          scanning = true
          try {
            // A directory can be moved or updated between verification and Apply.
            // Rehash bytes before publishing. The digest cache avoids decoding unchanged assets.
            const next = await Pack.loadMany(packRoots, {
              snapshotDir,
              verified,
              saveSnapshots: false,
              requireKnown: true,
            })
            if (candidate.fingerprint !== next.fingerprint)
              throw new PackError('STALE_STAGE', 'Pack files changed. Verify folders again.')
            next.saveSnapshots(snapshotDir, () =>
              store.saveSettings({ ...store.loadSettings(), packRoots, packRoot: packRoots[0] ?? '' }),
            )
            active = next
            return send(active.info)
          } finally {
            scanning = false
          }
        }
        case 'POST /api/discover': {
          const source = active.info.sources.find(
            (s) => s.available && (!data.sourceId || s.sourceId === data.sourceId),
          )
          if (!source) throw new PackError('UNKNOWN_SOURCE', 'Choose an online source.')
          if (discovery) throw new PackError('BUSY', 'Discovery is already running.')
          discovery = discover(source.root)
          try {
            return send(await discovery)
          } finally {
            discovery = undefined
          }
        }
        case 'GET /api/settings':
          return send({
            ...store.loadSettings(),
            packRoots: active.info.sources.map((s) => s.root),
            packRoot: active.info.sources[0]?.root ?? '',
          })
        case 'PATCH /api/settings': {
          const id = z.string().parse(data.defaultCafeId)
          if (id) store.loadCafe(id)
          store.saveSettings({ ...store.loadSettings(), defaultCafeId: id })
          return send(store.loadSettings())
        }
        case 'GET /api/examples':
          return send(bundled)
        case 'GET /api/cafes':
          return send(store.listCafes())
        case 'GET /api/startup':
          return send(store.ensureDefaultCafe(starter(active)))
        case 'POST /api/cafes':
          return send(
            store.saveCafe(
              readLayout(data.layout, active.catalog),
              z.string().nullish().parse(data.cafeId) ?? undefined,
            ),
          )
        case 'GET /api/recovery':
          return send(store.loadRecovery())
        case 'PUT /api/recovery': {
          const written = store.writeRecovery(
            readLayout(data.layout, active.catalog),
            z.string().parse(data.documentId),
            z.number().parse(data.revision),
            z.string().nullish().parse(data.cafeId),
          )
          return send({ written })
        }
        case 'DELETE /api/recovery': {
          store.clearRecovery(z.string().parse(data.documentId), z.number().optional().parse(data.revision))
          return send({ cleared: true })
        }
        default:
          throw new PackError('NOT_FOUND', 'No matching API route.')
      }
    } catch (err) {
      const code = (err as { code?: string }).code ?? 'INVALID_REQUEST'
      const message = err instanceof Error ? err.message : 'Request failed.'
      send({ code, message }, errors[code] ?? 400)
    }
  })
}
