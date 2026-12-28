import { test as base, expect, type Page } from '@playwright/test'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'

export const out = (phase: number, name: string) => {
  const dir = resolve('../evidence/web-rewrite-phase' + phase)
  mkdirSync(dir, { recursive: true })
  return join(dir, name)
}
export async function agent(op: string, params: Record<string, unknown> = {}, assert = true) {
  const { port, token } = JSON.parse(
    readFileSync(join(process.env.BLUECAFE_DATA_DIR!, 'agent.json'), 'utf8'),
  )
  const res = await fetch('http://127.0.0.1:' + port + '/command', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token },
    body: JSON.stringify({ op, ...params }),
  })
  const result = await res.json()
  if (assert) expect(result.success, op + ' ' + result.code + ' ' + result.message).toBe(true)
  return result
}
export async function capture(phase: number, name: string, params: Record<string, unknown> = {}) {
  const { png, diagnostics } = await agent('capture', params)
  const bytes = Buffer.from(png, 'base64')
  expect(bytes.length).toBeGreaterThan(10000)
  writeFileSync(out(phase, name + '.png'), bytes)
  console.log(name, bytes.length, diagnostics)
  expect(diagnostics.filter((d: string) => !d.includes('ANIMATION_PARTIAL'))).toEqual([])
  return bytes
}
export const test = base.extend<{ editor: Page }>({
  editor: async ({ page }, use) => {
    const errors: string[] = []
    page.setDefaultTimeout(9000)
    page.on('pageerror', (e) => {
      errors.push(e.message)
      console.log(e.message)
    })
    page.on('console', (m) => {
      if (m.type() === 'error' || /GL_INVALID|WebGL:/.test(m.text())) {
        console.log(m.text().slice(0, 800))
        errors.push(m.text().slice(0, 800))
      }
    })
    await page.goto('/')
    await expect(page.locator('canvas').first()).toBeAttached({ timeout: 45000 })
    await expect.poll(async () => (await agent('status', {}, false)).success).toBe(true)
    await expect.poll(async () => (await agent('status')).rendering).toBe(false)
    await use(page)
    expect(errors).toEqual([])
  },
})
export { expect }
