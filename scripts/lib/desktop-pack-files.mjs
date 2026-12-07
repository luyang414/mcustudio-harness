import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'

export function stageDesktopAccountEnv(stage, envFile) {
  const base = existsSync(envFile)
    ? parseEnv(readFileSync(envFile, 'utf8')).MCU_ACCOUNT_API_BASE?.trim()
    : undefined
  if (!base) throw new Error('打包需要在仓库根 .env 中设置 MCU_ACCOUNT_API_BASE')
  const url = URL.parse(base)
  if (url === null || !['http:', 'https:'].includes(url.protocol)
    || url.username || url.password || url.href.includes('?') || url.href.includes('#')) {
    throw new Error('MCU_ACCOUNT_API_BASE 必须是无账号、查询参数和片段的 HTTP 或 HTTPS 地址')
  }
  writeFileSync(join(stage, 'desktop-account.env'), `MCU_ACCOUNT_API_BASE=${url.href}\n`, { flag: 'wx' })
}

export function cleanDesktopBuild(root) {
  const repo = realpathSync.native(root)
  for (const project of ['apps/desktop', 'apps/agent-host', 'packages/agent-host', 'packages/board', 'packages/desktop-protocol', 'packages/workspace-fs']) {
    // Incremental tsc builds leave the output of deleted sources behind.
    const directory = join(repo, project)
    if (realpathSync.native(directory) !== directory) throw new Error(`Unexpected project path: ${directory}`)
    const output = join(directory, 'lib')
    const stat = lstatSync(output, { throwIfNoEntry: false })
    if (stat !== undefined) {
      if (!stat.isDirectory() || realpathSync.native(output) !== output) throw new Error(`Unexpected build output: ${output}`)
      rmSync(output, { recursive: true })
    }
    rmSync(join(directory, 'tsconfig.tsbuildinfo'), { force: true })
  }
}

export function obsoleteKnowledgeFiles(stage) {
  const host = 'node_modules/@mcustudio/desktop-host'
  const retiredModules = [
    ...['knowledge-browser-contract', 'knowledge-browser', 'knowledge-resources'].map(name => `lib/${name}`),
    ...['assets', 'binding', 'contexts', 'executor', 'history', 'protocol', 'runtime', 'settings', 'usart-pin-edit']
      .map(name => `${host}/lib/knowledge/${name}`),
    'node_modules/@mcustudio/desktop-protocol/lib/project-knowledge',
  ]
  return [
    'node_modules/@mcustudio/knowledge-assets',
    'resources/knowledge-engine',
    `${host}/resources/knowledge-engine`,
    ...retiredModules.flatMap(module => ['.js', '.js.map', '.d.ts', '.d.ts.map'].map(extension => module + extension)),
  ].filter(path => lstatSync(join(stage, path), { throwIfNoEntry: false }) !== undefined)
}

export function missingKnowledgeFiles(stage) {
  const host = 'node_modules/@mcustudio/desktop-host'
  return [`${host}/lib/knowledge/query-executor.js`, `${host}/resources/knowledge-reviews.json`]
    .filter(path => !existsSync(join(stage, path)))
}

export function missingVendorSkillFiles(stage) {
  const host = 'node_modules/@mcustudio/desktop-host'
  return [`${host}/resources/vendor-skills/produce-mcu-knowledge/SKILL.md`]
    .filter(path => !existsSync(join(stage, path)))
}
