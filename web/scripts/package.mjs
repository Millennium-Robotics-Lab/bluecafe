// Package a checked frontend. Signing is opt-in. Nothing here publishes artifacts.
import './check-release.mjs'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const [bundle, option, staging] = process.argv.slice(2)
const sign = option === '--signed'
const downloader = option === '--downloader'
assert.ok(!option || sign || downloader, 'Unexpected package option')
assert.equal(Boolean(staging), downloader, 'Pass the staged helper config only with --downloader')
const target = { linux: 'appimage', darwin: 'dmg', win32: 'nsis' }[process.platform]
assert.ok(
  target && (bundle === target || (!sign && process.platform === 'linux' && bundle === 'rpm,appimage')),
)
const config = { build: { beforeBuildCommand: '' } }
if (downloader) {
  assert.ok(['linux', 'win32'].includes(process.platform) && process.arch === 'x64')
  // Derive the resource location from the staging directory. A helper cannot override app settings.
  const helper = resolve(staging, '..', 'bluecafe-helper')
  const resources = JSON.parse(readFileSync(staging, 'utf8')).bundle.resources
  assert.equal(resources[helper], 'bluecafe-helper/')
  const runtime = process.platform === 'win32' ? 'python.exe' : 'bin/python'
  for (const name of ['private-test.json', 'run.py', 'Resources/unity default resources', runtime]) {
    assert.ok(readFileSync(join(helper, name)).length, 'Missing helper file ' + name)
  }
  config.bundle = { resources: { 'Inter-OFL.txt': 'Inter-OFL.txt', [helper]: 'bluecafe-helper/' } }
}
// Tauri reuses AppImage staging trees. A removed module (or a whole
// downloader from an earlier build) must not leak into the next package.
if (process.platform === 'linux') {
  const bundleDir = resolve('apps/desktop/src-tauri/target/release/bundle')
  for (const dir of ['appimage_deb/data', 'appimage/BlueCafe.AppDir']) {
    rmSync(join(bundleDir, dir, 'usr/lib/BlueCafe/bluecafe-helper'), { recursive: true, force: true })
  }
}
const env = { ...process.env }
if (sign) {
  const {
    BLUECAFE_UPDATE_FEED: feed,
    BLUECAFE_UPDATE_PUBLIC_KEY: pubkey,
    TAURI_SIGNING_PRIVATE_KEY: key,
  } = env
  assert.ok(feed && pubkey && key, 'Missing signing configuration')
  const endpoint = new URL(feed)
  assert.ok(
    endpoint.protocol === 'https:' &&
      !endpoint.username &&
      !endpoint.password &&
      !endpoint.search &&
      !endpoint.hash,
    'Expected an HTTPS feed without credentials or query parameters',
  )
  assert.ok(
    Buffer.from(pubkey, 'base64').toString().startsWith('untrusted comment: minisign public key'),
    'Expected a Tauri update public key',
  )
  config.bundle = { createUpdaterArtifacts: true }
  config.plugins = { updater: { pubkey: pubkey.trim(), requireSignedVersion: true } }
} else {
  for (const name of [
    'BLUECAFE_UPDATE_FEED',
    'BLUECAFE_UPDATE_PUBLIC_KEY',
    'TAURI_SIGNING_PRIVATE_KEY',
    'TAURI_SIGNING_PRIVATE_KEY_PASSWORD',
  ])
    delete env[name]
}

// Rust panic locations can otherwise expose the builder's home directory.
const roots = [...new Set([homedir(), resolve('..'), env.CARGO_HOME].filter(Boolean))]
delete env.RUSTFLAGS
env.CARGO_ENCODED_RUSTFLAGS = roots.map((root) => '--remap-path-prefix=' + root + '=/build').join('\x1f')
const dir = mkdtempSync(join(tmpdir(), 'bluecafe-package-'))
try {
  const file = join(dir, 'config.json')
  writeFileSync(file, JSON.stringify(config))
  const result = spawnSync(
    process.execPath,
    [
      'node_modules/@tauri-apps/cli/tauri.js',
      'build',
      '--ci',
      '--bundles',
      bundle,
      ...(downloader ? ['--features', 'downloader'] : []),
      '--config',
      file,
      '--',
      '--locked',
    ],
    { cwd: 'apps/desktop', env, stdio: 'inherit' },
  )
  if (result.error) throw result.error
  assert.equal(result.status, 0, 'Packaging failed')
  const binary = readFileSync(
    'apps/desktop/src-tauri/target/release/bluecafe' + (process.platform === 'win32' ? '.exe' : ''),
  )
  for (const root of roots) {
    assert.ok(
      !binary.includes(root) && !binary.includes(root.replaceAll('\\', '/')),
      'Found a build path in the executable',
    )
  }
  assert.ok(
    !binary.includes('untrusted comment: minisign encrypted secret key'),
    'Unexpected key material in executable',
  )
} finally {
  rmSync(dir, { recursive: true, force: true })
}
