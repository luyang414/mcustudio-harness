/**
 * Run the real Electron binary as Node and verify the runtime Node version plus
 * native module loading. Batch 1 uses the repo Electron 44.7.0 and apps/desktop
 * as the module root; later batches pass the packaged Electron and resources.
 *
 * Usage:
 *   node scripts/verify-electron-runtime.mjs
 *   node scripts/verify-electron-runtime.mjs --expect-node 24.23.0 --expect-electron 45.6.1
 *   node scripts/verify-electron-runtime.mjs --electron <path> --cwd <module-root>
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)

function option(name) {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}

function fail(message) {
  console.error(`ELECTRON_RUNTIME_FAILED: ${message}`)
  process.exit(1)
}

const configuredElectron = option('--electron')
const electron = configuredElectron === undefined
  ? join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
  : resolve(root, configuredElectron)
const cwd = resolve(root, option('--cwd') ?? join('apps', 'desktop'))
const expectedNode = option('--expect-node')
const expectedElectron = option('--expect-electron')

if (!existsSync(electron)) fail(`Electron binary is missing: ${electron}`)
if (!existsSync(cwd)) fail(`module root is missing: ${cwd}`)

const probe = `
const pty = require('node-pty')
const koffi = require('koffi')
console.log('RUNTIME ' + JSON.stringify({
  node: process.versions.node,
  electron: process.versions.electron,
  modules: {
    nodePty: typeof pty.spawn === 'function' ? 'loaded' : 'missing-spawn',
    koffi: typeof koffi.load === 'function' ? 'loaded' : 'missing-load',
  },
}))
`

const result = spawnSync(electron, ['-e', probe], {
  cwd,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  encoding: 'utf8',
})
if (result.error !== undefined) fail(result.error.message)
if (result.status !== 0) {
  process.stderr.write(result.stderr ?? '')
  process.stdout.write(result.stdout ?? '')
  fail(`Electron probe exited with status ${String(result.status)}`)
}

const line = (result.stdout ?? '').split(/\r?\n/u).find(entry => entry.startsWith('RUNTIME '))
if (line === undefined) fail(`Electron probe produced no RUNTIME line: ${JSON.stringify(result.stdout)}`)
const info = JSON.parse(line.slice('RUNTIME '.length))
if (info.modules.nodePty !== 'loaded') fail('node-pty did not load')
if (info.modules.koffi !== 'loaded') fail('koffi did not load')
if (expectedNode !== undefined && info.node !== expectedNode) {
  fail(`expected Node ${expectedNode}, got ${info.node}`)
}
if (expectedElectron !== undefined && info.electron !== expectedElectron) {
  fail(`expected Electron ${expectedElectron}, got ${info.electron}`)
}

console.log(`electron runtime ok: node ${info.node}, electron ${info.electron}, native modules loaded`)
