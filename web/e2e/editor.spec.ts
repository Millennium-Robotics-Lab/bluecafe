import { test, expect, agent, out } from './helpers'
import { writeFileSync } from 'node:fs'

test('edit furniture with pointer input, preserve camera and reopen saved cafe', async ({
  editor: page,
}) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const search = page.getByRole('searchbox', { name: 'Search furniture' })
  const canvas = page.getByLabel('3D cafe')
  const bounds = (await canvas.boundingBox())!
  const x = bounds.x + bounds.width / 2,
    y = bounds.y + bounds.height * 0.62
  const shot = async (name: string) => {
    await page.waitForTimeout(250)
    await page.screenshot({ path: out(3, name + '.png') })
  }
  const choose = async (id: string, drag = false) => {
    await search.fill(id)
    const item = page.locator('[data-id="' + id + '"]').first()
    await expect(item).toBeVisible()
    if (drag)
      await item.dragTo(canvas, { targetPosition: { x: bounds.width * 0.5, y: bounds.height * 0.62 } })
    else await item.click()
  }
  const instances = async () => (await agent('inspect')).layout.instances
  await shot('starter')
  await page.getByLabel('Cafe name', { exact: true }).fill('Pointer test')
  await page.keyboard.press('Enter')
  await choose('12100')
  await page.mouse.move(x, y)
  await shot('placing')
  await page.mouse.click(x, y)
  await expect.poll(async () => (await instances()).length).toBe(3)
  await shot('inspector')
  await button('+90°').click()
  expect((await instances())[2].quarterTurns).toBe(1)
  await button('Undo').click()
  expect((await instances())[2].quarterTurns).toBe(0)
  await button('Redo').click()
  await choose('10108', true)
  await expect.poll(async () => (await instances()).length).toBe(4)
  const base = (await instances())[2]
  await page.getByLabel('Stack above').selectOption(base.instanceId)
  expect((await instances())[3].position.y).toBeGreaterThan(0)
  await shot('stacked')
  await button('Top-down view').click()
  const cam = (await agent('status')).camera
  const scale = (bounds.height * cam.zoom) / (2 * cam.top)
  const cx = x + (base.position.x - cam.position[0]) * scale,
    cy = bounds.y + bounds.height * 0.5 + (-base.position.z - cam.position[2]) * scale
  await page.mouse.click(cx, cy)
  await expect(page.getByLabel('Furniture inspector')).toContainText('12100')
  await page.mouse.click(cx, cy)
  await expect(page.getByLabel('Furniture inspector')).toContainText('10108')
  await button('Top-down view').click()
  await page.getByLabel('X', { exact: true }).fill('2.4')
  await page.keyboard.press('Enter')
  expect((await instances())[3].position.x).toBeCloseTo(2.4)
  const original = (await instances())[3]
  const drag = async (name: string, dx: number) => {
    await button(name + ' tool').click()
    await page.mouse.move(x, y + 100)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + 100, { steps: 4 })
    await shot(name.toLowerCase() + '-preview')
    await page.mouse.up()
  }
  await drag('Move', 76)
  expect((await instances())[3].position).not.toEqual(original.position)
  await button('Undo').click()
  expect((await instances())[3]).toEqual(original)
  await drag('Rotate', 50)
  expect((await instances())[3].quarterTurns).toEqual((original.quarterTurns + 1) % 4)
  await button('Undo').click()
  await page.keyboard.press('Control+d')
  expect((await instances()).length).toEqual(5)
  await page.keyboard.press('Delete')
  expect((await instances()).length).toEqual(4)
  await page.keyboard.press('Escape')
  await page.mouse.move(x, y)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(x + 30, y + 20, { steps: 4 })
  await page.mouse.up({ button: 'right' })
  await page.mouse.wheel(0, -80)
  await page.waitForTimeout(150)
  const before = (await agent('status')).camera
  await choose('10100')
  await page.mouse.move(x + 95, y - 240)
  await shot('wall-preview')
  await page.mouse.click(x + 95, y - 240)
  await expect.poll(async () => (await instances()).length).toBe(5)
  expect((await instances())[4].wallId).toBe('back')
  expect((await agent('status')).camera).toEqual(before)
  await page.keyboard.press('Escape')
  await button('Box select tool').click()
  await page.mouse.move(x + 40, y - 170)
  await page.mouse.down()
  await page.mouse.move(x + 45, y + 180, { steps: 5 })
  await shot('box')
  await page.mouse.up()
  await expect(page.getByText(/\d+ selected/)).toBeVisible()
  await button('Save cafe').click()
  await expect.poll(async () => (await agent('status')).dirty).toBe(false)
  const saved = (await agent('export')).layout
  await page.reload()
  await expect.poll(async () => (await agent('status', {}, false)).success).toBe(true)
  await expect(page.getByLabel('Cafe name', { exact: true })).toHaveValue('Pointer test')
  expect((await agent('export')).layout).toEqual(saved)
  writeFileSync(out(3, 'reopened.layout.json'), JSON.stringify(saved, null, 2))
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.mouse.click(15, 180)
  await expect(page.getByRole('dialog')).toBeHidden()
})
