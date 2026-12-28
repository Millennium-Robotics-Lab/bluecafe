import { constants } from 'node:fs'
import { open, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { defaultDataDir } from './server'
import { parseStrictJson } from '@bluecafe/core'

function desktopDataDir() {
  if (process.env.BLUECAFE_DATA_DIR) return defaultDataDir()
  const root =
    process.platform === 'win32'
      ? process.env.APPDATA
      : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Application Support')
        : process.env.XDG_DATA_HOME || join(homedir(), '.local/share')
  if (!root) throw Error('Set BLUECAFE_DATA_DIR to the BlueCafe desktop data directory.')
  return join(root, 'app.bluecafe.editor')
}

async function discover(dir: string) {
  const file = await open(
    join(dir, 'agent.json'),
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  )
  try {
    const stat = await file.stat()
    if (
      !stat.isFile() ||
      stat.size > 1024 ||
      (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
    )
      throw Error('Invalid discovery file permissions or size.')
    const { port, token } = parseStrictJson(await file.readFile('utf8')) as Record<string, unknown>
    if (
      typeof port !== 'number' ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      typeof token !== 'string' ||
      !/^[a-f0-9]{64}$/.test(token)
    )
      throw Error('Invalid discovery file.')
    return { port, token }
  } finally {
    await file.close()
  }
}

const desktop = process.argv[2] === '--desktop'
const [op = 'status', params = '{}', destination] = process.argv.slice(desktop ? 3 : 2)
function layoutInteger(key: string) {
  return (
    key === '.version' ||
    key === '.layout.version' ||
    key === '.instances[].quarterTurns' ||
    key === '.layout.instances[].quarterTurns'
  )
}
const args = parseStrictJson(
  params,
  (key) => key.startsWith('.layout.') && layoutInteger(key.slice('.layout'.length)),
) as Record<string, unknown>
const { port, token } = await discover(desktop ? desktopDataDir() : defaultDataDir())
if (op === 'import' && typeof args.path === 'string') {
  args.layout = parseStrictJson(await readFile(args.path, 'utf8'), layoutInteger)
  delete args.path
}
const res = await fetch('http://127.0.0.1:' + port + '/command', {
  method: 'POST',
  headers: {
    Authorization: 'Bearer ' + token,
    'Content-Type': 'application/json',
  },
  redirect: 'error',
  body: JSON.stringify({ ...args, op }),
})
const result = await res.json()
if (result.success && result.png) {
  await writeFile(destination || 'cafe.png', Buffer.from(result.png, 'base64'), { flag: 'wx' })
  delete result.png
}
if (result.success && destination && op === 'export')
  await writeFile(destination, JSON.stringify(result.layout, null, 2), {
    flag: 'wx',
  })
console.log(JSON.stringify(result))
if (!result.success) process.exitCode = 1
