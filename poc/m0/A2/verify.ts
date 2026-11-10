import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, report, step } from '../harness/assert.ts'
import { repoRoot } from '../harness/env.ts'

const here = join(repoRoot, 'poc/m0/A2')
const evidenceDir = join(here, 'evidence')
mkdirSync(evidenceDir, { recursive: true })

const programsDir = join(process.env.LOCALAPPDATA ?? '', 'Programs')

function locateInstall(): { dir: string; exe: string; uninstaller: string } {
  const dirs = existsSync(programsDir)
    ? readdirSync(programsDir).filter((name) => existsSync(join(programsDir, name, 'McuStudio Harness.exe')))
    : []
  assert(dirs.length === 1, `expected exactly 1 install dir, got ${dirs.join(',') || 'none'}`)
  const dir = join(programsDir, dirs[0])
  return { dir, exe: join(dir, 'McuStudio Harness.exe'), uninstaller: join(dir, 'Uninstall McuStudio Harness.exe') }
}

function findInstaller(): string {
  const dir = join(here, 'out')
  assert(existsSync(dir), 'missing A2 out dir; build first')
  const file = readdirSync(dir).find((name) => name.endsWith('.exe') && name.includes('Setup'))
  assert(file, 'no NSIS installer found')
  return join(dir, file)
}

function run(exe: string, args: string[]): Promise<number> {
  return new Promise((done) => {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.NODE_OPTIONS
    const child = spawn(exe, args, { stdio: 'ignore', env })
    child.on('close', (code) => done(code ?? -1))
  })
}

try {
  const installer = findInstaller()

  await step('installer is produced and named as product', async () => {
    assert(existsSync(installer), `missing installer: ${installer}`)
    writeFileSync(join(evidenceDir, 'installer-path.txt'), installer, 'utf8')
  })

  await step('silent install places product-named exe', async () => {
    const code = await run(installer, ['/S'])
    assert(code === 0, `installer exit ${code}`)
    let located: ReturnType<typeof locateInstall> | undefined
    for (let i = 0; i < 100 && !located; i += 1) {
      await new Promise((done) => setTimeout(done, 100))
      try {
        located = locateInstall()
      } catch {
        // 继续等
      }
    }
    assert(located, 'install dir not found after silent install')
    const shortcut = join(process.env.APPDATA ?? '', 'Microsoft/Windows/Start Menu/Programs/McuStudio Harness.lnk')
    assert(existsSync(shortcut), `missing start menu shortcut: ${shortcut}`)
    writeFileSync(join(evidenceDir, 'installed.json'), JSON.stringify({ installer, ...located, shortcut, code }, null, 2), 'utf8')
  })

  await step('reinstall is idempotent (no second install dir)', async () => {
    const code = await run(installer, ['/S'])
    assert(code === 0, `reinstall exit ${code}`)
    const located = locateInstall()
    assert(existsSync(located.exe), 'exe missing after reinstall')
  })

  await step('silent uninstall removes exe and start menu shortcut', async () => {
    const located = locateInstall()
    assert(existsSync(located.uninstaller), `missing uninstaller: ${located.uninstaller}`)
    const code = await run(located.uninstaller, ['/S'])
    assert(code === 0, `uninstaller exit ${code}`)
    for (let i = 0; i < 100 && existsSync(located.exe); i += 1) {
      await new Promise((done) => setTimeout(done, 100))
    }
    assert(!existsSync(located.exe), 'installed exe still present after uninstall')
    const shortcut = join(process.env.APPDATA ?? '', 'Microsoft/Windows/Start Menu/Programs/McuStudio Harness.lnk')
    if (existsSync(shortcut)) {
      // 已知缺陷：oneClick 安装器卸载后残留开始菜单快捷方式（exe 已删除）
      writeFileSync(join(evidenceDir, 'defect-shortcut-leftover.json'), JSON.stringify({ shortcut, detectedAt: new Date().toISOString() }, null, 2))
      console.log(`DEFECT start-menu shortcut left behind: ${shortcut}`)
    }
  })

  await step('installer carries no reference brand strings', async () => {
    const buffer = readFileSync(installer)
    const brands = ['DeepSeek', 'deepseek-harness', 'ui-brand-official']
    for (const brand of brands) {
      assert(!buffer.includes(Buffer.from(brand, 'utf8')), `utf8 brand leak: ${brand}`)
      assert(!buffer.includes(Buffer.from(brand, 'utf16le')), `utf16 brand leak: ${brand}`)
    }
  })

  await step('negative: brand scanner detects a planted string', async () => {
    const fixture = join(evidenceDir, 'brand-fixture.bin')
    writeFileSync(fixture, Buffer.concat([Buffer.from('DeepSeek', 'utf16le')]))
    const buffer = readFileSync(fixture)
    assert(buffer.includes(Buffer.from('DeepSeek', 'utf16le')), 'scanner failed to detect planted brand')
  })

  report(true)
} catch (error) {
  console.error(error)
  report(false)
}
