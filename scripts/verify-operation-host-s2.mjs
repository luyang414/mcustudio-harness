import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

function findOnPath(name) {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (directory.trim() === '') continue
    const candidate = join(directory, name)
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

const root = fileURLToPath(new URL('../', import.meta.url))
const packaged = process.argv.includes('--packaged')
const appDirectory = resolve(process.env.MCU_OPERATION_APP_ROOT ?? (packaged
  ? join(root, 'dist/desktop/win-unpacked/resources/app')
  : join(root, 'apps/desktop')))
const electronPath = resolve(process.env.ELECTRON_BIN ?? join(root, 'node_modules/electron/dist/electron.exe'))
const makePath = [
  process.env.MCU_S2_MAKE_PATH,
  findOnPath('make.exe'),
  findOnPath('make'),
  join(homedir(), '.eide', 'bin', 'builder', 'msys', 'bin', 'make.exe'),
].find(candidate => typeof candidate === 'string' && candidate !== '' && existsSync(candidate))
const probeDirectory = join(appDirectory, `.operation-host-s2-probe-${process.pid}-${Date.now()}`)
const appRoot = resolve(appDirectory)
const probeRoot = resolve(probeDirectory)
if (!probeRoot.startsWith(`${appRoot}${sep}`) || dirname(probeRoot) !== appRoot) {
  throw new Error('probe directory must be directly inside the selected app directory')
}
if (makePath === undefined) throw new Error('GNU Make not found; set MCU_S2_MAKE_PATH to its executable')

/** Electron 宿主自身可能带着 ELECTRON_RUN_AS_NODE=1；子进程必须按真实应用启动。 */
const childEnv = { ...process.env, MCU_S2_MAKE_PATH: makePath }
delete childEnv.ELECTRON_RUN_AS_NODE

try {
  mkdirSync(probeDirectory)
  writeFileSync(join(probeDirectory, 'package.json'), JSON.stringify({ name: 'operation-host-s2-probe', main: 'operation-host-s2-probe-main.cjs' }))
  for (const file of [
    'operation-host-s2-probe-main.cjs',
    'operation-host-s2-probe-host.cjs',
    'operation-host-s2-win32.cjs',
  ]) {
    copyFileSync(join(root, 'scripts', file), join(probeDirectory, file))
  }

  const result = await new Promise((resolveResult, rejectResult) => {
    const child = spawn(electronPath, [probeDirectory], {
      cwd: appDirectory,
      env: childEnv,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      rejectResult(new Error(`S2 probe timed out\nstdout:\n${stdout}\nstderr:\n${stderr}`))
    }, 60_000)
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.once('error', error => { clearTimeout(timer); rejectResult(error) })
    child.once('exit', code => {
      clearTimeout(timer)
      if (code !== 0) rejectResult(new Error(`S2 probe exited ${code}\nstdout:\n${stdout}\nstderr:\n${stderr}`))
      else resolveResult({ stdout, stderr })
    })
  })
  console.log(result.stdout.trim())
  if (result.stderr.trim() !== '') console.error(result.stderr.trim())
} finally {
  const resolved = resolve(probeDirectory)
  if (resolved.startsWith(`${appRoot}${sep}`) && dirname(resolved) === appRoot) rmSync(resolved, { recursive: true, force: true })
}
