import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const packaged = process.argv.includes('--packaged')
const appDirectory = resolve(process.env.MCU_OPERATION_APP_ROOT ?? (packaged
  ? join(root, 'dist/desktop/win-unpacked/resources/app')
  : join(root, 'apps/desktop')))
const electronPath = resolve(process.env.ELECTRON_BIN ?? (packaged
  ? join(root, 'node_modules/electron/dist/electron.exe')
  : join(root, 'node_modules/electron/dist/electron.exe')))
const probeDirectory = join(appDirectory, `.operation-host-probe-${process.pid}-${Date.now()}`)
const appRoot = resolve(appDirectory)
const probeRoot = resolve(probeDirectory)
if (!probeRoot.startsWith(`${appRoot}${sep}`)) throw new Error('probe directory must be inside the selected app directory')

/** Electron 宿主自身可能带着 ELECTRON_RUN_AS_NODE=1；子进程必须按真实应用启动。 */
const childEnv = { ...process.env }
delete childEnv.ELECTRON_RUN_AS_NODE

try {
  mkdirSync(probeDirectory)
  writeFileSync(join(probeDirectory, 'package.json'), JSON.stringify({ name: 'operation-host-s1-probe', main: 'main.cjs' }))
  copyFileSync(join(root, 'scripts/operation-host-s1-probe-main.cjs'), join(probeDirectory, 'main.cjs'))
  const result = await new Promise((resolveResult, rejectResult) => {
    const child = spawn(electronPath, [probeDirectory], { cwd: appDirectory, env: childEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      rejectResult(new Error(`S1 probe timed out\nstdout:\n${stdout}\nstderr:\n${stderr}`))
    }, 60_000)
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.once('error', error => { clearTimeout(timer); rejectResult(error) })
    child.once('exit', code => {
      clearTimeout(timer)
      if (code !== 0) rejectResult(new Error(`S1 probe exited ${code}\nstdout:\n${stdout}\nstderr:\n${stderr}`))
      else resolveResult({ stdout, stderr })
    })
  })
  console.log(result.stdout.trim())
  if (result.stderr.trim() !== '') console.error(result.stderr.trim())
} finally {
  const resolved = resolve(probeDirectory)
  if (resolved.startsWith(`${appRoot}${sep}`) && dirname(resolved) === appRoot) rmSync(resolved, { recursive: true, force: true })
}
