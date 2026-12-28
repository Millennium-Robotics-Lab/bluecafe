import { test, expect, agent } from './helpers'

test('rug drag previews only the last position per frame and uses the drop coordinates', async ({
  editor: page,
}) => {
  await page.getByRole('searchbox', { name: 'Search furniture' }).fill('12302')
  const rug = page.locator('[data-id="12302"]').first()
  const nativeDrag = await page.evaluateHandle(() => {
    const state = { started: false }
    document.addEventListener('dragstart', () => (state.started = true), {
      once: true,
      capture: true,
    })
    return state
  })
  const canvas = page.getByLabel('3D cafe')
  const bounds = (await canvas.boundingBox())!
  const width = () => canvas.evaluate((c: HTMLCanvasElement) => c.width)
  const fullWidth = await width()
  const clientX = Math.round(bounds.x + bounds.width / 2)
  const clientY = Math.round(bounds.y + bounds.height * 0.62)
  await rug.hover()
  await page.mouse.down()
  await page.mouse.move(clientX - 120, clientY, { steps: 5 })
  expect(await nativeDrag.evaluate((state) => state.started)).toBe(false)
  const footprint = page.locator('.world .overlays polygon')
  await expect(footprint).toBeVisible()

  // Keep moving while the first model loads. A stationary preview can
  // already be back at full resolution by the first poll.
  await expect
    .poll(
      async () => {
        await page.mouse.move(clientX - 120, clientY)
        return width()
      },
      { intervals: [50] },
    )
    .toBeLessThan(fullWidth)
  await expect.poll(width).toBe(fullWidth)

  const updates = await canvas.evaluate(
    async (canvas, { clientX, clientY }) => {
      const polygon = document.querySelector('.world .overlays polygon')!
      let changes = 0
      const observer = new MutationObserver((records) => (changes += records.length))
      observer.observe(polygon, { attributeFilter: ['points'] })
      for (const offset of [-60, 0, 60, 120]) {
        canvas.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 1,
            buttons: 1,
            bubbles: true,
            clientX: clientX + offset,
            clientY,
            cancelable: true,
          }),
        )
        // Allow React to commit each event without yielding to another animation frame.
        await Promise.resolve()
      }
      await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
      observer.disconnect()
      return changes
    },
    { clientX, clientY },
  )
  expect(updates).toBe(1)
  const centerX = async () => {
    const box = (await footprint.boundingBox())!
    return box.x + box.width / 2
  }
  // Allow half-grid snapping.
  expect(Math.abs((await centerX()) - (clientX + 120))).toBeLessThan(20)

  await canvas.evaluate(
    (canvas, { clientX, clientY }) => {
      const init = {
        pointerId: 1,
        clientX,
        clientY,
        bubbles: true,
        cancelable: true,
      }
      canvas.dispatchEvent(
        new PointerEvent('pointermove', {
          ...init,
          buttons: 1,
          clientX: clientX - 120,
        }),
      )
      canvas.dispatchEvent(new PointerEvent('pointerup', init))
    },
    { clientX, clientY },
  )
  await page.mouse.up()
  await expect.poll(width).toBe(fullWidth)
  await expect(page.locator('.world .mini')).toBeVisible()
  expect(Math.abs((await centerX()) - clientX)).toBeLessThan(20)
  expect((await agent('inspect')).layout.instances.at(-1).furnitureId).toBe('12302')
  await agent('undo')
})

test('cabinet drag cancels over the catalog and drops on the floor plan', async ({ editor: page }) => {
  const tile = page.locator('.item[data-id="5"]')
  const count = async () => (await agent('inspect')).layout.instances.length
  const before = await count()
  await tile.hover()
  await page.mouse.down()
  await page.getByLabel('3D cafe').hover()
  await expect(page.locator('.world .overlays polygon')).toBeVisible()
  await tile.hover()
  await page.mouse.up()
  await expect(tile).toHaveAttribute('aria-pressed', 'false')
  expect(await count()).toBe(before)
  await page.getByRole('button', { name: '2D', exact: true }).click()
  await tile.dragTo(page.getByLabel('Floor plan'))
  await expect.poll(count).toBe(before + 1)
  expect((await agent('inspect')).layout.instances.at(-1).furnitureId).toBe('5')
  await agent('undo')
})
