import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { isPathInside, optionalAbsolutePath } from '@agent-desktop/agent-host/path-safety'

/** 桌面端所有可写路径的唯一来源。Electron profile 与应用数据根分开。 */
export interface AppPaths {
  readonly home: string
  readonly electronProfile: string
  readonly workspacesIndex: string
  readonly projectRootsIndex: string
  readonly sessionStateDir: string
  readonly mcpTrustFile: string
  readonly permissionGrantsFile: string
  readonly projectResourceGrantsFile: string
  readonly settingsDocumentDir: string
  readonly knowledgeDir: string
  readonly knowledgeAssetsDir: string
  readonly draftsDir: string
  readonly credentialsDir: string
  readonly logsDir: string
  readonly embeddedSkillsDir: string
  readonly evidenceKeyDir: string
  readonly backupsDir: string
  readonly cacheDir: string
  readonly migrationMarker: string
}

/** 旧版本可能使用的 userData 根；用于一次性复制，不删除。 */
export function legacyUserDataRoots(appData: string): string[] {
  return [
    join(appData, 'McuStudio Harness'),
    join(appData, '@agent-desktop', 'desktop'),
    join(appData, 'agent-desktop'),
  ].map(root => resolve(root))
}

function userDataDirFromArgv(argv: readonly string[] | undefined): string | undefined {
  const prefix = '--user-data-dir='
  const value = argv?.find(argument => argument.startsWith(prefix))?.slice(prefix.length)
  return value === undefined || value === '' ? undefined : optionalAbsolutePath('--user-data-dir', value)
}

export function resolveAppPaths(input: {
  readonly appData: string
  readonly userHome?: string
  readonly env?: NodeJS.ProcessEnv
  readonly argv?: readonly string[]
}): AppPaths {
  const env = input.env ?? process.env
  const electronProfile = optionalAbsolutePath('MCU_ELECTRON_PROFILE', env.MCU_ELECTRON_PROFILE)
    ?? userDataDirFromArgv(input.argv)
    ?? join(resolve(input.appData), 'McuStudio Harness')
  // E2E 通过 --user-data-dir 隔离 profile，并把偏好/工作区索引写在 profile 根；
  // 生产环境的长期数据仍使用 MCUSTUDIO_HOME，默认 ~/.mcustudio-harness。
  const home = optionalAbsolutePath('MCUSTUDIO_HOME', env.MCUSTUDIO_HOME)
    ?? (env.MCU_DESKTOP_E2E === '1' ? electronProfile : join(input.userHome ?? homedir(), '.mcustudio-harness'))
  return {
    home,
    electronProfile,
    workspacesIndex: join(home, 'workspaces.json'),
    projectRootsIndex: join(home, 'mcu-project-roots.json'),
    sessionStateDir: home,
    mcpTrustFile: join(home, 'mcp-trust.json'),
    permissionGrantsFile: join(home, 'permission-grants.json'),
    projectResourceGrantsFile: join(home, 'project-resource-grants.json'),
    settingsDocumentDir: home,
    knowledgeDir: join(home, 'knowledge'),
    knowledgeAssetsDir: join(home, 'knowledge', 'assets'),
    draftsDir: join(home, 'drafts'),
    credentialsDir: join(home, 'credentials'),
    logsDir: join(home, 'logs'),
    embeddedSkillsDir: join(home, 'embeddedskills'),
    evidenceKeyDir: join(home, 'secrets'),
    backupsDir: join(home, 'backups'),
    cacheDir: join(home, 'cache'),
    migrationMarker: join(home, 'migration.json'),
  }
}

/** 工程根不能包含、也不能位于应用数据根或 Electron profile 内。 */
export function assertWorkspaceRootOutsideData(workspaceRoot: string, paths: AppPaths): void {
  if (isPathInside(workspaceRoot, paths.home) || isPathInside(paths.home, workspaceRoot)) {
    throw new Error('Workspace must not contain or be inside MCUSTUDIO_HOME')
  }
  if (isPathInside(workspaceRoot, paths.electronProfile) || isPathInside(paths.electronProfile, workspaceRoot)) {
    throw new Error('Workspace must not contain or be inside the Electron profile')
  }
}

/**
 * 创建应用数据根、Electron profile 和日志目录；`app.setPath` 要求 profile 已存在。
 * 其余目录按需创建，避免仅启动就生成空的 credentials/knowledge 等目录。
 */
export function prepareAppPaths(paths: AppPaths): void {
  for (const path of [paths.home, paths.electronProfile, paths.logsDir]) {
    mkdirSync(path, { recursive: true })
  }
}

function copyFile(source: string, target: string): boolean {
  if (!existsSync(source) || existsSync(target)) return false
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(source, target)
  return true
}

function copyDirectory(source: string, target: string): void {
  if (!existsSync(source)) return
  mkdirSync(target, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name)
    const to = join(target, entry.name)
    if (entry.isDirectory()) copyDirectory(from, to)
    else if (entry.isFile() && !existsSync(to)) copyFileSync(from, to)
  }
}

function copyPath(source: string, target: string): void {
  if (!existsSync(source)) return
  if (statSync(source).isDirectory()) copyDirectory(source, target)
  else if (!existsSync(target)) copyFile(source, target)
}

/** 发布单个文件：先写目标目录内的临时文件再 rename，崩溃不会留下半截目标。 */
function publishFile(source: string, target: string): void {
  // 已完成且大小一致的旧文件保留；半截文件用 staging 原子替换。
  if (existsSync(target) && statSync(target).size === statSync(source).size) return
  mkdirSync(dirname(target), { recursive: true })
  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`
  copyFileSync(source, temporary)
  renameSync(temporary, target)
}

function publishDirectory(source: string, target: string): void {
  if (!existsSync(source)) return
  mkdirSync(target, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name)
    const to = join(target, entry.name)
    if (entry.isDirectory()) publishDirectory(from, to)
    else if (entry.isFile()) publishFile(from, to)
  }
}

/** Chromium 顶层 profile 目录整体发布：先复制到同级临时目录，成功后再 rename。 */
function publishNewPath(source: string, target: string): void {
  if (!existsSync(source) || existsSync(target)) return
  if (statSync(source).isFile()) {
    publishFile(source, target)
    return
  }
  const temporary = `${target}.migration-${process.pid}-${Date.now()}`
  try {
    copyDirectory(source, temporary)
    renameSync(temporary, target)
  } catch (error) {
    rmSync(temporary, { recursive: true, force: true })
    throw error
  }
}

function readJson(path: string): unknown {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return undefined }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function array(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined
}

function keyOf(name: string, value: unknown): string {
  if (typeof value === 'string') return value
  const row = record(value)
  if (row === undefined) return JSON.stringify(value)
  if (name === 'workspaces.json') return typeof row['path'] === 'string' ? row['path'] : JSON.stringify(value)
  if (name === 'permission-grants.json') return `${String(row['workspaceId'])}:${String(row['sessionId'])}`
  if (name === 'mcp-trust.json') return `${String(row['workspaceId'])}:${String(row['serverId'])}:${String(row['configHash'])}`
  if (name === 'project-resource-grants.json') return String(row['root'])
  return JSON.stringify(value)
}

function mergeArrays(name: string, current: unknown[], incoming: unknown[]): unknown[] {
  const seen = new Set(current.map(value => keyOf(name, value)))
  const merged = [...current, ...incoming.filter(value => {
    const key = keyOf(name, value)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })]
  // 与 LocalWorkspaces 的 MAX_SAVED 保持一致；超限文件会被整体忽略，等于丢索引。
  return name === 'workspaces.json' ? merged.slice(0, 200) : merged
}

function mergeValue(name: string, current: unknown, incoming: unknown): unknown {
  const currentArray = array(current)
  const incomingArray = array(incoming)
  if (currentArray !== undefined && incomingArray !== undefined) return mergeArrays(name, currentArray, incomingArray)
  const currentRecord = record(current)
  const incomingRecord = record(incoming)
  if (currentRecord !== undefined && incomingRecord !== undefined) {
    if (name === 'session-state.json') {
      return {
        ...incomingRecord, ...currentRecord,
        pinnedSessionIds: mergeArrays(name, array(currentRecord['pinnedSessionIds']) ?? [], array(incomingRecord['pinnedSessionIds']) ?? []),
        archivedSessionIds: mergeArrays(name, array(currentRecord['archivedSessionIds']) ?? [], array(incomingRecord['archivedSessionIds']) ?? []),
      }
    }
    if (name === 'permission-grants.json' || name === 'mcp-trust.json') {
      return {
        ...incomingRecord, ...currentRecord,
        grants: mergeArrays(name, array(currentRecord['grants']) ?? [], array(incomingRecord['grants']) ?? []),
      }
    }
    if (name === 'project-resource-grants.json') {
      return {
        ...incomingRecord, ...currentRecord,
        workspaces: mergeArrays(name, array(currentRecord['workspaces']) ?? [], array(incomingRecord['workspaces']) ?? []),
      }
    }
    return { ...incomingRecord, ...currentRecord }
  }
  return current ?? incoming
}

function atomicWrite(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temporary, text, 'utf8')
  renameSync(temporary, path)
}

function filesIn(root: string, relative = '', result = new Map<string, number>()): Map<string, number> {
  const absolute = relative === '' ? root : join(root, relative)
  if (!existsSync(absolute)) return result
  const stats = statSync(absolute)
  if (stats.isFile()) {
    result.set(relative, stats.size)
    return result
  }
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const next = relative === '' ? entry.name : join(relative, entry.name)
    if (entry.isDirectory()) filesIn(root, next, result)
    else if (entry.isFile()) result.set(next, statSync(join(root, next)).size)
  }
  return result
}

/** 发布后逐文件核对，防止只复制一半就写完成标记。 */
function assertPublished(source: string, target: string): void {
  for (const [relative, size] of filesIn(source)) {
    const published = join(target, relative)
    if (!existsSync(published) || statSync(published).size !== size) {
      throw new Error(`migration publication is incomplete: ${relative}`)
    }
  }
}

type MigrationMarker = {
  version: 1
  status: 'staging' | 'complete'
  startedAt?: number
  completedAt?: number
  sources?: string[]
  copied?: string[]
  fileCount?: number
  digest?: string
}

function stagingIntegrity(root: string): { fileCount: number; digest: string } {
  const files = filesIn(root)
  const manifest = [...files].sort(([left], [right]) => left.localeCompare(right))
    .map(([relative, size]) => `${relative}\0${size}\n`).join('')
  return { fileCount: files.size, digest: createHash('sha256').update(manifest).digest('hex') }
}

function readMarker(path: string): MigrationMarker | undefined {
  const value = readJson(path)
  const row = record(value)
  if (row?.['version'] !== 1) return undefined
  if (row['status'] === 'staging') return row as MigrationMarker
  // 没有完整性字段的 complete 视为半截标记，不能据此跳过迁移。
  if (row['status'] !== 'complete' || typeof row['completedAt'] !== 'number'
    || !Number.isInteger(row['fileCount']) || (row['fileCount'] as number) < 0
    || typeof row['digest'] !== 'string' || !/^[a-f0-9]{64}$/u.test(row['digest'])) return undefined
  return row as MigrationMarker
}

const APP_DATA_ENTRIES = [
  'preferences.json', 'workspaces.json', 'mcu-project-roots.json', 'session-state.json',
  'permission-grants.json', 'mcp-trust.json', 'project-resource-grants.json', 'settings-document.json',
] as const

const APP_DATA_DIRECTORIES = ['knowledge', 'drafts', 'credentials', 'logs', 'embeddedskills'] as const
const PROFILE_ENTRIES = ['Partitions', 'Local Storage', 'Session Storage', 'Preferences'] as const

/**
 * 从旧 userData 迁移应用数据。
 *
 * 先写 status=staging 的 journal，再在 staging 目录中合并所有来源并校验，最后原子发布。
 * 进程中断后下次看到 staging 或损坏/空标记会重建，不会因空 migration.json 跳过，也不会
 * 把只复制了一部分的目标当成完成。旧目录只读，不删除。
 */
export function migrateLegacyUserData(input: {
  readonly paths: AppPaths
  readonly appData: string
  readonly env?: NodeJS.ProcessEnv
}): { readonly migrated: boolean; readonly copied: readonly string[] } {
  const env = input.env ?? process.env
  if (env.MCU_SKIP_LEGACY_IMPORT === '1'
    || (env.MCU_DESKTOP_E2E === '1' && (env.MCUSTUDIO_HOME === undefined || env.MCUSTUDIO_HOME.trim() === ''))) {
    return { migrated: false, copied: [] }
  }
  const previous = readMarker(input.paths.migrationMarker)
  if (previous?.status === 'complete') return { migrated: false, copied: [] }

  const sources = legacyUserDataRoots(input.appData).filter(source => source !== input.paths.home)
  mkdirSync(input.paths.home, { recursive: true })
  const staging = join(input.paths.home, '.migration-staging')
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  atomicWrite(input.paths.migrationMarker, `${JSON.stringify({
    version: 1, status: 'staging', startedAt: Date.now(), sources,
  }, null, 2)}\n`)

  const copied: string[] = []
  const stagedJson = new Map<string, unknown>()
  for (const name of APP_DATA_ENTRIES) {
    const target = join(input.paths.home, name)
    const targetExists = existsSync(target)
    let value = readJson(target)
    for (const source of sources) {
      const from = join(source, name)
      if (!existsSync(from)) continue
      const incoming = readJson(from)
      // 存在的旧 JSON 损坏时保留 staging 并报错，不能当成“没有旧数据”写完成标记。
      if (incoming === undefined) throw new Error(`legacy migration source is invalid JSON: ${from}`)
      value = mergeValue(name, value, incoming)
    }
    if (value === undefined) {
      if (targetExists) throw new Error(`existing migration target is invalid JSON: ${name}`)
      continue
    }
    stagedJson.set(name, value)
    atomicWrite(join(staging, name), `${JSON.stringify(value, null, 2)}\n`)
    copied.push(name)
  }

  const evidenceKey = join(staging, '.request-evidence-key')
  if (!existsSync(join(input.paths.evidenceKeyDir, '.request-evidence-key'))) {
    for (const source of sources) {
      const from = join(source, '.request-evidence-key')
      if (existsSync(from) && copyFile(from, evidenceKey)) {
        copied.push('.request-evidence-key')
        break
      }
    }
  }

  for (const name of APP_DATA_DIRECTORIES) {
    const target = join(staging, name)
    copyDirectory(join(input.paths.home, name), target)
    for (const source of sources) copyDirectory(join(source, name), target)
    if (existsSync(target)) copied.push(`${name}/`)
  }

  const profileStaging = join(staging, 'profile')
  const devProfile = resolve(join(input.appData, '@agent-desktop', 'desktop'))
  for (const name of PROFILE_ENTRIES) {
    if (existsSync(join(input.paths.electronProfile, name))) continue
    for (const source of sources) {
      if (source === input.paths.electronProfile) continue
      // 显式指定 profile 时不再把开发版 profile 混进来。
      if (env.MCU_ELECTRON_PROFILE !== undefined && source === devProfile) continue
      const from = join(source, name)
      if (existsSync(from) && !existsSync(join(profileStaging, name))) {
        copyPath(from, join(profileStaging, name))
        copied.push(`profile/${name}`)
        break
      }
    }
  }

  // 发布前再核对 JSON；损坏的目标不会被保留为“完成”。
  for (const [name, value] of stagedJson) {
    const parsed = readJson(join(staging, name))
    if (parsed === undefined || JSON.stringify(parsed) !== JSON.stringify(value)) throw new Error(`migration validation failed: ${name}`)
  }

  for (const [name, value] of stagedJson) atomicWrite(join(input.paths.home, name), `${JSON.stringify(value, null, 2)}\n`)
  for (const name of APP_DATA_DIRECTORIES) publishDirectory(join(staging, name), join(input.paths.home, name))
  if (existsSync(evidenceKey)) publishFile(evidenceKey, join(input.paths.evidenceKeyDir, '.request-evidence-key'))
  for (const name of PROFILE_ENTRIES) {
    const from = join(profileStaging, name)
    const target = join(input.paths.electronProfile, name)
    if (existsSync(from) && !existsSync(target)) publishNewPath(from, target)
  }

  // 目录不是原子 rename；发布完成后核对每个 staging 文件，缺失就保持 staging 状态，下次重试。
  for (const [name, value] of stagedJson) {
    const published = readJson(join(input.paths.home, name))
    if (published === undefined || JSON.stringify(published) !== JSON.stringify(value)) {
      throw new Error(`migration publication is incomplete: ${name}`)
    }
  }
  for (const name of APP_DATA_DIRECTORIES) assertPublished(join(staging, name), join(input.paths.home, name))
  if (existsSync(evidenceKey)) {
    const published = join(input.paths.evidenceKeyDir, '.request-evidence-key')
    if (!existsSync(published) || statSync(published).size !== statSync(evidenceKey).size) {
      throw new Error('migration publication is incomplete: .request-evidence-key')
    }
  }
  for (const name of PROFILE_ENTRIES) assertPublished(join(profileStaging, name), join(input.paths.electronProfile, name))

  const integrity = stagingIntegrity(staging)
  rmSync(staging, { recursive: true, force: true })
  atomicWrite(input.paths.migrationMarker, `${JSON.stringify({
    version: 1, status: 'complete', completedAt: Date.now(), sources, copied, ...integrity,
  }, null, 2)}\n`)
  return { migrated: true, copied }
}
