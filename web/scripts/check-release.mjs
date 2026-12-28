import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const read = (path) => readFileSync(path, 'utf8')
const json = (path) => JSON.parse(read(path))
const { version } = json('package.json')
const native = 'apps/desktop/src-tauri/'
for (const dir of ['apps', 'packages']) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry, 'package.json')
    if (existsSync(path)) assert.equal(json(path).version, version, path)
  }
}
const conf = json(native + 'tauri.conf.json')
assert.equal(conf.version, version)
assert.equal(read(native + 'Cargo.toml').match(/^version = "(.+)"/m)[1], version)
assert.deepEqual(conf.bundle.resources, ['Inter-OFL.txt'])
assert.equal(
  read(native + 'Inter-OFL.txt').replaceAll('\r\n', '\n'),
  read('apps/editor/node_modules/@fontsource-variable/inter/LICENSE').replaceAll('\r\n', '\n'),
)
assert.equal(conf.bundle.externalBin, undefined)
assert.equal(conf.plugins.updater.requireSignedVersion, true)
// The public Unity release has older examples. Pin the layouts shipped by
// this editor even in sparse web-only checkouts and normalize Windows EOLs.
const examples = {
  abydos: '7afc7048b469107ccd038dc2008fe3b9c5f720a79f622ce2959604de0c551ff1',
  library: 'c0009ae390f6d63df3698c7c0cac1f19d3e322eaac21e625e6676167dbb37cfb',
  momo: 'b8018680c3ab9c2d37f279591c9971a4af8cee77d34d61182b5d76113146c801',
  ship: '4c5871f5a81eb74681b9fd82337debd3321388b22229ba09d885b9a1f4e67842',
}
for (const [file, expected] of Object.entries(examples)) {
  const path = 'examples/' + file + '.json'
  const text = read(path).replaceAll('\r\n', '\n')
  assert.equal(createHash('sha256').update(text).digest('hex'), expected, path)
  assert.ok(Array.isArray(JSON.parse(text).instances))
}
function inspect(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    assert.ok(!entry.isSymbolicLink(), path)
    if (entry.isDirectory()) {
      inspect(path)
      continue
    }
    assert.match(entry.name, /^(index\.html|[a-zA-Z0-9_@.-]+\.(js|css|woff2))$/)
    const bytes = readFileSync(path)
    assert.ok(
      !/BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY|untrusted comment:.*secret key|\/(?:home|Users)\/[^/]+\/|[A-Z]:\\+Users\\+/i.test(
        bytes.toString(),
      ),
      path,
    )
    console.log(createHash('sha256').update(bytes).digest('hex'), relative('.', path))
  }
}
inspect('apps/editor/dist')
console.log('Verified frontend file list and manifest versions', version)
