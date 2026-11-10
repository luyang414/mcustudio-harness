import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { assert, report, step } from '../harness/assert.ts'
import { repoRoot } from '../harness/env.ts'

const here = join(repoRoot, 'poc/m0/A1')
const evidenceDir = join(here, 'evidence')
mkdirSync(evidenceDir, { recursive: true })

function findExe(): string {
  const candidates = readdirSync(here)
    .filter((name) => name.startsWith('out'))
    .map((name) => join(here, name, 'win-unpacked', 'McuStudio Harness.exe'))
    .filter((path) => existsSync(path))
  assert(candidates.length > 0, 'no packaged exe found under poc/m0/A1/out*')
  return candidates.sort().at(-1)!
}

try {
  const exe = findExe()
  const readyFile = join(evidenceDir, 'packaged-app.json')

  await step('packaged :dir binary exists', async () => {
    assert(existsSync(exe), `missing exe: ${exe}`)
  })

  await step('packaged app boots with overridden productName', async () => {
    rmSync(readyFile, { force: true })
    const env = { ...process.env, MCU_POC_READY_FILE: readyFile }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.NODE_OPTIONS
    const child = spawn(exe, [], { stdio: 'ignore', env })
    let ready: Record<string, unknown> | undefined
    for (let i = 0; i < 200 && !ready; i += 1) {
      await new Promise((done) => setTimeout(done, 100))
      if (existsSync(readyFile)) {
        try {
          ready = JSON.parse(readFileSync(readyFile, 'utf8')) as Record<string, unknown>
        } catch {
          // 写入中
        }
      }
    }
    if (!ready) child.kill()
    assert(ready, `app did not report ready in 20s (exe=${exe})`)
    assert(ready.name === 'McuStudio Harness', `app name = ${String(ready.name)}`)
    assert(ready.packaged === true, 'app.isPackaged must be true')
    assert(String(ready.title).includes('McuStudio Harness'), `window title = ${String(ready.title)}`)
  })

  await step('negative: builder config must not import DSH scripts', async () => {
    const source = readFileSync(join(here, 'builder.config.mjs'), 'utf8')
    assert(!source.includes('deepseek-harness'), 'config imports DSH')
    assert(!source.includes('@deepseek-ai'), 'config imports DSH package')
  })

  report(true)
} catch (error) {
  console.error(error)
  report(false)
}
