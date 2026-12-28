import { afterEach, expect, it, vi } from 'vitest'
import type { Item } from '@bluecafe/core'

const invoke = vi.fn()
const isTauri = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri }))
const item = { ownerSourceId: 'pack 1' } as Item

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
  vi.resetAllMocks()
})

it('uses native commands for startup and propagates native failures without HTTP fallback', async () => {
  isTauri.mockReturnValue(true)
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const { api } = await import('./transport')
  const data = { layout: { name: 'Test' } }
  invoke.mockResolvedValueOnce(data).mockRejectedValueOnce('Unavailable')
  await expect(api('startup', 'GET', data)).resolves.toEqual(data)
  expect(invoke).toHaveBeenCalledWith('editor_request', { path: 'startup', method: 'GET', data })
  await expect(api('packs')).rejects.toThrow('Unavailable')
  expect(fetch).not.toHaveBeenCalled()
})

it.each([
  [true, 'localhost', 'bluecafe-pack://localhost'],
  [true, 'tauri.localhost', 'http://bluecafe-pack.localhost'],
  [false, '127.0.0.1', '/api/pack'],
] as const)('serves only source-relative resource URLs on %s %s', async (desktop, hostname, base) => {
  isTauri.mockReturnValue(desktop)
  vi.stubGlobal('location', { hostname, protocol: 'http:' })
  const { fileUrl } = await import('./transport')
  const prefix = desktop ? '/pack%201/' : '/pack%201/file/'
  expect(fileUrl(item, 'Assets/BlueCafe/Content/Textures/椅子 #1.png')).toBe(
    base + prefix + 'Textures/' + encodeURIComponent('椅子 #1.png'),
  )
})
