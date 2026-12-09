/**
 * Windows 未签名 NSIS 打包入口。
 *
 * 顺序固定：清理旧编译产物 → 构建 Host 和 DSH 资产 → 仓库外 deploy 暂存生产应用
 * → 暂存清点 → electron-builder --win nsis。判定生产依赖范围的标准是**链接清点**，
 * 不是 deploy 命令的退出码；任何指回仓库或全局 store 的链接都视为失败。
 */

import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
} from 'node:fs'
import { delimiter, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listPackage } from '@electron/asar'
import { createRunTemp } from './lib/run-temp.mjs'
import { missingEmbeddedSkillFiles, stagedEmbeddedSkills } from './lib/embeddedskills-package.mjs'
import { cleanObsoleteDesktopArtifacts } from './lib/build-retention.mjs'
import { cleanDesktopBuild, missingKnowledgeFiles, missingVendorSkillFiles, obsoleteKnowledgeFiles, stageDesktopAccountEnv } from './lib/desktop-pack-files.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const builderConfig = 'apps/desktop/electron-builder.config.mjs'
const desktopPreload = 'lib/preload.bundle.cjs'
const shell = process.platform === 'win32'

const fail = (message) => {
  console.error(`DESKTOP_PACK_FAILED: ${message}`)
  process.exit(1)
}

const run = (command, args, env) =>
  spawnSync(command, args, { cwd: root, env: env ?? process.env, stdio: 'inherit', shell })

try { cleanDesktopBuild(root) }
catch (error) { fail(`could not clean desktop build output: ${error.message}`) }
for (const task of ['build', 'desktop:dsh:build']) {
  const result = run('pnpm', [task])
  if (result.status !== 0) fail(`pnpm ${task} failed (status ${result.status ?? 'unknown'})`)
}

for (const artifact of [
  'apps/desktop/lib/main.js',
  `apps/desktop/${desktopPreload}`,
  'dist/dsh/desktop/routes.json',
  'apps/agent-host/lib/entry.js',
  'apps/agent-host/lib/process.js',
  builderConfig,
]) {
  if (!existsSync(join(root, artifact))) {
    fail(`missing build artifact ${artifact}; run pnpm build first`)
  }
}

const { bundledVendorWorkspacePin, readVendorWorkspaceSnapshot, vendorWorkspaceResource } =
  await import('../apps/desktop/lib/vendor-workspace-snapshot.js')
const vendorWorkspaceSource = join(root, 'apps', 'desktop', 'resources', vendorWorkspaceResource)
try { readVendorWorkspaceSnapshot(vendorWorkspaceSource, bundledVendorWorkspacePin) }
catch (error) { fail(error.message) }

const temporary = createRunTemp('pack')
const stage = join(temporary.path, 'app')
process.once('exit', (code) => {
  if (code !== 0 && process.env.MCU_KEEP_PACK_STAGE === '1') {
    console.error(`DESKTOP_PACK_STAGE_KEPT ${stage}`)
    return
  }
  try {
    temporary.dispose()
  } catch (error) {
    console.warn(`DESKTOP_PACK_CLEANUP_FAILED ${error.message}`)
    if (code === 0) process.exitCode = 1
  }
})
mkdirSync(stage)
// 本机默认 store 的 projects/ 目录会触发 pnpm 11.1.3 在 Windows 上的 EPERM unlink；
// 用仓库外的独立 store 做冻结锁文件部署，避免污染/依赖全局 store 的残留链接。
const store = process.env.MCU_PACK_STORE_DIR ?? join(temporary.path, 'store')
console.log('DESKTOP_PACK_STAGE', stage)
console.log('DESKTOP_PACK_STORE', store)

// 1. 冻结锁文件的生产依赖暂存；--legacy 会重新解析依赖，禁止使用。
const deploy = run('pnpm', [
  '--filter', '@mcustudio/desktop',
  '--config.node-linker=hoisted',
  '--store-dir', store,
  'deploy', '--prod', stage,
])
if (deploy.status !== 0) {
  fail(`pnpm deploy --prod failed (status ${deploy.status ?? 'unknown'}); verify pnpm store permissions`)
}
try {
  cpSync(vendorWorkspaceSource, join(stage, vendorWorkspaceResource), { recursive: true })
  cpSync(join(root, 'apps', 'desktop', 'resources', 'vendor-index.json'), join(stage, 'vendor-index.json'))
  readVendorWorkspaceSnapshot(join(stage, vendorWorkspaceResource), bundledVendorWorkspacePin)
} catch (error) { fail(error.message) }
try {
  const index = JSON.parse(readFileSync(join(stage, 'vendor-index.json'), 'utf8'))
  if (index?.format !== 'mcustudio-vendor-index/1' || !Array.isArray(index.vendors)
    || index.vendors.some(entry => typeof entry?.vendor !== 'string' || typeof entry?.name !== 'string'
      || typeof entry?.repository !== 'string' || !/^https:\/\//iu.test(entry.repository)
      || (entry.catalog !== undefined && (typeof entry.catalog !== 'string' || !/^https:\/\//iu.test(entry.catalog))))) {
    fail('vendor-index.json is invalid')
  }
} catch (error) { fail(`vendor-index.json is invalid: ${error.message}`) }
const obsolete = obsoleteKnowledgeFiles(stage)
if (obsolete.length > 0) fail(`obsolete knowledge files in stage: ${obsolete.join(', ')}`)
const missing = missingKnowledgeFiles(stage)
if (missing.length > 0) fail(`missing knowledge files in stage: ${missing.join(', ')}`)
const missingVendorSkills = missingVendorSkillFiles(stage)
if (missingVendorSkills.length > 0) fail(`missing vendor Skill files in stage: ${missingVendorSkills.join(', ')}`)
let accountEnv
try { accountEnv = stageDesktopAccountEnv(stage, join(root, '.env')) }
catch (error) { fail(error.message) }

// Only route-addressable production assets are staged; no preview or source maps.
const localAssets = join(root, 'dist', 'dsh')
const dshAssets = join(localAssets, 'desktop')
const routes = JSON.parse(readFileSync(join(dshAssets, 'routes.json'), 'utf8'))
const dshStage = join(stage, 'dsh-desktop')
mkdirSync(dshStage)
cpSync(join(dshAssets, 'routes.json'), join(dshStage, 'routes.json'))
for (const { file } of Object.values(routes.files)) {
  if (!/^[a-f0-9]{64}$/.test(file)) fail('Invalid DSH asset filename')
  cpSync(join(dshAssets, file), join(dshStage, file))
}

// 2. 许可随产物交付。
cpSync(join(root, 'THIRD_PARTY_NOTICES.md'), join(stage, 'THIRD_PARTY_NOTICES.md'))
cpSync(join(localAssets, 'licenses'), join(stage, 'LICENSES'), { recursive: true })

// Coding 搜索使用的受控 ripgrep 随产物交付；优先显式 MCU_RG_PATH，其次打包机 PATH。
const findOnPath = (name) => {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    const candidate = join(directory, name)
    if (directory.trim() !== '' && existsSync(candidate)) return candidate
  }
  return undefined
}
const rgSource = process.env.MCU_RG_PATH?.trim() || findOnPath('rg.exe') || findOnPath('rg')
if (rgSource !== undefined && existsSync(rgSource)) {
  cpSync(rgSource, join(stage, process.platform === 'win32' ? 'rg.exe' : 'rg'))
  console.log('DESKTOP_PACK_RG', rgSource)
} else {
  console.warn('DESKTOP_PACK_RG_MISSING: search will report unavailable until MCU_RG_PATH is set for the packaged app')
}

// 3. 链接清点：暂存目录必须自包含。
function verifyStage() {
  const errors = []
  const modules = join(stage, 'node_modules')
  if (!existsSync(modules)) return ['staging node_modules is missing']
  const stageReal = realpathSync(stage)
  const rootReal = realpathSync(root)

  const links = []
  const walk = (dir, depth) => {
    if (depth > 2) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isSymbolicLink()) links.push(path)
      else if (entry.isDirectory()) walk(path, depth + 1)
    }
  }
  walk(modules, 0)
  for (const link of links) {
    let target
    try {
      target = realpathSync(link)
    } catch {
      errors.push(`broken link ${relative(stage, link)}`)
      continue
    }
    if (target.startsWith(rootReal) || target === rootReal) {
      errors.push(`link escapes stage into repo: ${relative(stage, link)} -> ${target}`)
    }
    if (target.includes(`${sep}.pnpm${sep}store${sep}`) || target.includes(`${sep}pnpm${sep}store${sep}`)) {
      errors.push(`link points at the global pnpm store: ${relative(stage, link)} -> ${target}`)
    }
  }

  const pnpmDir = join(modules, '.pnpm')
  if (existsSync(pnpmDir) && !realpathSync(pnpmDir).startsWith(stageReal)) {
    errors.push('.pnpm virtual store is outside the staging directory')
  }

  // 工作区包是纯 ESM（exports 只有 import 条件），CJS require.resolve 会误报。
  // 在 stage 目录里起一个 ESM 子进程做真实解析（-e 模块的 URL 以 cwd 为基准）。
  const packageNames = [
    '@mcustudio/board',
    '@mcustudio/desktop-host/entry',
    '@mcustudio/desktop-protocol',
    '@mcustudio/workspace-fs',
    '@earendil-works/pi-coding-agent',
    'koffi',
    '7z-wasm',
    'node-pty',
    '@xterm/headless',
    '@xterm/addon-serialize',
  ]
  const probeScript = `for (const name of ${JSON.stringify(packageNames)}) {
  try { console.log('RESOLVE ' + name + ' ' + import.meta.resolve(name)) }
  catch (error) { console.log('FAIL ' + name + ' ' + error.code) }
}`
  const probe = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', probeScript],
    { cwd: stage, encoding: 'utf8' },
  )
  const lines = (probe.stdout ?? '').split(/\r?\n/)
  for (const name of packageNames) {
    const line = lines.find((entry) => entry.startsWith(`RESOLVE ${name} `))
    if (line === undefined) {
      errors.push(`${name} cannot be resolved from the stage: ${lines.find((entry) => entry.startsWith(`FAIL ${name} `)) ?? 'no probe output'}`)
      continue
    }
    try {
      const resolved = fileURLToPath(line.slice(`RESOLVE ${name} `.length))
      if (!resolved.startsWith(stageReal)) errors.push(`${name} resolves outside the stage: ${resolved}`)
    } catch (error) {
      errors.push(`${name} resolved to a non-file URL: ${error.message ?? String(error)}`)
    }
  }
  return errors
}

const issues = verifyStage()
for (const path of missingEmbeddedSkillFiles(join(stage, stagedEmbeddedSkills))) issues.push(`embeddedskills staging file missing: ${path}`)
if (issues.length > 0) {
  for (const issue of issues) console.error(`- ${issue}`)
  fail(`staging link audit found ${issues.length} issue(s)`)
}
console.log('DESKTOP_PACK_STAGE_OK link audit passed')

// 4. 打包未签名 NSIS，保留 unpacked 目录供产物清点。
// 同卷重命名旧产物而不是让 electron-builder 清空它：清空会触发宿主的批量删除保护。
const output = join(root, 'dist', 'desktop', 'win-unpacked')
const desktopOutput = join(root, 'dist', 'desktop')
if (existsSync(output)) {
  const previous = join(desktopOutput, `win-unpacked-prev-${Date.now()}`)
  renameSync(output, previous)
  console.log('DESKTOP_PACK_PREVIOUS_OUTPUT_MOVED', previous)
}
const pack = run(
  'pnpm',
  ['exec', 'electron-builder', '--config', builderConfig, '--win', 'nsis', '--publish', 'never'],
  { ...process.env, MCU_DESKTOP_STAGE: stage },
)
if (pack.status !== 0) fail(`electron-builder failed (status ${pack.status ?? 'unknown'})`)

// 5. 产物清点：同时检查物理目录和 ASAR 索引。
if (!existsSync(output)) fail(`missing ${output}`)
const resources = join(output, 'resources')
const archive = join(resources, 'app.asar')
if (!existsSync(archive)) fail('packaged output is missing resources/app.asar')
const archiveEntries = new Set(listPackage(archive).map(path => path.replaceAll('\\', '/').replace(/^\//u, '')))
const files = []
const collect = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) collect(path)
    else files.push(path)
  }
}
collect(output)
// 5. 产物清点：只把本项目工作区包的源码/测试与构建残留视为违规；
// 第三方 npm 包自带 src/ 属正常内容（例如 @anthropic-ai/sdk）。
const forbidden = [...files, ...Array.from(archiveEntries, path => join(archive, path))].filter(file => {
  const rel = relative(output, file)
  if (rel.endsWith('.tsbuildinfo') || rel.includes(`${sep}test-results${sep}`)) return true
  const own = `${sep}node_modules${sep}@mcustudio${sep}`
  if (!rel.includes(own)) return false
  return /(^|[\\/])(src|tests)[\\/]/.test(rel) || rel.endsWith('.ts') || rel.endsWith('.map')
})
if (forbidden.length > 0) {
  for (const file of forbidden.slice(0, 10)) console.error(`- ${relative(output, file)}`)
  fail(`packaged output contains ${forbidden.length} source/test file(s)`)
}
for (const required of ['lib/main.js', desktopPreload, 'THIRD_PARTY_NOTICES.md',
  'node_modules/@mcustudio/board/lib/index.js',
  'node_modules/@mcustudio/desktop-host/lib/process.js',
  'node_modules/@mcustudio/workspace-fs/lib/index.js']) {
  if (!archiveEntries.has(required)) fail(`resources/app.asar is missing ${required}`)
}
if (archiveEntries.has(stagedEmbeddedSkills)) fail('embeddedskills must be shipped outside resources/app.asar')
if (archiveEntries.has(vendorWorkspaceResource)) fail('vendor workspace template must be shipped outside resources/app.asar')
try { readVendorWorkspaceSnapshot(join(resources, vendorWorkspaceResource), bundledVendorWorkspacePin) }
catch (error) { fail(error.message) }
const missingSkills = missingEmbeddedSkillFiles(join(resources, 'embeddedskills'))
if (missingSkills.length > 0) fail(`packaged output is missing embeddedskills files: ${missingSkills.join(', ')}`)
if (!archiveEntries.has('node_modules/@mcustudio/desktop-host/resources/vendor-skills/produce-mcu-knowledge/SKILL.md')) {
  fail('resources/app.asar is missing the bundled vendor production Skill')
}
const packagedAccountEnv = join(resources, '.env')
if (accountEnv === undefined) {
  if (existsSync(packagedAccountEnv)) fail('packaged resources/.env exists without a configured account endpoint')
} else if (!existsSync(packagedAccountEnv)
  || readFileSync(packagedAccountEnv, 'utf8') !== readFileSync(join(stage, 'desktop-account.env'), 'utf8')) {
  fail('packaged resources/.env is missing or differs from the staged account configuration')
}

try {
  for (const name of cleanObsoleteDesktopArtifacts(desktopOutput)) {
    console.log('DESKTOP_PACK_STALE_OUTPUT_REMOVED', join(desktopOutput, name))
  }
} catch (error) {
  fail(`could not remove obsolete desktop artifacts: ${error.message}`)
}

console.log(`DESKTOP_PACK_OK ${files.length} files in ${output}`)
