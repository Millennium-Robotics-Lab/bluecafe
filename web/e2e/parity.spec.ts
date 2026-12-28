import { test, expect, agent, capture, out } from './helpers'
import { readFileSync, writeFileSync } from 'node:fs'
const source = (name: string) =>
  JSON.parse(readFileSync('../evidence/0.2.0-2026-12-26/' + name + '.layout.json', 'utf8'))
test('Unity fixtures, original materials and portals', async ({ editor }) => {
  const proof = await agent('status')
  expect(proof.count).toBe(1118)
  writeFileSync(out(0, 'status.json'), JSON.stringify(proof))
  const starter = {
    version: 1,
    name: 'Starter capture',
    room: { width: 12, depth: 12, grid: 0.6, wallHeight: 4.8 },
    instances: ['1', '2'].map((furnitureId) => ({
      instanceId: 'fixture-' + furnitureId,
      furnitureId,
      position: { x: 0, y: 0, z: 0 },
      quarterTurns: 0,
    })),
  }
  await agent('import', { layout: starter })
  await capture(0, 'starter')
  await agent('save')
  for (const id of ['ship', 'momo', 'abydos', 'library']) {
    const layout = await (await editor.request.get('/api/examples/' + id)).json()
    await agent('example', { id })
    expect((await agent('export')).layout).toEqual(layout)
    await capture(2, id)
    await capture(2, id + '-calibrated', { width: 1280, height: 960 })
    await agent('save')
  }
  await agent('import', { layout: source('v1-monochrome') })
  await agent('placeOnWall', { furnitureId: '10100', wallId: 'back', along: 4.2, elevation: 2.4 })
  for (let n = 1; n <= 6; n++)
    await agent('setExtent', {
      centerX: -0.15 * n,
      centerZ: -0.15 * n,
      extentWidth: 8.4 + 0.3 * n,
      extentDepth: 7.2 + 0.3 * n,
    })
  await agent('setExtent', { centerX: -0.3, centerZ: -0.3, extentWidth: 9, extentDepth: 7.8 })
  await capture(2, 'skirt')
  await capture(2, 'skirt-linear', { linear: true })
  await agent('setWallHeight', { wallHeight: 6 })
  expect((await agent('setWallHeight', { wallHeight: 1.2 }, false)).code).toBe('DECORATION_ABOVE_WALL')
  await capture(2, 'tall')
  await capture(2, 'tall-linear', { linear: true })
  await agent('save')
  await agent('import', { layout: source('odyssey-room') })
  await agent('placeOnWall', { furnitureId: '26305', wallId: 'left', along: 4.8, elevation: 2.4 })
  await agent('placeOnWall', { furnitureId: '26306', wallId: 'back', along: 6, elevation: 2.4 })
  for (const [id, x, z] of [
    ['26207', -1.2, -1.2],
    ['26211', 1.8, 0],
    ['26304', 1.8, -2.4],
  ])
    await agent('place', { furnitureId: id, x, z })
  const base = await agent('place', { furnitureId: '12100', x: -2.4, z: 2.4 })
  const top = await agent('place', { furnitureId: '10108', x: -2.4, z: 2.4 })
  await agent('stackAbove', { instanceId: top.instanceIds[0], supportId: base.instanceIds[0] })
  await capture(2, 'odyssey')
  await capture(2, 'odyssey-linear', { linear: true })
  await agent('save')
  writeFileSync(out(1, 'stacked.layout.json'), JSON.stringify((await agent('export')).layout, null, 2))
})
