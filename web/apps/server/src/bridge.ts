import { createServer, type Server, type ServerResponse } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { mkdir, writeFile, rename } from 'node:fs/promises'
import { WebSocket, WebSocketServer } from 'ws'
import { parseStrictJson } from '@bluecafe/core'

// Only a tab served by the local editor can receive commands. The HTTP caller
// authenticates separately with an owner-only discovery file, never a URL.
export async function attachBridge(server: Server, dataDir: string) {
  const token = randomBytes(32).toString('hex')
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 32 * 1024 * 1024,
    perMessageDeflate: false,
  })
  let editor: WebSocket | undefined
  const pending = new Map<string, { res: ServerResponse; timeout: NodeJS.Timeout }>()
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  function finish(id: string, value: unknown, status = 200) {
    const request = pending.get(id)
    if (!request) return
    clearTimeout(request.timeout)
    pending.delete(id)
    send(request.res, status, value)
  }
  server.on('upgrade', (req, socket, head) => {
    const host = req.headers.host
    if (
      req.url != '/api/bridge' ||
      !host ||
      !/^((127\.0\.0\.1)|localhost):\d+$/.test(host) ||
      req.headers.origin !== 'http://' + host
    ) {
      socket.destroy()
      return
    }
    sockets.handleUpgrade(req, socket, head, (client) => {
      client.on('error', () => client.terminate())
      if (editor?.readyState === WebSocket.OPEN) {
        client.close(4001, 'An editor is already attached')
        return
      }
      editor = client
      client.on('message', (raw) => {
        try {
          const { id, result } = JSON.parse(raw.toString())
          if (editor === client) finish(id, result)
        } catch {
          client.close(1007)
        }
      })
      client.on('close', () => {
        if (editor !== client) return
        editor = undefined
        for (const id of pending.keys()) finish(id, { success: false, code: 'EDITOR_CLOSED' }, 503)
      })
    })
  })
  const agent = createServer(async (req, res) => {
    if (
      req.url != '/command' ||
      req.method !== 'POST' ||
      req.headers.origin ||
      req.headers.authorization !== 'Bearer ' + token
    )
      return send(res, 403, { success: false, code: 'UNAUTHORIZED' })
    try {
      let size = 0
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        size += chunk.length
        if (size > 2 ** 20) return send(res, 413, { success: false, code: 'MESSAGE_LIMIT' })
        chunks.push(chunk)
      }
      const command = parseStrictJson(
        new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)),
        (key) => key === '.layout.version' || key === '.layout.instances[].quarterTurns',
      ) as { op?: string; deadline?: number }
      if (!command || typeof command.op !== 'string') throw Error()
      const deadline = Math.min(command.deadline ?? Infinity, Date.now() + 30000)
      if (!Number.isFinite(deadline) || deadline <= Date.now())
        return send(res, 408, { success: false, code: 'EXPIRED' })
      if (editor?.readyState !== WebSocket.OPEN)
        return send(res, 503, { success: false, code: 'NO_EDITOR' })
      if (pending.size >= 16) return send(res, 429, { success: false, code: 'BUSY' })
      const id = randomUUID()
      pending.set(id, {
        res,
        timeout: setTimeout(
          () => finish(id, { success: false, code: 'EXPIRED' }, 408),
          deadline - Date.now(),
        ),
      })
      editor.send(JSON.stringify({ id, command, deadline }))
    } catch {
      send(res, 400, { success: false, code: 'INVALID_REQUEST' })
    }
  })
  await new Promise<void>((resolve, reject) => agent.once('error', reject).listen(0, '127.0.0.1', resolve))
  const addr = agent.address()
  if (!addr || typeof addr === 'string') throw Error('No loopback endpoint')
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  const path = join(dataDir, 'agent.json')
  const tmp = path + '.' + randomUUID()
  await writeFile(tmp, JSON.stringify({ port: addr.port, token }), { mode: 0o600, flag: 'wx' })
  await rename(tmp, path)
  server.on('close', () => {
    editor?.terminate()
    agent.close()
    sockets.close()
  })
}
