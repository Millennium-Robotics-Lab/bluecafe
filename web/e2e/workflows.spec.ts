import { resolve } from 'node:path'
import { writeFileSync } from 'node:fs'
import { test, expect, agent, capture, out } from './helpers'
import type { Page } from '@playwright/test'

const base = (name: string) => ({
  name,
  version: 1,
  room: { width: 12, depth: 12, grid: 0.6, wallHeight: 4.8 },
  instances: ['1', '2'].map((furnitureId) => ({
    instanceId: 'style-' + furnitureId,
    furnitureId,
    position: { x: 0, y: 0, z: 0 },
    quarterTurns: 0,
  })),
})
const shot = async (page: Page, name: string) => {
  await page.waitForTimeout(300)
  await page.screenshot({ path: out(4, name + '.png') })
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const state = async () => (await agent('inspect')).layout

test('Rooms pointer edits with live split, members, wall height and openings', async ({ editor: p }) => {
  const click = (name: string) => button(p, name).click()
  await agent('import', { layout: base('Rooms exercise') })
  await agent('place', { furnitureId: '7', x: 0, z: 0 })
  await click('Rooms')
  const plan = p.getByLabel('Floor plan')
  const corner = plan.locator('[data-kind=extent]').first()
  const b = (await corner.boundingBox())!
  await p.mouse.move(b.x + 6, b.y + 6)
  await p.mouse.down()
  await p.mouse.move(b.x - 25, b.y + 32, { steps: 6 })
  await shot(p, 'extent-preview')
  await p.mouse.up()
  expect((await state()).room.width).toBeGreaterThan(12)
  await click('Undo')
  const bounds = (await plan.boundingBox())!
  const x = bounds.x + bounds.width / 2,
    y = bounds.y + bounds.height / 2
  await click('Draw area')
  for (const [dx, dy] of [
    [-148, -142],
    [102, -142],
    [102, 48],
    [0, 136],
    [-148, 136],
  ])
    await p.mouse.click(x + dx, y + dy)
  await click('Finish area')
  expect((await state()).areas[0].vertices.length).toBe(5)
  await p.getByLabel('Flooring', { exact: true }).selectOption('12209')
  await p.getByRole('switch', { name: 'Move furniture with area' }).click()
  await p.mouse.move(x - 90, y - 70)
  await p.mouse.down()
  await p.mouse.move(x - 32, y - 65, { steps: 5 })
  await shot(p, 'moving-area')
  await p.mouse.up()
  expect((await state()).instances[2].position.x).toBeGreaterThan(0)
  await click('Undo')
  expect((await state()).instances[2].position.x).toBe(0)
  await click('Redo')
  const vertex = plan.locator('[data-kind=vertex]').nth(2)
  const v = (await vertex.boundingBox())!
  const old = (await state()).areas[0].vertices[2].x
  await p.mouse.move(v.x + 6, v.y + 6)
  await p.mouse.down()
  await p.mouse.move(v.x + 40, v.y + 10, { steps: 3 })
  await p.mouse.up()
  expect((await state()).areas[0].vertices[2].x).not.toBe(old)
  await click('Close inspector')
  await click('Add opening')
  await p.getByLabel('Wall height', { exact: true }).fill('1.2')
  await p.keyboard.press('Enter')
  expect((await state()).room.wallHeight).toBe(4.8)
  await shot(p, 'blocked-wall')
  await p.getByLabel('Wall height', { exact: true }).fill('6')
  await p.keyboard.press('Enter')
  await click('Close inspector')
  expect((await state()).room.wallHeight).toBe(6)
  await agent('save')
  await shot(p, 'rooms')
  await capture(4, 'polygon')
  await click('2D')
  await p.mouse.move(x, y)
  await p.mouse.wheel(0, -100)
  await shot(p, 'plan')
})
test('read-only examples, Studio, snapshot, walkthrough and typed deletion', async ({ editor: p }) => {
  const click = (name: string) => button(p, name).click()
  await click('Presets')
  await p.getByRole('tab', { name: 'Examples' }).click()
  await expect(p.locator('.preset img')).toHaveCount(4, { timeout: 40000 })
  await shot(p, 'examples')
  await p.locator('.preset').nth(3).click()
  await expect.poll(async () => (await state()).name).toContain('Ship')
  await expect.poll(async () => (await agent('status')).rendering).toBe(false)
  await shot(p, 'ship-editor')
  await click('Display')
  await p.getByRole('menuitem', { name: /Render mode/ }).hover()
  await expect(p.getByRole('menuitem', { name: 'Studio' })).toBeVisible()
  await shot(p, 'display')
  await p.getByRole('menuitem', { name: 'Studio' }).click()
  await shot(p, 'studio')
  await capture(4, 'studio-ship')
  await click('Snapshot')
  await shot(p, 'snapshot')
  const download = p.waitForEvent('download', { timeout: 10000 })
  await click('Take snapshot')
  await (await download).saveAs(out(4, 'download.png'))
  await p.keyboard.press('Escape')
  await click('Walkthrough')
  const old = (await agent('status')).camera.position
  await p.keyboard.down('w')
  await p.waitForTimeout(600)
  await p.keyboard.up('w')
  expect((await agent('status')).camera.position).not.toEqual(old)
  await shot(p, 'walkthrough')
  await p.keyboard.press('Escape')
  await p.getByLabel('Cafe name', { exact: true }).fill('Delete exercise')
  await p.keyboard.press('Enter')
  const saved = await agent('save')
  await click('Presets')
  await click('Actions for Delete exercise')
  await p.getByRole('menuitem', { name: 'Delete cafe' }).click()
  await p.getByLabel('Cafe name confirmation').fill('Wrong')
  await expect(button(p, 'Delete')).toBeDisabled()
  await shot(p, 'delete-confirm')
  await click('Cancel')
  await click('Actions for Delete exercise')
  await p.getByRole('menuitem', { name: 'Delete cafe' }).click()
  await p.getByLabel('Cafe name confirmation').fill('Delete exercise')
  await click('Delete')
  await expect(p.getByRole('dialog')).toBeHidden()
  await expect(button(p, 'Actions for Delete exercise')).toHaveCount(0)
  expect((await agent('status')).dirty).toBe(true)
  expect((await agent('save')).cafeId).not.toBe(saved.cafeId)
})
test('stage a second local pack, adopt and sample original motion', async ({ editor: p }) => {
  const click = (name: string) => button(p, name).click()
  await agent('import', { layout: base('Animation exercise') })
  await click('Assets')
  await click('Add folder')
  await p.getByLabel('Pack folder 2').fill(resolve('../.cache/sync-anim-test/final'))
  const fingerprint = (await agent('status')).fingerprint
  await click('Verify files')
  await expect(button(p, 'Apply folders')).toBeVisible({ timeout: 45000 })
  expect((await agent('status')).fingerprint).toBe(fingerprint)
  await shot(p, 'packs')
  await click('Apply folders')
  await expect(p.getByText('Folders applied.')).toBeVisible({ timeout: 45000 })
  expect((await agent('status')).fingerprint).not.toBe(fingerprint)
  await click('Furnish')
  await click('Pause animations')
  await click('Catalog filters')
  await p.getByLabel('Availability', { exact: true }).selectOption('Animated')
  await p.keyboard.press('Escape')
  await expect(p.locator('[data-id="207307"] .badge')).toBeAttached()
  await shot(p, 'animated-filter')
  const machine = await agent('place', { furnitureId: '207307', x: 0, z: 0 })
  const s0 = await capture(4, 'machine-0', { captureTime: 0 })
  const s3 = await capture(4, 'machine-3', { captureTime: 3 })
  expect(s0.equals(s3)).toBe(false)
  await agent('delete', { instanceIds: machine.instanceIds })
  await agent('placeOnWall', { furnitureId: '26305', wallId: 'left', along: 6, elevation: 2.4 })
  const j0 = await capture(4, 'jellyfish-0', { captureTime: 0 })
  const j3 = await capture(4, 'jellyfish-3', { captureTime: 3 })
  expect(j0.equals(j3)).toBe(false)
  await agent('place', { furnitureId: '207307', x: 0, z: 0 })
  await agent('save')
  const before = await agent('status')
  await click('Play animations')
  for (const captureTime of [0, 3, 5])
    await capture(4, 'animation-' + captureTime, { captureTime, linear: true })
  const time3 = await capture(4, 'animation-repeat', { captureTime: 3 })
  expect((await capture(4, 'animation-repeat-2', { captureTime: 3 })).equals(time3)).toBe(true)
  const after = await agent('status')
  expect(after.revision).toBe(before.revision)
  expect(after.dirty).toBe(false)
  writeFileSync(out(4, 'animation.json'), JSON.stringify({ before, after }, null, 2))
})
