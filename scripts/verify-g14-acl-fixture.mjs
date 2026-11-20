#!/usr/bin/env node
/**
 * G14-C4 ACL 夹具：把发布文件集复制到 deny-write 的“受保护安装目录”，用
 * `runas /trustlevel:0x20000`（Basic User 令牌）启动真实应用，验证：
 * - 受限令牌对安装目录无写权限；
 * - 应用仍能启动，并把数据库写到可写 userData；
 * - 应用运行期间安装目录文件集不变。
 *
 * 这不是 NSIS 安装轮：没有把安装包装到 Program Files，也没有切换真实标准用户账户；
 * 结论按“夹具轮”记录，不宣称完整 C4 通过。
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const appSource = join(root, 'dist', 'desktop', 'win-unpacked')
if (!existsSync(appSource)) throw new Error('dist/desktop/win-unpacked is missing; run pnpm desktop:pack:win first')
const sourceSdk = process.env['MCU_S3_SDK'] ?? 'D:/Data/Puya/PY32F072/sdk/PY32F072_Firmware_V1.1.4'
const relativeProject = 'Projects/PY32F072-STK/Example/EXTI/EXTI_ToggleLed_IT'
const evidenceRoot = resolve(process.env['MCU_G14_EVIDENCE'] ?? join(root, 'dist', 'evidence', 'g14', 'acl-fixture'))
mkdirSync(evidenceRoot, { recursive: true })

const publicRoot = join(process.env['PUBLIC'] ?? 'C:/Users/Public', 'mcu-acl-fixture')
const installDir = join(publicRoot, 'app')
const userData = join(publicRoot, 'userdata')
const projectRoot = join(publicRoot, 'project')
const logPath = join(evidenceRoot, 'basic-user-run.log')
const whoamiPath = join(evidenceRoot, 'basic-user-groups.txt')

function run(command, args) {
  return spawnSync(command, args, { encoding: 'utf8', windowsHide: true })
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
      digest.update(`${relative(directory, path).replace(/\\/gu, '/')}\0${stat.size}\n`)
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

async function main() {
  rmSync(publicRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  mkdirSync(userData, { recursive: true })
  mkdirSync(projectRoot, { recursive: true })
  const example = copyProject()
  console.log('copying packaged app ...')
  cpSync(appSource, installDir, { recursive: true })
  const before = treeSummary(installDir)

  // 模拟受保护安装目录：Users 只有读/执行，Administrators/SYSTEM 可写。
  // 当前令牌属于 Administrators 的 deny-only 组、实际按 Users 生效。
  const aclSet = run('icacls', [installDir, '/inheritance:r',
    '/grant:r', 'Users:(OI)(CI)(RX)',
    '/grant:r', 'SYSTEM:(OI)(CI)(F)',
    '/grant:r', 'Administrators:(OI)(CI)(F)'])
  if (aclSet.status !== 0) throw new Error(`icacls set failed: ${aclSet.stderr || aclSet.stdout}`)
  const acl = run('icacls', [installDir])
  writeFileSync(join(evidenceRoot, 'install-acl.txt'), acl.stdout ?? '', 'utf8')

  // 当前令牌（与 Basic User 同账户 SID）必须已经无法在安装目录创建文件。
  let writeBlocked = false
  try {
    writeFileSync(join(installDir, 'probe-write.txt'), 'x')
  } catch {
    writeBlocked = true
  }
  if (!writeBlocked) throw new Error('install directory is still writable after deny ACL')

  const launcher = join(publicRoot, 'launch-basic.cmd')
  writeFileSync(launcher, [
    '@echo off',
    `whoami /groups > "${whoamiPath}" 2>&1`,
    `set MCU_WORKSPACE_ROOT=${example}`,
    `set MCU_MODEL_PROVIDER=commandcode`,
    `set MCU_MODEL_ID=deepseek/deepseek-v4.1-flash`,
    'set ELECTRON_RUN_AS_NODE=',
    `"${join(installDir, 'McuStudio Harness.exe')}" --dsh-local-host --user-data-dir="${userData}" >> "${logPath}" 2>&1`,
    '',
  ].join('\r\n'), 'utf8')

  const startedAt = Date.now()
  console.log('launching packaged app as Basic User ...')
  run('runas', ['/trustlevel:0x20000', launcher])
  const dbPath = join(userData, 'mcu', 'operations.sqlite')
  let dbReady = false
  while (Date.now() - startedAt < 60_000) {
    if (existsSync(dbPath) && statSync(dbPath).size > 0) { dbReady = true; break }
    await new Promise(resolveSleep => setTimeout(resolveSleep, 500))
  }
  const after = treeSummary(installDir)
  const running = processCount(userData)
  const db = existsSync(dbPath) ? { path: dbPath, bytes: statSync(dbPath).size } : null

  const verdict = {
    mode: 'acl-fixture (Basic User token + deny-write install dir; not an NSIS Program Files install)',
    user: process.env.USERNAME,
    installDir,
    userData,
    writeBlocked,
    basicUserProcessCount: running,
    database: db,
    installTree: { before, after, unchanged: before.digest === after.digest && before.files === after.files },
    verdict: writeBlocked && dbReady && running > 0 && before.digest === after.digest ? 'pass' : 'fail',
    elapsedMs: Date.now() - startedAt,
  }
  writeFileSync(join(evidenceRoot, 'acl-fixture.json'), `${JSON.stringify(verdict, null, 2)}\n`, 'utf8')
  console.log(JSON.stringify(verdict))
  killProcesses(userData)
  await new Promise(resolveSleep => setTimeout(resolveSleep, 1_000))
  return verdict.verdict === 'pass'
}

let ok = false
try {
  ok = await main()
} finally {
  run('icacls', [installDir, '/reset'])
  rmSync(publicRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
if (!ok) process.exit(1)
