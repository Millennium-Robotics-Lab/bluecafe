import { z } from 'zod'
import { crc32, inflateSync } from 'node:zlib'
import { parseStrictJson, type Catalog, type Item } from '@bluecafe/core'
import { PackError, decode } from './files'

const nonempty = z.string().refine((s) => !!s.trim(), 'Cannot be blank')
const finite = z.number().refine((v) => Number.isFinite(Math.fround(v)), 'Expected a finite float')
const positive = finite.refine((v) => Math.fround(v) > 0, 'Expected a positive float')
const integer = z.number().int().min(-2147483648).max(2147483647)
const vector = (n: number) => z.array(finite).length(n)
const rotation = vector(4).refine(
  (v) => Math.abs(v.reduce((s, n) => s + n * n, 0) - 1) <= 0.0001,
  'Invalid quaternion',
)
const scale = vector(3).refine((v) => v.every((x) => Math.fround(x) !== 0), 'Invalid scale')
const bounds = z
  .object({ min: vector(3), max: vector(3) })
  .refine((b) => b.min.every((v, i) => v <= b.max[i]!), 'Inverted bounds')
const optionalText = z.string().optional()
const material = z
  .object({
    name: optionalText,
    sourceShader: optionalText,
    color: vector(4),
    texturePath: optionalText,
    textureScale: vector(2).optional(),
    textureOffset: vector(2).optional(),
    transparent: z.boolean().optional(),
    cutoff: finite.optional(),
    cull: finite.optional(),
  })
  .passthrough()
const part = z
  .object({
    name: optionalText,
    modelPath: optionalText,
    meshJsonPath: optionalText,
    position: vector(3),
    rotation,
    scale,
    materials: z.array(material),
    skinned: z.boolean().optional(),
  })
  .passthrough()
const catalog = z
  .object({
    version: z.literal(1),
    gridUnit: positive,
    region: optionalText,
    gameVersion: optionalText,
    items: z.array(
      z
        .object({
          id: nonempty,
          name: nonempty,
          placement: z.enum(['floor', 'wall', 'flooring', 'wallpaper', 'background']),
          width: positive,
          depth: positive,
          height: positive,
          available: z.boolean(),
          category: optionalText,
          theme: optionalText,
          bounds: bounds.nullish(),
          parts: z.array(part).nullish(),
          modelPath: optionalText,
          thumbnailPath: optionalText,
          sourcePrefab: optionalText,
        })
        .passthrough(),
    ),
  })
  .passthrough()

export function readCatalog(json: string): Catalog {
  const value = parseStrictJson(json, (key) => key === '.version')
  if (value && typeof value === 'object' && 'version' in value && value.version !== 1)
    throw new PackError('UNSUPPORTED_CATALOG_VERSION', 'Only prepared catalog version 1 is supported.')
  const data = catalog.parse(value)
  const ids = new Set<string>()
  for (const item of data.items) {
    if (ids.has(item.id)) throw new PackError('INVALID_CATALOG', 'Duplicate item ' + item.id)
    ids.add(item.id)
  }
  return data as Catalog
}

export interface PackMesh {
  name?: string
  vertices: number[]
  normals?: number[]
  uv?: number[]
  submeshes: { triangles: number[] }[]
}
const floatArray = (a: unknown): a is number[] =>
  Array.isArray(a) && a.every((n) => typeof n === 'number' && Number.isFinite(Math.fround(n)))

export function readMesh(bytes: Buffer): PackMesh {
  const mesh = parseStrictJson(decode(bytes), new Set(['triangles'])) as PackMesh
  if (!floatArray(mesh?.vertices) || !mesh.vertices.length || mesh.vertices.length % 3)
    throw new Error('Expected finite XYZ vertex triples.')
  const count = mesh.vertices.length / 3
  for (const [channel, size] of [
    ['normals', 3],
    ['uv', 2],
  ] as const) {
    const values = mesh[channel]
    if (values != null && (!floatArray(values) || (values.length && values.length !== count * size)))
      throw new Error('Invalid mesh ' + channel)
  }
  if (
    !Array.isArray(mesh.submeshes) ||
    !mesh.submeshes.length ||
    mesh.submeshes.some(
      (s) =>
        !Array.isArray(s?.triangles) ||
        s.triangles.length % 3 ||
        s.triangles.some((i) => !Number.isInteger(i) || i < 0 || i >= count),
    )
  )
    throw new Error('Invalid triangle indices.')
  return mesh
}

// Validate the compressed stream and every scanline without allocating decoded RGBA textures.
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')
const adam7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const
export function validatePng(bytes: Buffer) {
  if (bytes.length < 57 || !bytes.subarray(0, 8).equals(pngSignature))
    throw new Error('Invalid PNG signature.')
  const chunks: Buffer[] = []
  let palette = false,
    end = false
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    const next = offset + length + 12
    if (next > bytes.length || crc32(bytes.subarray(offset + 4, next - 4)) !== bytes.readUInt32BE(next - 4))
      throw new Error('PNG chunk checksum failed.')
    if (offset === 8 && type !== 'IHDR') throw new Error('Missing PNG header.')
    if (type === 'IHDR') {
      if (offset !== 8 || length !== 13) throw new Error('Invalid PNG header.')
    } else if (type === 'PLTE') {
      if (!length || length > 768 || length % 3 || chunks.length) throw new Error('Invalid PNG palette.')
      palette = true
    } else if (type === 'IDAT') chunks.push(bytes.subarray(offset + 8, next - 4))
    else if (type === 'IEND') {
      if (length || next !== bytes.length) throw new Error('Invalid PNG end chunk.')
      end = true
    } else if (/^[A-Z]/.test(type)) throw new Error('Unsupported critical PNG chunk.')
    offset = next
  }
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20),
    bits = bytes[24]!,
    color = bytes[25]!
  const channels = [1, 0, 3, 1, 2, 0, 4][color]
  const legalBits = color === 3 ? [1, 2, 4, 8] : color === 0 ? [1, 2, 4, 8, 16] : [8, 16]
  if (
    !width ||
    !height ||
    width > 16384 ||
    height > 16384 ||
    width * height > 67108864 ||
    !channels ||
    !legalBits.includes(bits) ||
    bytes[26] ||
    bytes[27] ||
    bytes[28]! > 1 ||
    !end ||
    !chunks.length ||
    (color === 3 && !palette)
  )
    throw new Error('Invalid PNG encoding or size.')
  const passes = bytes[28] ? adam7 : ([[0, 0, 1, 1]] as const)
  const rows: number[] = []
  let expected = 0
  for (const [x, y, dx, dy] of passes) {
    if (x >= width || y >= height) continue
    const stride = 1 + Math.ceil((Math.ceil((width - x) / dx) * channels * bits) / 8)
    for (let n = y; n < height; n += dy) {
      rows.push(expected)
      expected += stride
    }
  }
  const pixels = inflateSync(Buffer.concat(chunks), { maxOutputLength: expected })
  if (pixels.length !== expected || rows.some((offset) => pixels[offset]! > 4))
    throw new Error('Invalid PNG scanline data.')
}

const frameKey = z.object({ time: finite, value: finite.refine((v) => v >= 0 && v <= 1) }).strict()
const transformKey = (value: typeof rotation) => z.object({ time: finite, value }).strict()
const screenTrack = z
  .object({
    name: nonempty,
    nodePath: nonempty,
    texturePath: nonempty,
    blendMode: nonempty,
    localPosition: vector(3),
    localRotation: rotation,
    localScale: scale,
    size: z.array(positive).length(2),
    color: vector(4),
    tilesX: integer.positive(),
    tilesY: integer.positive(),
    sortingOrder: integer,
    duration: positive,
    startDelay: finite.refine((v) => v >= 0),
    lifetime: positive,
    cycles: positive,
    scrollSpeedU: finite,
    scrollSpeedV: finite,
    loop: z.boolean(),
    stepScroll: z.boolean(),
    burstTimes: z.array(finite),
    frameCurve: z.array(frameKey),
  })
  .strict()
const transformTrack = z
  .object({
    nodePath: nonempty,
    partIndex: integer.nonnegative(),
    positionKeys: z.array(transformKey(vector(3))).default([]),
    rotationKeys: z.array(transformKey(rotation)).default([]),
    scaleKeys: z.array(transformKey(vector(3))).default([]),
  })
  .strict()
const animation = z
  .object({
    version: z.literal(1),
    itemId: nonempty,
    sourcePrefab: nonempty,
    status: z.enum(['partial', 'available', 'missing_dependency', 'unsupported']),
    duration: finite,
    fps: finite,
    loop: z.boolean(),
    unsupportedReasons: z.array(z.string()).default([]),
    missingDependencies: z.array(z.string()).default([]),
    screenTracks: z.array(screenTrack).default([]),
    transformTracks: z.array(transformTrack).default([]),
  })
  .strict()

export type FrameKey = z.output<typeof frameKey>
export type TransformKey = { time: number; value: number[] }
export type ScreenSheetTrack = z.output<typeof screenTrack>
export type TransformTrack = z.output<typeof transformTrack>
export type PackAnimationData = z.output<typeof animation>

function checkTimes(values: number[], duration: number) {
  let previous = -1
  for (const n of values) {
    const time = Math.fround(n)
    if (time < 0 || time > Math.fround(duration) || time <= previous)
      throw new Error('Track times must increase within their duration.')
    previous = time
  }
}

export function readAnimation(bytes: Buffer, item: Item): PackAnimationData {
  if (bytes.length > 8 * 1024 * 1024) throw new Error('Animation sidecar exceeds 8 MiB.')
  const data = animation.parse(
    parseStrictJson(decode(bytes), new Set(['version', 'tilesX', 'tilesY', 'sortingOrder', 'partIndex'])),
  )
  if (item.id !== data.itemId || (item.sourcePrefab && item.sourcePrefab !== data.sourcePrefab))
    throw new Error('Animation itemId or sourcePrefab mismatch.')
  if (data.status === 'unsupported' || data.status === 'missing_dependency') return data
  if (data.status === 'available' && (data.unsupportedReasons.length || data.missingDependencies.length))
    throw new Error('Available animation declares omissions.')
  if (
    Math.fround(data.duration) <= 0 ||
    Math.fround(data.fps) <= 0 ||
    !(data.screenTracks.length || data.transformTracks.length)
  )
    throw new Error('No playable animation tracks.')
  for (const track of data.screenTracks) {
    if (track.tilesX * track.tilesY > 2147483647) throw new Error('Atlas too large.')
    checkTimes(track.burstTimes, track.duration)
    checkTimes(
      track.frameCurve.map((key) => key.time),
      1,
    )
  }
  const seen = new Set<number>()
  for (const t of data.transformTracks) {
    if (seen.has(t.partIndex) || t.partIndex >= (item.parts?.length ?? 0))
      throw new Error('Invalid or duplicate animated part.')
    seen.add(t.partIndex)
    if (!(t.positionKeys.length || t.rotationKeys.length || t.scaleKeys.length))
      throw new Error('Empty transform track.')
    for (const keys of [t.positionKeys, t.rotationKeys, t.scaleKeys])
      checkTimes(
        keys.map((key) => key.time),
        data.duration,
      )
  }
  return data
}
