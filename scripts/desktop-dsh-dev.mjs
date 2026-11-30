/** DSH 开发模式：增量重建并让运行中的 Electron 刷新页面、重启 Host 或自动重启应用。 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, watch, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const electronBinary = require('electron')
const signalDirectory = join(root, '.dsh-reference', 'dev')
const signalNames = ['reload', 'host-restart']
const dshContractFiles = new Set([
  'apps/desktop/src/account-contract.ts',
  'apps/desktop/src/knowledge-skills-contract.ts',
  'apps/desktop/src/hardware-views-contract.ts',
  'apps/desktop/src/project-details.ts',
])
/** Main 也直接 import 的 Host 模块；改这些必须重启应用，不能只重启 Host。 */
const mainSharedHostFiles = new Set([
  'apps/agent-host/src/coding-session-catalog.ts',
  'apps/agent-host/src/coding-session-queries.ts',
  'packages/agent-host/src/path-safety.ts',
  'packages/agent-host/src/workspace-identity.ts',
  'packages/agent-host/src/workspace-path.ts',
])

let electronChild
let shuttingDown = false
let restartPromise = null
let restartQueued = false
let sequence = 0
let tscRunning = false
let dshRunning = false
let dshQueued = false

const closers = []
const buildChildren = new Set()
const timers = new Map()
const pending = new Set()
const tscKinds = new Set()
const dshWaiters = []

function log(message) {
  console.log(`[dsh-dev] ${message}`)
}

function cleanEnv() {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  return env
}

function runCommand(command, args, label) {
  return new Promise((resolveRun) => {
    log(`${label}…`)
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', env: cleanEnv() })
    buildChildren.add(child)
    let settled = false
    const finish = (ok) => {
      if (settled) return
      settled = true
      buildChildren.delete(child)
      resolveRun(ok)
    }
    child.on('error', (error) => {
      console.error(`[dsh-dev] ${label}启动失败：${error.message}`)
      finish(false)
    })
    child.on('exit', (code, signal) => {
      if (code === 0) log(`${label}完成`)
      else console.error(`[dsh-dev] ${label}失败（${signal ?? code ?? 'unknown'}）`)
      finish(code === 0)
    })
  })
}

function runPnpm(args, label) {
  // pnpm 脚本入口存在时直接用 Node 执行，避开 Windows 下 shell 参数拼接。
  const entry = process.env.npm_execpath
  if (entry !== undefined && /\.(?:cjs|js|mjs)$/.test(entry)) {
    return runCommand(process.execPath, [entry, ...args], label)
  }
  if (process.platform === 'win32') {
    return runCommand(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', ['pnpm', ...args].join(' ')], label)
  }
  return runCommand('pnpm', args, label)
}

function runNode(args, label) {
  return runCommand(process.execPath, args, label)
}

function ensureSignalDirectory() {
  mkdirSync(signalDirectory, { recursive: true })
  for (const name of signalNames) writeFileSync(join(signalDirectory, name), '')
}

function writeSignal(name, reason) {
  if (electronChild === undefined || electronChild.exitCode !== null || electronChild.signalCode !== null) return false
  writeFileSync(join(signalDirectory, name), `${Date.now()}-${++sequence}-${reason}\n`)
  return true
}

function spawnElectron() {
  if (shuttingDown) return
  ensureSignalDirectory()
  const env = cleanEnv()
  env.MCU_DSH_DEV = '1'
  const child = spawn(electronBinary, ['apps/desktop', '--dsh-local-host'], { cwd: root, stdio: 'inherit', env })
  electronChild = child
  child.on('error', (error) => {
    console.error(`[dsh-dev] Electron 启动失败：${error.message}`)
    if (electronChild === child) electronChild = undefined
    void shutdown(1)
  })
  child.on('exit', (code, signal) => {
    if (electronChild === child) electronChild = undefined
    if (shuttingDown || restartPromise !== null) return
    log(`Electron 已退出（${signal ?? code ?? 'unknown'}）`)
    void shutdown(typeof code === 'number' ? code : 1)
  })
}

function stopElectron() {
  const child = electronChild
  electronChild = undefined
  if (child === undefined || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolveStop) => {
    const timer = setTimeout(() => {
      console.error('[dsh-dev] 等待 Electron 退出超时，继续启动新进程')
      resolveStop()
    }, 10_000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolveStop()
    })
    if (process.platform === 'win32' && child.pid !== undefined) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      child.kill('SIGKILL')
    }
  })
}

function waitForDsh() {
  if (!dshRunning) return Promise.resolve()
  return new Promise((resolveWait) => {
    dshWaiters.push(resolveWait)
  })
}

function restartElectron(reason) {
  if (shuttingDown) return Promise.resolve()
  if (restartPromise !== null) {
    restartQueued = true
    return restartPromise
  }
  restartPromise = (async () => {
    do {
      restartQueued = false
      log(`重启 Electron：${reason}`)
      await stopElectron()
      await waitForDsh()
      if (shuttingDown) return
      spawnElectron()
    } while (restartQueued)
  })().finally(() => {
    restartPromise = null
  })
  return restartPromise
}

async function runTsc(wantApp, wantHost) {
  if (wantApp) tscKinds.add('app')
  if (wantHost) tscKinds.add('host')
  if (tscRunning) return
  tscRunning = true
  try {
    while (!shuttingDown && tscKinds.size > 0) {
      const kinds = new Set(tscKinds)
      tscKinds.clear()
      if (!await runPnpm(['exec', 'tsc', '-b'], 'TypeScript 构建')) continue
      if (kinds.has('app')) {
        if (await runNode(['scripts/build-desktop-preload.mjs'], 'Preload 构建')) {
          await restartElectron('Main/preload 变更')
        }
      } else if (kinds.has('host')) {
        if (writeSignal('host-restart', 'host')) log('已通知 Host 重启')
      }
    }
  } finally {
    tscRunning = false
  }
}

async function runDsh() {
  if (dshRunning) {
    dshQueued = true
    return
  }
  dshRunning = true
  try {
    do {
      dshQueued = false
      if (await runNode(['vendor/dsh-frontend/build.mjs'], 'DSH 前端构建') && !shuttingDown) {
        if (writeSignal('reload', 'dsh')) log('已通知渲染层刷新')
      }
    } while (dshQueued && !shuttingDown)
  } finally {
    dshRunning = false
    for (const resolveWait of dshWaiters.splice(0)) resolveWait()
  }
}

function classify(path) {
  if (path.startsWith('vendor/dsh-frontend/') || path.startsWith('apps/desktop/renderer/src/')
    || path === 'scripts/dsh-reference-preview.mjs') return ['dsh']
  if (path === 'scripts/build-desktop-preload.mjs') return ['tsc', 'app']
  if (path.startsWith('apps/desktop/src/')) {
    return dshContractFiles.has(path) ? ['tsc', 'app', 'dsh'] : ['tsc', 'app']
  }
  if (path.startsWith('packages/desktop-protocol/src/')) return ['tsc', 'app', 'dsh']
  if (path.startsWith('apps/agent-host/src/knowledge/') || mainSharedHostFiles.has(path)) return ['tsc', 'app']
  if (path.startsWith('packages/') || path.startsWith('apps/agent-host/src/')) return ['tsc', 'host']
  if (path === 'apps/desktop/tsconfig.json' || path === 'tsconfig.json' || path === 'tsconfig.base.json') {
    return ['tsc', 'app']
  }
  return []
}

function enqueue(path) {
  for (const kind of classify(path)) pending.add(kind)
  if (shuttingDown || timers.has('flush')) return
  timers.set('flush', setTimeout(() => {
    timers.delete('flush')
    const kinds = new Set(pending)
    pending.clear()
    if (kinds.has('dsh')) void runDsh()
    if (kinds.has('tsc')) void runTsc(kinds.has('app'), kinds.has('host'))
  }, 250))
}

function ignored(path) {
  if (path.includes('/node_modules/') || path.includes('__pycache__')) return true
  const name = path.slice(path.lastIndexOf('/') + 1)
  return name.startsWith('.') || name.endsWith('~') || name.endsWith('.swp') || name.endsWith('.tmp')
    || name.endsWith('.tsbuildinfo') || /\.(test|spec)\.[cm]?[jt]sx?$/.test(name)
}

function watchTree(relative, accept = name => /\.(ts|tsx|cts|mts)$/.test(name)) {
  const absolute = join(root, relative)
  if (!existsSync(absolute)) return
  const watcher = watch(absolute, { recursive: true }, (_event, filename) => {
    const suffix = filename === null ? '' : filename.toString().replaceAll('\\', '/')
    const path = suffix === '' ? relative : `${relative}/${suffix}`
    if (ignored(path) || !accept(path.slice(path.lastIndexOf('/') + 1))) return
    enqueue(path)
  })
  watcher.on('error', (error) => console.error(`[dsh-dev] 监听 ${relative} 失败：${error.message}`))
  closers.push(() => watcher.close())
}

function watchFlat(relative, accept) {
  const absolute = join(root, relative)
  if (!existsSync(absolute)) return
  const watcher = watch(absolute, (_event, filename) => {
    if (filename === null) return
    const name = filename.toString()
    if (!accept(name)) return
    const path = `${relative}/${name.replaceAll('\\', '/')}`
    if (!ignored(path)) enqueue(path)
  })
  watcher.on('error', (error) => console.error(`[dsh-dev] 监听 ${relative} 失败：${error.message}`))
  closers.push(() => watcher.close())
}

function watchNamed(relative, names) {
  const absolute = join(root, relative)
  if (!existsSync(absolute)) return
  const watcher = watch(absolute, (_event, filename) => {
    if (filename === null) return
    const name = filename.toString()
    if (!names.has(name)) return
    enqueue(relative === '' ? name : `${relative}/${name.replaceAll('\\', '/')}`)
  })
  watcher.on('error', (error) => console.error(`[dsh-dev] 监听 ${relative || '.'} 失败：${error.message}`))
  closers.push(() => watcher.close())
}

function installWatchers() {
  watchTree('apps/desktop/src')
  watchTree('apps/desktop/renderer/src', name => !ignored(name))
  watchTree('apps/agent-host/src')
  for (const entry of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    if (entry.isDirectory()) watchTree(`packages/${entry.name}/src`)
  }
  watchTree('vendor/dsh-frontend/source', name => !ignored(name))
  watchFlat('vendor/dsh-frontend', name => name.endsWith('.mjs') || name.endsWith('.json'))
  watchNamed('scripts', new Set(['dsh-reference-preview.mjs', 'build-desktop-preload.mjs']))
  watchNamed('', new Set(['tsconfig.json', 'tsconfig.base.json']))
  watchNamed('apps/desktop', new Set(['tsconfig.json']))
}

async function shutdown(code) {
  if (shuttingDown) return
  shuttingDown = true
  for (const close of closers.splice(0)) {
    try { close() } catch { /* watcher already closed */ }
  }
  for (const timer of timers.values()) clearTimeout(timer)
  for (const child of buildChildren) {
    if (process.platform === 'win32' && child.pid !== undefined) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      try { child.kill() } catch { /* build already exited */ }
    }
  }
  await stopElectron()
  process.exit(code)
}

process.once('SIGINT', () => { void shutdown(0) })
process.once('SIGTERM', () => { void shutdown(0) })

ensureSignalDirectory()
if (!await runPnpm(['exec', 'tsc', '-b'], '初始 TypeScript 构建')) {
  console.error('[dsh-dev] 初始构建失败；修复后重新运行 pnpm desktop:dsh:dev')
  await shutdown(1)
}
if (!await runNode(['vendor/dsh-frontend/build.mjs'], '初始 DSH 前端构建')) {
  console.error('[dsh-dev] 初始构建失败；修复后重新运行 pnpm desktop:dsh:dev')
  await shutdown(1)
}

installWatchers()
spawnElectron()
log('开发模式已启动。渲染层/DSH 变更自动刷新，Host 变更自动重启 Host，Main/preload 变更自动重启应用；Ctrl+C 退出。')