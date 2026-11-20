import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const packaged = process.argv.includes('--packaged')
const appDirectory = fileURLToPath(new URL(packaged ? '../dist/desktop/win-unpacked/resources/app/' : '../apps/desktop/', import.meta.url))
const temp = resolve(tmpdir())
const scratch = resolve(mkdtempSync(join(temp, 'mcu-build-job-probe-')))
if (dirname(scratch) !== temp) throw new Error('probe scratch must be a direct child of the temporary directory')
try {
  await new Promise((resolveExit, reject) => {
    const child = spawn(require('electron'), [fileURLToPath(new URL('./operation-build-job-probe.cjs', import.meta.url))], {
      env: { ...process.env, MCU_PROBE_SCRATCH: scratch, MCU_PROBE_APP_DIR: appDirectory, MCU_PROBE_APP_FILES: packaged ? 'win-unpacked' : 'development' },
      stdio: 'inherit', windowsHide: true,
    })
    const timer = setTimeout(() => child.kill(), 120_000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => {
      clearTimeout(timer)
      if (code === 0) resolveExit()
      else reject(new Error(`operation build Job probe exited with ${String(code)}`))
    })
  })
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
