#!/usr/bin/env node
/**
 * G14-C4 首发 perUser 实装取证：
 * - 用 `runas /trustlevel:0x20000`（Basic User 令牌）静默执行 NSIS perUser 安装包；
 * - 启动已安装应用的操作 Host（`--dsh-local-host`），等待 `userData/mcu/operations.sqlite`；
 * - 校验安装目录文件集（名称/大小/时间戳）运行前后不变；
 * - 记录 Basic User 组、安装路径、userData/工程归档路径，并静默卸载。
 *
 * 这是 Basic User 令牌下的 perUser 实装轮，不是独立标准用户账户切换；
 * 证据按令牌级“标准用户”记录，不宣称 perMachine 受保护目录已验证。
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const setup = join(root, 'dist', 'desktop', 'Agent-Desktop-Setup-0.0.0-x64.exe')
if (!existsSync(setup)) throw new Error('NSIS installer is missing; run pnpm desktop:pack:win first')
const sourceSdk = process.env['MCU_S3_SDK'] ?? 'D:/Data/Puya/PY32F072/sdk/PY32F072_Firmware_V1.1.4'
const relativeProject = 'Projects/PY32F072-STK/Example/EXTI/EXTI_ToggleLed_IT'
const evidenceRoot = resolve(process.env['MCU_G14_EVIDENCE'] ?? join(root, 'dist', 'evidence', 'g14', 'nsis-peruser'))
mkdirSync(evidenceRoot, { recursive: true })

const publicRoot = join(process.env['PUBLIC'] ?? 'C:/Users/Public', 'mcu-g14-nsis')
const userData = join(publicRoot, 'userdata')
const projectRoot = join(publicRoot, 'project')
const installSearch = join(process.env.LOCALAPPDATA ?? '', 'Programs')
const installDir = join(installSearch, 'McuStudioHarnessC4')
const installGroups = join(evidenceRoot, 'basic-user-groups-install.txt')
const runGroups = join(evidenceRoot, 'basic-user-groups-run.txt')
const installLog = join(evidenceRoot, 'install.log')
const runLog = join(evidenceRoot, 'basic-user-run.log')

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', windowsHide: true, ...options })
}

function sleep(ms) { return new Promise(resolveSleep => setTimeout(resolveSleep, ms)) }

async function waitFor(probe, timeoutMs, intervalMs = 500) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = probe()
    if (value) return value
    await sleep(intervalMs)
  }
  return undefined
}

function treeSummary(directory) {
  const digest = createHash('sha256')
  let files = 0
  let bytes = 0
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) { walk(path); continue }
      if (!entry.isFile()) continue
      const stat = statSync(path)
      files += 1
      bytes += stat.size
      digest.update(`${relative(directory, path).replace(/\\/gu, '/')}\0${stat.size}\0${Math.trunc(stat.mtimeMs)}\n`)
    }
  }
  walk(directory)
  return { files, bytes, digest: digest.digest('hex') }
}

function processCount(token) {
  const result = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${token}*' -and $_.Name -ne 'powershell.exe' }).Count`])
  const value = Number((result.stdout ?? '').trim())
  return Number.isFinite(value) ? value : -1
}

function killProcesses(token) {
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${token}*' -and $_.Name -ne 'powershell.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`])
}

/** 安装器解压期间目录会持续变化；等可执行文件与卸载器都在且连续两次摘要一致。 */
async function waitForStableInstall(timeoutMs) {
  const started = Date.now()
  let previous
  while (Date.now() - started < timeoutMs) {
    if (existsSync(join(installDir, 'McuStudio Harness.exe')) && existsSync(join(installDir, 'Uninstall McuStudio Harness.exe'))) {
      const summary = treeSummary(installDir)
      if (previous !== undefined && previous.digest === summary.digest && previous.files === summary.files) return summary
      previous = summary
    } else {
      previous = undefined
    }
    await sleep(1_000)
  }
  return undefined
}

function copyProject() {
  const sdk = join(projectRoot, 'sdk')
  const example = join(sdk, relativeProject)
  cpSync(join(sourceSdk, 'Drivers'), join(sdk, 'Drivers'), { recursive: true })
  for (const dir of ['Inc', 'Src', 'EIDE']) {
    mkdirSync(dirname(join(example, dir)), { recursive: true })
    cpSync(join(sourceSdk, relativeProject, dir), join(example, dir), { recursive: true })
  }
  writeFileSync(join(example, 'mcustudio.json'), `${JSON.stringify({
    schemaVersion: 1,
    displayName: 'EXTI_ToggleLed_IT',
    defaultBuildConfigId: 'gcc-make',
    buildConfigs: [{
      id: 'gcc-make', revision: 1, displayName: 'GCC / Make（EIDE）',
      entryType: 'makefile', entryPath: 'EIDE/Makefile', workdir: 'EIDE', target: 'all', toolchain: 'gcc',
    }],
  }, null, 2)}\n`, 'utf8')
  return example
}

async function main() {
  rmSync(publicRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  mkdirSync(userData, { recursive: true })
  mkdirSync(projectRoot, { recursive: true })
  const example = copyProject()

  const installCmd = join(publicRoot, 'install-basic.cmd')
  writeFileSync(installCmd, [
    '@echo off',
    `whoami /groups > "${installGroups}" 2>&1`,
    'set ELECTRON_RUN_AS_NODE=',
    `start /wait "" "${setup}" /S /D=${installDir}`,
    'echo INSTALL_STARTED=%ERRORLEVEL% >> "' + installLog + '"',
    '',
  ].join('\r\n'), 'utf8')
  run('runas', ['/trustlevel:0x20000', installCmd])

  const before = await waitForStableInstall(180_000)
  if (before === undefined) throw new Error('NSIS perUser install did not finish or did not create the application directory')
  const installUnderLocalAppData = resolve(installDir).toLowerCase().startsWith(resolve(installSearch).toLowerCase())

  const launchCmd = join(publicRoot, 'launch-basic.cmd')
  writeFileSync(launchCmd, [
    '@echo off',
    `whoami /groups > "${runGroups}" 2>&1`,
    `set MCU_WORKSPACE_ROOT=${example}`,
    'set MCU_MODEL_PROVIDER=commandcode',
    'set MCU_MODEL_ID=deepseek/deepseek-v4.1-flash',
    'set ELECTRON_RUN_AS_NODE=',
    `"${join(installDir, 'McuStudio Harness.exe')}" --dsh-local-host --user-data-dir="${userData}" >> "${runLog}" 2>&1`,
    '',
  ].join('\r\n'), 'utf8')

  const startedAt = Date.now()
  run('runas', ['/trustlevel:0x20000', launchCmd])
  const dbPath = join(userData, 'mcu', 'operations.sqlite')
  const dbReady = await waitFor(() => existsSync(dbPath) && statSync(dbPath).size > 0, 120_000)
  const running = processCount(userData)
  const after = treeSummary(installDir)
  const database = dbReady ? { path: dbPath, bytes: statSync(dbPath).size } : null

  let schemaTables = []
  if (dbReady) {
    try {
      const { DatabaseSync } = await import('node:sqlite')
      const db = new DatabaseSync(dbPath, { readOnly: true })
      schemaTables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map(row => row.name)
      db.close()
    } catch (error) {
      schemaTables = [`unreadable: ${error instanceof Error ? error.message : String(error)}`]
    }
  }

  const verdict = {
    mode: 'nsis-peruser basic-user token install; not a separate standard-user account or perMachine/Program Files install',
    user: process.env.USERNAME,
    setup,
    installDir,
    installUnderLocalAppData,
    userData,
    projectRoot: example,
    basicUserProcessCount: running,
    database,
    schemaTables,
    installTree: { before, after, unchanged: before.digest === after.digest && before.files === after.files },
    installExitLog: existsSync(installLog) ? 'present' : 'missing',
    elapsedMs: Date.now() - startedAt,
  }
  verdict.verdict = installUnderLocalAppData && dbReady && running > 0 && before.digest === after.digest ? 'pass' : 'fail'
  writeFileSync(join(evidenceRoot, 'nsis-peruser.json'), `${JSON.stringify(verdict, null, 2)}\n`, 'utf8')
  console.log(JSON.stringify(verdict))

  killProcesses(userData)
  await sleep(1_000)

  // 静默卸载，避免污染本机 perUser 安装。
  const uninstaller = join(installDir, 'Uninstall McuStudio Harness.exe')
  if (existsSync(uninstaller)) {
    const uninstallCmd = join(publicRoot, 'uninstall-basic.cmd')
    writeFileSync(uninstallCmd, [
      '@echo off',
      `start /wait "" "${uninstaller}" /S`,
      '',
    ].join('\r\n'), 'utf8')
    run('runas', ['/trustlevel:0x20000', uninstallCmd])
    await waitFor(() => !existsSync(installDir), 90_000, 500)
  }
  return verdict.verdict === 'pass'
}

let ok = false
try {
  ok = await main()
} finally {
  killProcesses(userData)
  rmSync(publicRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
if (!ok) process.exit(1)
