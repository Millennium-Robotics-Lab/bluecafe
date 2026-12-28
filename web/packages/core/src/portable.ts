import { finite, nonempty, requireValid as check, ValidationError } from './model'
import type { Catalog, Layout } from './model'
import { validateGeometry } from './geometry'
import { validateLayout } from './placement'

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * JSON.parse checks the grammar. Scan the original text too, before accepting
 * its output, since duplicate keys and e.g. 3.0 vs 3 disappear during parsing.
 * Avoid a reviver or string allocation per coordinate in large mesh arrays.
 */
export function parseStrictJson(
  text: string,
  integerKeys?: ReadonlySet<string> | ((path: string) => boolean),
): unknown {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new ValidationError('INVALID_JSON', 'Malformed JSON.')
  }
  check(object(value), 'INVALID_JSON', 'Expected a JSON object.')
  const objects: Set<string>[] = []
  let depth = 0,
    integer = false
  const paths = ['']
  let path = ''
  for (let i = 0; i < text.length;) {
    const code = text.charCodeAt(i++)
    if (depth > 64 && code !== 125 && code !== 93 && code > 32 && code !== 44) {
      throw new ValidationError('INVALID_JSON', 'JSON nesting exceeds 64 levels.')
    }
    if (code === 34) {
      const start = i
      let escaped = false
      while (i < text.length) {
        const c = text.charCodeAt(i++)
        if (c === 34) break
        if (c === 92) {
          escaped = true
          i++
        }
      }
      const end = i
      while (text.charCodeAt(i) <= 32) i++
      if (text.charCodeAt(i) === 58) {
        const key: string = escaped ? JSON.parse(text.slice(start - 1, end)) : text.slice(start, end - 1)
        const keys = objects[objects.length - 1]
        if (keys.has(key)) throw new ValidationError('INVALID_JSON', 'Duplicate JSON member: ' + key)
        keys.add(key)
        if (typeof integerKeys === 'function') {
          path = paths[depth - 1] + '.' + key
          integer = integerKeys(path)
        } else integer = integerKeys?.has(key) ?? false
        i++
      }
    } else if (code === 123 || code === 91) {
      if (typeof integerKeys === 'function') {
        if (code === 91) path += '[]'
        paths[depth] = path
      }
      depth++
      if (code === 123) objects.push(new Set())
    } else if (code === 125 || code === 93) {
      depth--
      path = paths[depth - 1]
      if (code === 125) objects.pop()
    } else if (code === 45 || (code >= 48 && code <= 57)) {
      const start = i - 1
      let exponent = false,
        fractional = false
      while (i < text.length) {
        const c = text.charCodeAt(i)
        if (c === 69 || c === 101) exponent = true
        else if (c === 46) fractional = true
        else if ((c < 48 || c > 57) && c !== 43 && c !== 45) break
        i++
      }
      if (
        integer &&
        (fractional ||
          exponent ||
          (i - start >= 10 && (Number(text.slice(start, i)) | 0) !== Number(text.slice(start, i))))
      ) {
        throw new ValidationError('INVALID_JSON', 'Expected a 32-bit integer.')
      }
      if ((exponent || i - start > 308) && !Number.isFinite(Number(text.slice(start, i)))) {
        throw new ValidationError('INVALID_JSON', 'Expected a finite number.')
      }
    }
  }
  return value
}

/** Check the portable format independently of any currently loaded pack. */
export function readLayout(value: unknown, catalog?: Catalog): Layout {
  check(object(value), 'INVALID_LAYOUT', 'Expected a layout object.')
  if (Object.hasOwn(value, 'layout')) {
    check(
      value.version === 1 && typeof value.name === 'string' && object(value.layout),
      'INVALID_CAFE',
      'Unsupported saved-cafe record.',
    )
    check(
      typeof value.cafeId === 'string' && /^[a-f0-9]{32}$/i.test(value.cafeId),
      'INVALID_DOCUMENT_ID',
      'Saved cafes need a local GUID.',
    )
    value = value.layout
  }
  const layout = value as Layout
  check(
    layout.version === 1 || layout.version === 2,
    'UNSUPPORTED_LAYOUT_VERSION',
    'Only layout versions 1 and 2 are supported.',
  )
  check(
    object(layout.room) &&
      Array.isArray(layout.instances) &&
      (layout.name === undefined || typeof layout.name === 'string'),
    'INVALID_LAYOUT',
    'Expected room, name and instances.',
  )
  if (layout.version === 2) {
    check(
      finite(layout.room.centerX) && finite(layout.room.centerZ),
      'INVALID_LAYOUT',
      'Version 2 requires both center coordinates.',
    )
  }
  validateGeometry(layout)
  const ids = new Set<string>()
  for (const i of layout.instances) {
    check(
      i && nonempty(i.instanceId) && nonempty(i.furnitureId) && !ids.has(i.instanceId),
      'INVALID_INSTANCE',
      'Instances need unique nonempty IDs and furniture IDs.',
    )
    ids.add(i.instanceId)
    check(
      i.position &&
        finite(i.position.x) &&
        finite(i.position.y) &&
        finite(i.position.z) &&
        i.position.y >= 0 &&
        i.position.y <= layout.room.wallHeight,
      'INVALID_TRANSFORM',
      'Instance position must be finite with a valid elevation.',
      i.instanceId,
    )
    check(
      (i.wallId === undefined || typeof i.wallId === 'string') &&
        (i.wallAlong === undefined || finite(i.wallAlong)) &&
        (i.wallGridPhase === undefined || finite(i.wallGridPhase)) &&
        (i.legacyWallFootprint === undefined || typeof i.legacyWallFootprint === 'boolean'),
      'INVALID_ATTACHMENT',
      'Invalid wall coordinates or attachment metadata.',
      i.instanceId,
    )
    check(
      Number.isInteger(i.quarterTurns) && i.quarterTurns >= 0 && i.quarterTurns <= 3,
      'INVALID_ROTATION',
      'quarterTurns must be 0, 1, 2 or 3.',
      i.instanceId,
    )
  }
  if (catalog) validateLayout(catalog, layout, true)
  return layout
}
export function parseLayout(text: string, catalog?: Catalog): Layout {
  return readLayout(
    parseStrictJson(
      text,
      (path) =>
        path === '.version' ||
        path === '.layout.version' ||
        path === '.instances[].quarterTurns' ||
        path === '.layout.instances[].quarterTurns',
    ),
    catalog,
  )
}
export function serializeLayout(layout: Layout) {
  return JSON.stringify(readLayout(layout), null, 2)
}
