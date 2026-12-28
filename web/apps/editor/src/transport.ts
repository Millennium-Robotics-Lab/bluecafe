import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Item } from '@bluecafe/core'

export const desktop = isTauri()

export function fileUrl(item: Item, path: string) {
  const source = encodeURIComponent(item.ownerSourceId ?? '')
  const key = path
    .replace(/^Assets\/BlueCafe\/Content\//, '')
    .split('/')
    .map(encodeURIComponent)
    .join('/')
  if (!desktop) return '/api/pack/' + source + '/file/' + key
  // On Windows WebView2 maps custom protocols to an HTTP(S) localhost origin.
  const origin =
    location.hostname === 'tauri.localhost'
      ? location.protocol + '//bluecafe-pack.localhost'
      : 'bluecafe-pack://localhost'
  return origin + '/' + source + '/' + key
}

export async function api<T>(path: string, method = 'GET', data?: unknown): Promise<T> {
  if (desktop) {
    try {
      return await invoke<T>('editor_request', { path, method, data: data ?? {} })
    } catch (e) {
      throw e instanceof Error ? e : Error(String(e))
    }
  }
  const response = await fetch('/api/' + path, {
    method,
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  const result = await response.json()
  if (!response.ok) throw Object.assign(new Error(result.message || result.code), { code: result.code })
  return result
}
