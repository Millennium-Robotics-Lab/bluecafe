import { readFileSync, existsSync } from 'node:fs'
import { expect, test } from 'vitest'
import {
  Session,
  emptyLayout,
  parseLayout,
  parseStrictJson,
  readLayout,
  serializeLayout,
  validateLayout,
  wallPosition,
  type Catalog,
  type Layout,
} from '../index'

function portable(version = 1): Layout {
  const layout = emptyLayout('My original cafe')
  layout.version = version
  layout.instances.push({
    instanceId: 'original-instance-id',
    furnitureId: '1095',
    position: { x: 1.2, y: 0.306909, z: -1.8 },
    quarterTurns: 3,
  })
  return layout
}

test.each([1, 2])('layout v%i round-trips all present wire fields without inserting defaults', (version) => {
  const original = portable(version)
  original.room.wallHeight = version === 1 ? 0.35 : 1001
  if (version === 1) {
    delete original.room.centerX
    delete original.room.centerZ
    delete original.areas
    delete original.openings
  } else {
    original.room.centerX = 2
    original.room.centerZ = 1
    original.instances.push({
      instanceId: 'screen',
      furnitureId: '102',
      wallId: 'left',
      wallAlong: 4.5,
      wallGridPhase: 0.3,
      position: wallPosition(original.room, 'left', 4.5, 2.4),
      legacyWallFootprint: false,
      quarterTurns: 0,
    })
    original.areas = [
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
    original.openings = [{ id: 'door', wallId: 'back', along: 2, width: 1, bottom: 0, height: 2 }]
  }
  const json = serializeLayout(original)
  expect(parseLayout(json)).toStrictEqual(original)
  expect(serializeLayout(parseLayout(json))).toBe(json)
  for (const field of ['cafeId', 'packRoot', 'revision']) expect(json).not.toContain(field)
  const envelope = { version: 1, cafeId: 'a'.repeat(32), name: 'Saved', layout: original }
  expect(parseLayout(JSON.stringify(envelope))).toStrictEqual(original)
  expect(() => readLayout({ ...envelope, cafeId: '../' })).toThrow()
  expect(() => readLayout({ ...envelope, version: 2 })).toThrow()
})
test('layout versions, rotations, geometry and attachment types stay strict', () => {
  const original = portable(2)
  original.instances[0].wallGridPhase = 0
  const json = JSON.stringify(original)
  for (const bad of [
    json.replace('"centerX":0,', ''),
    json.replace('"version":2', '"version":2.0'),
    json.replace('"quarterTurns":3', '"quarterTurns":3.0'),
    json.replace('"quarterTurns":3', '"quarterTurns":0.5'),
    json.replace('"quarterTurns":3', '"quarterTurns":"3"'),
    json.replace('"x":1.2', '"missing":1.2'),
    json.replace('"areas":[]', '"areas":null'),
    json.replace('"openings":[]', '"openings":[{}]'),
    json.replace('"wallHeight":4.8', '"wallHeight":1e50'),
    json.replace('"grid":0.6', '"grid":1e-99'),
    ...['"0.3"', '1e50', 'null', 'NaN'].map((v) => json.replace('"wallGridPhase":0', '"wallGridPhase":' + v)),
  ])
    expect(() => parseLayout(bad), bad).toThrow()
  original.instances[0].wallGridPhase = Infinity
  expect(() => serializeLayout(original)).toThrow()
})
test('model extension metadata does not inherit layout field constraints', () => {
  const layout = portable()
  Object.assign(layout.instances[0], { observations: [{ position: 7, instanceId: 123, quarterTurns: 0.5 }] })
  expect(parseLayout(JSON.stringify(layout))).toStrictEqual(layout)
})
test('strict JSON detects duplicate escaped members, nesting, overflow and integer spelling', () => {
  const integer = new Set(['triangles'])
  for (const json of [
    '{"item":{"id":1,"id":2}}',
    '{"x":"a","\\u0078":"b"}',
    '{"x": [1e999]}',
    '{"x": NaN}',
    '{"x": "' + 'broken',
    '[]',
    'null',
    '{"x": ' + '['.repeat(64) + '1' + ']'.repeat(64) + '}',
    '{"triangles":[1.0]}',
    '{"triangles":[1e2]}',
    '{"triangles":[2147483648]}',
  ])
    expect(() => parseStrictJson(json, integer), json).toThrow()
  const expected = {
    text: 'quotes " {}, : [ ]',
    triangles: [-2147483648, 2147483647],
    x: [1.25, 0.5],
    nested: [{ id: 1 }, { id: 2 }],
  }
  expect(parseStrictJson(JSON.stringify(expected), integer)).toEqual(expected)
})

const content = new URL('../../../../../Assets/BlueCafe/Content/catalog.json', import.meta.url)
const examples = new URL('../../../../../Assets/BlueCafe/App/Resources/Examples/', import.meta.url)
const real = !process.env.BLUECAFE_PORTABLE && existsSync(content)
let catalog: Catalog
test.skipIf(!real).each([
  ['abydos', 2, 76],
  ['library', 2, 55],
  ['momo', 2, 54],
  ['ship', 1, 53],
] as const)(
  'canonical pack validates and reopens %s without any layout data differences',
  (name, version, count) => {
    catalog ??= parseStrictJson(readFileSync(content, 'utf8')) as Catalog
    expect(catalog.items).toHaveLength(1118)
    const text = readFileSync(new URL(name + '.json', examples), 'utf8')
    const expected = JSON.parse(text)
    const layout = parseLayout(text, catalog)
    expect(layout.version).toBe(version)
    expect(layout.instances).toHaveLength(count)
    validateLayout(catalog, layout, true)
    const session = new Session(catalog, layout)
    expect(session.layout).toStrictEqual(expected)
    expect(session.isDirty).toBe(false)
    if (version === 2) {
      const { centerX = 0, centerZ = 0, width, depth } = layout.room
      expect(session.setExtent(centerX, centerZ, width, depth).code).toBe('NO_CHANGE')
      expect(session.revision).toBe(0)
      expect(session.layout).toStrictEqual(expected)
    }
    expect(session.replace(parseLayout(serializeLayout(session.layout), catalog)).code).toBe('NO_CHANGE')
    expect(JSON.stringify(session.layout)).toBe(JSON.stringify(expected))
    const copy = session.layout
    copy.name += ' (copy)'
    expect(session.replace(copy).success).toBe(true)
    expect(session.undo().success).toBe(true)
    expect(session.layout).toStrictEqual(expected)
  },
)
