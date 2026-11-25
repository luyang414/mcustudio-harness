/**
 * Windows 未签名 NSIS 打包入口。
 *
 * 顺序固定：构建 Host 和 DSH 资产 → 仓库外 deploy 暂存生产应用
 * → 链接清点 → electron-builder --win nsis。判定生产依赖范围的标准是**链接清点**，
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
  rmSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRunTemp } from './lib/run-temp.mjs'
import { missingEmbeddedSkillFiles } from './lib/embeddedskills-package.mjs'
import { stalePreviousBuilds } from './lib/build-retention.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const builderConfig = 'apps/desktop/electron-builder.config.mjs'
const desktopPreload = 'lib/preload.bundle.cjs'
const shell = process.platform === 'win32'
// 知识能力是受控可选项：默认普通 Windows 出包不暂存、不要求、不内置知识资源。
// 显式设置 MCU_KNOWLEDGE_PACK=1 才走固定运行时锁与仓库内执行器副本的受控构建。
const knowledgePack = process.env.MCU_KNOWLEDGE_PACK === '1'
const require = createRequire(import.meta.url)
const tsxCli = require.resolve('tsx/cli')
/** 知识资源脚本：暂存与核验都必须走同一个入口（scripts/knowledge-resources.ts）。 */
const knowledgeScript = join(root, 'scripts', 'knowledge-resources.ts')

const fail = (message) => {
  console.error(`DESKTOP_PACK_FAILED: ${message}`)
  process.exit(1)
}

const run = (command, args, env) =>
  spawnSync(command, args, { cwd: root, env: env ?? process.env, stdio: 'inherit', shell })

const runKnowledge = (args) => spawnSync(process.execPath, [tsxCli, knowledgeScript, ...args], {
  cwd: root,
  env: process.env,
  stdio: 'inherit',
})

for (const artifact of [
  'apps/desktop/lib/main.js',
  `apps/desktop/${desktopPreload}`,
  '.dsh-reference/local-dist/desktop/routes.json',
  'apps/agent-host/lib/entry.js',
  'apps/agent-host/lib/process.js',
  'apps/operation-host/lib/process.js',
  'scripts/knowledge-resources.ts',
  builderConfig,
]) {
  if (!existsSync(join(root, artifact))) {
    fail(`missing build artifact ${artifact}; run pnpm build first`)
  }
}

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
  '--filter', '@agent-desktop/desktop',
  '--config.node-linker=hoisted',
  '--store-dir', store,
  'deploy', '--prod', stage,
])
if (deploy.status !== 0) {
  fail(`pnpm deploy --prod failed (status ${deploy.status ?? 'unknown'}); verify pnpm store permissions`)
}

// Only route-addressable production assets are staged; no preview or source maps.
const localAssets = join(root, '.dsh-reference', 'local-dist')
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

// 3. 知识能力资源（可选）：固定受管 Python、依赖、仓库内执行器副本与三层 Skill。
// 普通出包不进入这一段；受控构建才由 scripts/knowledge-resources.ts 暂存并核验，
// 缺固定发行物时直接失败，而不是打一个没有知识运行时的安装包。
if (knowledgePack) {
  const knowledgeTarget = join(stage, 'knowledge')
  const stageKnowledge = runKnowledge(['stage', '--target', knowledgeTarget])
  if (stageKnowledge.status !== 0) {
    fail(`knowledge resource staging failed (status ${stageKnowledge.status ?? 'unknown'}); run pnpm knowledge:resources:fetch first`)
  }
  const stageVerify = runKnowledge(['verify', '--resources', knowledgeTarget])
  if (stageVerify.status !== 0) fail('staged knowledge resources did not pass verification')
  console.log('DESKTOP_PACK_KNOWLEDGE_OK staged and verified from the pinned runtime lock')
} else {
  console.log('DESKTOP_PACK_KNOWLEDGE_SKIPPED MCU_KNOWLEDGE_PACK is not 1; this installer carries no knowledge resources')
}

// 4. 链接清点：暂存目录必须自包含。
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
    '@agent-desktop/desktop-host/entry',
    '@agent-desktop/operation-host/process',
    '@agent-desktop/desktop-protocol',
    '@earendil-works/pi-coding-agent',
    'koffi',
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
for (const path of missingEmbeddedSkillFiles(stage)) issues.push(`embeddedskills staging file missing: ${path}`)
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
// 只留最近一份历史 unpacked 供回滚；更早的每次出包都清理，避免 dist 无限膨胀。
// 删除失败（宿主删除保护/权限）不阻断出包，只告警。
const staleBuilds = stalePreviousBuilds(
  existsSync(desktopOutput)
    ? readdirSync(desktopOutput, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : [],
  1,
)
for (const name of staleBuilds) {
  const stalePath = join(desktopOutput, name)
  try {
    rmSync(stalePath, { recursive: true, force: true })
    console.log('DESKTOP_PACK_STALE_OUTPUT_REMOVED', stalePath)
  } catch (error) {
    console.warn(`DESKTOP_PACK_STALE_OUTPUT_KEEP ${stalePath}: ${error instanceof Error ? error.message : String(error)}`)
  }
}
const pack = run(
  'pnpm',
  ['exec', 'electron-builder', '--config', builderConfig, '--win', 'nsis', '--publish', 'never'],
  { ...process.env, MCU_DESKTOP_STAGE: stage },
)
if (pack.status !== 0) fail(`electron-builder failed (status ${pack.status ?? 'unknown'})`)

// 5. 产物清点：排除源码、测试与外部链接。
if (!existsSync(output)) fail(`missing ${output}`)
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
const forbidden = files.filter((file) => {
  const rel = relative(output, file)
  if (rel.endsWith('.tsbuildinfo') || rel.includes(`${sep}test-results${sep}`)) return true
  const own = `${sep}node_modules${sep}@agent-desktop${sep}`
  if (!rel.includes(own)) return false
  return /(^|[\\/])(src|tests)[\\/]/.test(rel) || rel.endsWith('.ts') || rel.endsWith('.map')
})
if (forbidden.length > 0) {
  for (const file of forbidden.slice(0, 10)) console.error(`- ${relative(output, file)}`)
  fail(`packaged output contains ${forbidden.length} source/test file(s)`)
}
for (const required of [desktopPreload, 'THIRD_PARTY_NOTICES.md']) {
  if (!existsSync(join(output, 'resources', 'app', required))) {
    fail(`packaged output is missing ${required}`)
  }
}
const missingSkills = missingEmbeddedSkillFiles(join(output, 'resources', 'app'))
if (missingSkills.length > 0) fail(`packaged output is missing embeddedskills files: ${missingSkills.join(', ')}`)

// 6. 受控知识包的安装产物核验：入口、哈希、运行时隔离、离线执行器。
// 本机有 local_only 样本时把 context/facts/assess 也跑一遍（MCU_KB_SAMPLE_ROOT）。
if (knowledgePack) {
  const installedKnowledge = join(output, 'resources', 'knowledge')
  const sampleRoot = process.env.MCU_KB_SAMPLE_ROOT?.trim()
  const verifyArgs = ['verify', '--resources', installedKnowledge, ...(sampleRoot === undefined || sampleRoot === '' ? [] : ['--sample', sampleRoot])]
  const installedVerify = runKnowledge(verifyArgs)
  if (installedVerify.status !== 0) fail('packaged knowledge resources did not pass verification')
  console.log(`DESKTOP_PACK_KNOWLEDGE_VERIFIED ${installedKnowledge}`)
}
console.log(`DESKTOP_PACK_OK ${files.length} files in ${output}`)
