import { expect, test } from './helpers'

test('BlueCafe guide works at narrow widths and opens Presets', async ({ editor }) => {
  const open = editor.getByRole('button', { name: 'BlueCafe guide', exact: true })
  const guide = editor.getByRole('dialog', { name: 'BlueCafe guide' })
  await open.click()
  await expect(guide).toBeVisible()
  await editor.keyboard.press('Escape')
  await expect(guide).toBeHidden()

  await editor.setViewportSize({ width: 390, height: 700 })
  await open.click()
  for (const name of ['Furniture packs', 'Saving and recovery', 'Updates', 'Your first cafe']) {
    await guide.getByRole('button', { name, exact: true }).click()
    await expect(guide).toBeInViewport({ ratio: 0.99 })
    expect(await guide.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await guide.getByRole('button', { name: 'Open Presets', exact: true }).click()
  await expect(guide).toBeHidden()
  await expect(editor.getByRole('heading', { name: 'Presets', exact: true })).toBeVisible()
})

test('desktop setup offers help before a pack or session exists', async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 560 })
  await page.addInitScript(() => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        invoke: async (_command: string, { path }: { path: string }) => {
          if (path === 'settings') return { migrationDeferred: true }
          if (path === 'packs') return { sources: [], catalog: { items: [] } }
          return null
        },
      },
    })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'How do I get started?' }).click()
  const guide = page.getByRole('dialog', { name: 'BlueCafe guide' })
  await expect(guide).toContainText('catalog.json')
  await expect(guide).toBeInViewport({ ratio: 0.99 })
  await guide.getByRole('button', { name: 'Moving from v1' }).click()
  await expect(guide).toContainText('settings.json')
  await guide.getByRole('button', { name: 'Back to setup' }).click()
  await expect(page.getByRole('button', { name: 'Choose prepared folder' })).toBeVisible()
})
