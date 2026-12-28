import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseStrictJson } from '@bluecafe/core'

export class PackError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message)
  }
}
export const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
export const guid = () => randomUUID().replaceAll('-', '')
export const describe = (error: unknown) => (error instanceof Error ? error.message : String(error))
export const decode = (bytes: Buffer) => new TextDecoder('utf-8', { fatal: true }).decode(bytes)
export const parseFile = (path: string) =>
  parseStrictJson(
    decode(readFileSync(path)),
    (key) =>
      key === '.version' ||
      key === '.layout.version' ||
      key === '.instances[].quarterTurns' ||
      key === '.layout.instances[].quarterTurns',
  )
export const LEGACY_PREFIX = 'Assets/BlueCafe/Content/'

export function normalizeRoots(roots: string[]) {
  const unique = new Map<string, string>()
  for (const root of roots) {
    if (typeof root !== 'string' || !root.trim() || root.includes('\0'))
      throw new PackError('PACK_NOT_FOUND', 'Choose a prepared pack folder.')
    const full = resolve(root)
    const key = process.platform === 'win32' ? full.toUpperCase() : full
    if (!unique.has(key)) unique.set(key, full)
  }
  return [...unique.values()]
}

export function normalizePath(value: string) {
  const path = value.startsWith(LEGACY_PREFIX) ? value.slice(LEGACY_PREFIX.length) : value
  if (!path.trim() || /[\\:\0]/.test(path) || path.split('/').some((p) => !p || p === '.' || p === '..'))
    throw new PackError('UNSAFE_PACK_PATH', 'Expected a relative file inside the prepared pack: ' + path)
  return path
}

// Check even broken links, including all ancestors of a configured root.
export function rejectLinks(path: string) {
  let current = resolve(path)
  for (;;) {
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new PackError('UNSAFE_PACK_PATH', 'Rejected symbolic link: ' + current)
    const parent = dirname(current)
    if (parent === current) return
    current = parent
  }
}

export function protectRoots(roots: string[], target: string) {
  rejectLinks(target)
  for (const root of roots) {
    const path = relative(root, target)
    if (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep))
      throw new PackError('UNSAFE_PACK_PATH', 'Application data cannot be written inside a pack.')
  }
}

export function resolveAsset(root: string, path: string) {
  const target = join(root, normalizePath(path))
  rejectLinks(target)
  return target
}

export function readAsset(root: string, path: string, limit = Infinity) {
  const absolute = resolveAsset(root, path)
  const fd = openSync(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new PackError('UNSAFE_PACK_PATH', 'Expected a regular file: ' + path)
    if (stat.size > limit) throw new PackError('RESOURCE_LIMIT', 'File exceeds size limit: ' + path)
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

// Same-directory rename ensures readers never observe a partially written record.
export function atomicWrite(path: string, value: string | Buffer) {
  rejectLinks(path)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = path + '.' + guid() + '.tmp'
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, value)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}
