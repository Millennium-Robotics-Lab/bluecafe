import { test, expect, agent, out } from './helpers'
import { cpus, platform, arch } from 'node:os'
import { writeFileSync } from 'node:fs'

// Measure the browser renderer separately from desktop GPU acceptance.
// Input latency includes two animation frame boundaries to allow React and WebGL to draw.
test('record 1080p orbit and warm interaction timings', async ({ editor: page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  const canvas = page.getByLabel('3D cafe')
  const info = await canvas.evaluate((c: HTMLCanvasElement) => {
    const gl = c.getContext('webgl2')!,
      ext = gl.getExtension('WEBGL_debug_renderer_info')
    return {
      renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unavailable',
      agent: navigator.userAgent,
    }
  })
  if (process.env.BLUECAFE_TEST_VULKAN === '1') {
    expect(info.renderer).toMatch(/Vulkan/i)
    expect(info.renderer).not.toMatch(/SwiftShader|llvmpipe|lavapipe|software/i)
  }
  const fixtures = []
  for (const id of ['normal', 'abydos', 'momo']) {
    const layout = await (await page.request.get('/api/examples/' + (id === 'normal' ? 'momo' : id))).json()
    if (id === 'normal') layout.instances = layout.instances.slice(0, 12)
    const start = Date.now()
    await agent('import', { layout: { ...layout, name: 'Timing ' + id } })
    await expect.poll(async () => (await agent('status')).rendering).toBe(false)
    const mountMs = Date.now() - start
    await page.getByRole('button', { name: 'Snapshot', exact: true }).click()
    await expect
      .poll(() => canvas.evaluate((c: HTMLCanvasElement) => [c.width, c.height]))
      .toEqual([1920, 1080])
    await page.mouse.move(960, 540)
    await page.mouse.down({ button: 'middle' })
    const result = await canvas.evaluate(async (c) => {
      const times: number[] = []
      for (let i = 0; i < 36; i++) {
        const now = await new Promise<number>((r) => requestAnimationFrame(r))
        if (i >= 5) times.push(now)
        c.dispatchEvent(
          new PointerEvent('pointermove', {
            clientX: 960 + (i + 1) * 3,
            clientY: 540,
            buttons: 4,
            bubbles: true,
          }),
        )
      }
      return {
        intervalsMs: times.slice(1).map((t, i) => +(t - times[i]).toFixed(2)),
        fps: 30000 / (times[30] - times[0]),
      }
    })
    await page.mouse.up({ button: 'middle' })
    await page.keyboard.press('Escape')
    await agent('save')
    fixtures.push({
      id,
      instances: layout.instances.length,
      mountMs,
      ...result,
    })
  }
  const input = page.getByRole('searchbox', { name: 'Search furniture' })
  const filter = await input.evaluate(async (field: HTMLInputElement) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    const samples: number[] = []
    for (let i = 0; i < 25; i++) {
      const start = performance.now()
      setter.call(field, ['chair', 'table', 'momo', 'wall', '7'][i % 5])
      field.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      if (i >= 5) samples.push(performance.now() - start)
    }
    return samples
  })
  await page.locator('[data-id="7"]').first().click()
  const preview = await canvas.evaluate(async (c) => {
    const { left, top, width, height } = c.getBoundingClientRect()
    const samples: number[] = []
    for (let i = 0; i < 25; i++) {
      const start = performance.now()
      c.dispatchEvent(
        new PointerEvent('pointermove', {
          clientX: left + width * 0.45 + (i % 5) * 30,
          clientY: top + height * 0.55,
          bubbles: true,
        }),
      )
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      if (i >= 5) samples.push(performance.now() - start)
    }
    return samples
  })
  await expect(page.locator('.overlays text').first()).toBeVisible()
  await page.keyboard.press('Escape')
  const p95 = (s: number[]) => s.toSorted((a, b) => a - b)[Math.ceil(s.length * 0.95) - 1]
  const measurements = {
    date: new Date(),
    host: [platform(), arch(), cpus()[0].model],
    ...info,
    viewport: [1920, 1080],
    fingerprint: (await agent('status')).fingerprint,
    fixtures,
    filterP95: p95(filter),
    previewP95: p95(preview),
    filter,
    preview,
  }
  writeFileSync(out(4, 'performance.json'), JSON.stringify(measurements, null, 2))
})
