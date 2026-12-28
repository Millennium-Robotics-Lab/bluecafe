import { test, expect } from './helpers'

test('theme logos, wall controls and folder action remain readable', async ({ editor: p }) => {
  const button = (name: string) => p.getByRole('button', { name, exact: true })
  await button('Catalog filters').click()
  const theme = p.getByLabel('Theme', { exact: true })
  await theme.click()
  const abydos = theme.getByRole('option', { name: 'Abydos Classroom Set' })
  await expect(abydos).toBeVisible()
  expect(await abydos.evaluate((el) => getComputedStyle(el, '::after').maskImage)).toContain(
    '/api/schools/abydos.webp',
  )
  const logo = await p.request.get('/api/schools/abydos.webp')
  if (logo.status() === 200) {
    expect(logo.headers()['content-type']).toBe('image/webp')
    await p.evaluate(async () => {
      const img = new Image()
      img.src = '/api/schools/abydos.webp'
      await img.decode()
    })
  } else {
    expect(logo.status()).toBe(204)
  }
  await p.screenshot({ path: test.info().outputPath('cafe-themes.png') })
  await abydos.click()
  await expect(theme).toHaveValue('Abydos Classroom Set')
  await p.keyboard.press('Escape')
  await button('Rooms').click()
  for (const side of ['left', 'back', 'right', 'front']) {
    const wall = button('Focus ' + side + ' wall')
    const padding = await wall.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return el.clientWidth - range.getBoundingClientRect().width
    })
    expect(padding).toBeGreaterThanOrEqual(16)
  }
  await button('Focus left wall')
    .locator('..')
    .screenshot({ path: test.info().outputPath('cafe-walls.png') })
  await button('Assets').click()
  await button('Verify files').click()
  const apply = button('Apply folders')
  await expect(apply).toBeEnabled({ timeout: 45000 })
  await expect(apply).toHaveCSS('background-color', 'rgb(245, 245, 249)')
  await expect(apply).toHaveCSS('color', 'rgb(34, 34, 42)')
  await apply.hover()
  await expect(apply).toHaveCSS('background-color', 'rgb(222, 223, 254)')
  await expect(apply).toHaveCSS('color', 'rgb(22, 22, 32)')
  await apply.screenshot({ path: test.info().outputPath('cafe-apply.png') })
})
