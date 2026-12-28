import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { attachBridge } from './bridge'

describe('local editor command bridge', () => {
  const server = createServer()
  let endpoint: string, token: string, dir: string, origin: string
  const post = (body = '{"op":"status"}', auth = token, from?: string) =>
    fetch(endpoint, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + auth, ...(from ? { origin: from } : {}) },
      body,
    })
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'bluecafe-bridge-'))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error()
    origin = 'http://127.0.0.1:' + addr.port
    await attachBridge(server, dir)
    const data = JSON.parse(await readFile(join(dir, 'agent.json'), 'utf8'))
    endpoint = 'http://127.0.0.1:' + data.port + '/command'
    token = data.token
  })
  afterAll(async () => {
    server.close()
    await rm(dir, { recursive: true, force: true })
  })
  it('keeps credentials local and rejects unauthorized or browser requests', async () => {
    if (process.platform !== 'win32') expect((await stat(join(dir, 'agent.json'))).mode & 0o777).toBe(0o600)
    expect((await post(undefined, 'incorrect')).status).toBe(403)
    expect((await post(undefined, token, origin)).status).toBe(403)
  })
  it('rejects invalid, expired and disconnected requests', async () => {
    expect((await post('{"op":"status","op":"save"}')).status).toBe(400)
    expect((await post('{"op":"place","deadline":1}')).status).toBe(408)
    expect((await post('{"op":"import","layout":{"version":2.0}}')).status).toBe(400)
    expect((await post()).status).toBe(503)
  })
  it('rejects an unrelated origin before upgrading', async () => {
    const client = new WebSocket(origin.replace('http', 'ws') + '/api/bridge', {
      origin: 'https://invalid.example',
    })
    await once(client, 'error')
    expect(client.readyState).not.toBe(WebSocket.OPEN)
  })
  it('delivers to a single editor and releases a command when the tab closes', async () => {
    const url = origin.replace('http', 'ws') + '/api/bridge'
    const first = new WebSocket(url, { origin })
    await once(first, 'open')
    const second = new WebSocket(url, { origin })
    expect((await once(second, 'close'))[0]).toBe(4001)
    const message = once(first, 'message')
    const request = post()
    const [body] = await message
    expect(JSON.parse(body.toString()).command).toEqual({ op: 'status' })
    first.close()
    expect(await (await request).json()).toEqual({ code: 'EDITOR_CLOSED', success: false })
  })
})
