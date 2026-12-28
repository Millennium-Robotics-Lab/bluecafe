import { test, expect, agent, out, capture } from './helpers'
import { writeFileSync } from 'node:fs'

test.use({ deviceScaleFactor: 2.5, viewport: { width: 1110, height: 730 } })
test('bounded HiDPI canvas and a timed agent exercise from empty to saved', async ({ editor: p }) => {
  const canvas = p.getByLabel('3D cafe')
  const ratio = async () => canvas.evaluate((c: HTMLCanvasElement) => c.width / c.clientWidth)
  await expect.poll(ratio).toBeCloseTo(2)
  const before = await agent('inspect')
  const bad = {
    ...before.layout,
    instances: [
      { instanceId: 'broken', furnitureId: 'missing-id', position: { x: 0, y: 0, z: 0 }, quarterTurns: 0 },
    ],
  }
  expect((await agent('import', { layout: bad }, false)).success).toBe(false)
  expect(await agent('inspect')).toEqual(before)
  const start = performance.now()
  const room = { width: 12, depth: 12, grid: 0.6, wallHeight: 4.8 }
  await agent('import', { layout: { version: 1, name: 'Agent exercise', room, instances: [] } })
  for (const furnitureId of ['1', '2']) await agent('place', { furnitureId, x: 0, z: 0 })
  const seat = await agent('place', { furnitureId: '7', x: 0, z: 0 })
  await agent('duplicate', { instanceIds: seat.instanceIds, dx: 1.2, dz: 0 })
  await agent('rotate', { instanceIds: seat.instanceIds })
  await agent('placeOnWall', { furnitureId: '10100', wallId: 'back', along: 4.2, elevation: 2.4 })
  const first = await capture(4, 'agent-exercise', { width: 1280, height: 800 })
  const saved = await agent('save')
  const layout = (await agent('export')).layout
  const cafes = await (await p.request.get('/api/cafes')).json()
  expect(cafes.find((c: { cafeId: string }) => c.cafeId === saved.cafeId).layout).toEqual(layout)
  await agent('import', { layout: before.layout })
  await p.getByRole('button', { name: 'Presets', exact: true }).click()
  await p.getByRole('button', { name: 'Open Agent exercise', exact: true }).click()
  await p.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect.poll(async () => (await agent('inspect')).layout).toEqual(layout)
  const second = await capture(4, 'agent-reopened', { width: 1280, height: 800 })
  expect(second.equals(first)).toBe(true)
  writeFileSync(
    out(4, 'agent-exercise.json'),
    JSON.stringify({ elapsedMs: performance.now() - start, layout }, null, 2),
  )
  await p.screenshot({ path: out(3, 'hidpi.png') })
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  const slider = p.getByRole('slider', { name: 'Pixel ratio limit' })
  await slider.press('Home')
  await expect.poll(ratio).toBeCloseTo(1)
})
