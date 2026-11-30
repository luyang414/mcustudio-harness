/** 应用数据根的占用统计、清理、备份、恢复和按工作区删除。 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { assertOwnedStateRoot } from '@agent-desktop/agent-host/path-safety'
import { canonicalWorkspaceRoot, workspaceLegacyId } from '@agent-desktop/agent-host/workspace-identity'
import { KnowledgeSkillStore, KNOWLEDGE_REGISTRY_FORMAT, KNOWLEDGE_SKILL_ID, KNOWLEDGE_VERSION } from '@agent-desktop/desktop-host/knowledge'
import type { AppPaths } from './app-paths.js'
import { sessionStateFileFor } from './session-state.js'

export interface StorageWorkspace {
  readonly workspaceId: string
  readonly title: string
  readonly path: string
  readonly detached?: boolean
}

export interface DataStorageCategory {
  readonly id: string
  readonly label: string
  readonly bytes: number
}

export interface DataStorageWorkspace extends StorageWorkspace {
  readonly bytes: number
  readonly problem?: string
}

export interface DataStorageStatus {
  readonly root: string
  readonly categories: readonly DataStorageCategory[]
  readonly workspaces: readonly DataStorageWorkspace[]
}

export interface DataExportResult {
  readonly path: string
  readonly files: number
  readonly bytes: number
}

export interface DataImportResult {
  readonly backupFile: string
  readonly files: number
  readonly drafts: Readonly<Record<string, string>>
  readonly restartRequired: true
}

export interface DataResetResult {
  readonly backupFile: string
  readonly restartRequired: true
}

export interface DeleteWorkspaceDataResult {
  readonly removedBytes: number
}

/** 可随备份迁移的顶层项；凭据、密钥、缓存、日志和备份自身不进入备份。 */
const EXPORTABLE = [
  'preferences.json',
  'workspaces.json',
  'session-state.json',
  'permission-grants.json',
  'mcp-trust.json',
  'project-resource-grants.json',
  'settings-document.json',
  'mcu-project-roots.json',
  'workspaces',
  'knowledge',
  'drafts',
  'embeddedskills',
] as const

const EXCLUDED = ['credentials', 'secrets', 'cache', 'logs', 'backups'] as const
const RESETTABLE = [...EXPORTABLE, 'credentials', 'secrets', 'cache', 'logs'] as const
const BACKUP_FORMAT = 'mcustudio-data-backup/1'
const MAX_BACKUP_BYTES = 512 * 1024 * 1024
const MAX_BACKUP_FILES = 200_000
const DRAFTS_FILE = 'dsh-drafts.json'
const IMPORT_STAGING_PREFIX = '.import-'
const WORKSPACE_DELETE_STAGING_PREFIX = '.delete-workspace-'
export const MAX_DSH_DRAFTS = 5000
// DSH 会话草稿按 workspaceId:sessionId 保存，布局偏好也使用 dsh.conversation 命名空间。
export const DSH_DRAFT_KEY = /^dsh\.conversation\.([^:]+):.+$/u
const ARCHIVE_ONLY = new Set([DRAFTS_FILE])
/** 导入不直接恢复执行授权；这些文件只随备份保留，重新使用时必须走现有确认流程。 */
const AUTHORIZATION_FILES = new Set(['permission-grants.json', 'mcp-trust.json', 'project-resource-grants.json'])
const FILE_ENTRIES = new Set([
  'preferences.json',
  'workspaces.json',
  'session-state.json',
  'permission-grants.json',
  'mcp-trust.json',
  'project-resource-grants.json',
  'settings-document.json',
  'mcu-project-roots.json',
  DRAFTS_FILE,
])
const DIRECTORY_ENTRIES = new Set(['workspaces', 'knowledge', 'drafts', 'embeddedskills'])

function sizeOf(path: string): { bytes: number; files: number } {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info === undefined || info.isSymbolicLink()) return { bytes: 0, files: 0 }
  if (info.isFile()) return { bytes: info.size, files: 1 }
  if (!info.isDirectory()) return { bytes: 0, files: 0 }
  let bytes = 0
  let files = 0
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = sizeOf(join(path, entry.name))
    bytes += child.bytes
    files += child.files
  }
  return { bytes, files }
}

function sizeOfAll(paths: readonly string[]): number {
  return paths.reduce((total, path) => total + sizeOf(path).bytes, 0)
}

function appendFile(entries: Record<string, Uint8Array>, root: string, file: string, total: { bytes: number; files: number }): void {
  const info = lstatSync(file, { throwIfNoEntry: false })
  if (info === undefined) return
  if (info.isSymbolicLink()) throw new Error(`数据备份包含链接，已取消导出：${relative(root, file)}`)
  if (info.isDirectory()) {
    for (const entry of readdirSync(file)) appendFile(entries, root, join(file, entry), total)
    return
  }
  if (!info.isFile()) return
  total.bytes += info.size
  total.files += 1
  if (total.bytes > MAX_BACKUP_BYTES) throw new Error('数据备份超过 512 MiB 上限。')
  if (total.files > MAX_BACKUP_FILES) throw new Error('数据备份文件数超过上限。')
  const key = `data/${relative(root, file).split(sep).join('/')}`
  safeArchivePath(key)
  const bytes = readFileSync(file)
  total.bytes += bytes.byteLength - info.size
  if (total.bytes > MAX_BACKUP_BYTES) throw new Error('数据备份超过 512 MiB 上限。')
  entries[key] = bytes
}

function manifestOf(files: number, bytes: number): Uint8Array {
  return strToU8(`${JSON.stringify({
    format: BACKUP_FORMAT,
    createdAt: new Date().toISOString(),
    files,
    bytes,
    excluded: [...EXCLUDED],
  }, null, 2)}\n`)
}

function writeAtomic(file: string, bytes: Uint8Array): void {
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temporary, bytes)
  renameSync(temporary, file)
}

export function exportData(paths: AppPaths, target: string, drafts?: Readonly<Record<string, string>>): DataExportResult {
  const entries: Record<string, Uint8Array> = {}
  const total = { bytes: 0, files: 0 }
  for (const name of EXPORTABLE) {
    appendFile(entries, paths.home, join(paths.home, name), total)
  }
  if (drafts !== undefined) {
    const bytes = strToU8(`${JSON.stringify(drafts)}\n`)
    entries[`data/${DRAFTS_FILE}`] = bytes
    total.bytes += bytes.byteLength
    total.files += 1
  }
  entries['manifest.json'] = manifestOf(total.files, total.bytes)
  const archive = zipSync(entries, { level: 6 })
  writeAtomic(target, archive)
  return { path: target, files: total.files, bytes: archive.byteLength }
}

function safeArchivePath(key: string): string | undefined {
  if (key === 'manifest.json') return undefined
  if (!key.startsWith('data/') || key.includes('\\') || key.includes('\0')) throw new Error(`备份包含非法路径：${key}`)
  const parts = key.slice('data/'.length).split('/')
  const windowsReserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu
  if (parts.some(part => part === '' || part === '.' || part === '..' || part.includes(':')
    || /[<>"|?*]/u.test(part) || [...part].some(character => character.charCodeAt(0) < 32)
    || /[. ]$/u.test(part) || windowsReserved.test(part))) {
    throw new Error(`备份包含非法路径：${key}`)
  }
  const top = parts[0]!
  if (!(EXPORTABLE as readonly string[]).includes(top) && !ARCHIVE_ONLY.has(top)) throw new Error(`备份包含不允许的条目：${top}`)
  if (FILE_ENTRIES.has(top) && parts.length !== 1) throw new Error(`备份的单文件条目不能包含子路径：${key}`)
  if (DIRECTORY_ENTRIES.has(top) && parts.length < 2) throw new Error(`备份的目录条目缺少文件：${key}`)
  return parts.join('/')
}

export interface PreparedDataImport {
  readonly staging: string
  readonly files: number
  readonly drafts: Readonly<Record<string, string>>
}

function publishEntries(paths: AppPaths, staging: string, names: readonly string[]): void {
  const source = join(staging, 'data')
  const rollback = join(staging, 'rollback')
  const journal: Array<{ name: string; hadCurrent: boolean; installed: boolean }> = []
  try {
    for (const name of names) {
      const current = join(paths.home, name)
      const imported = join(source, name)
      const hadCurrent = lstatSync(current, { throwIfNoEntry: false }) !== undefined
      if (hadCurrent) {
        const previous = join(rollback, name)
        mkdirSync(dirname(previous), { recursive: true })
        renameSync(current, previous)
      }
      const entry = { name, hadCurrent, installed: false }
      journal.push(entry)
      if (existsSync(imported)) {
        renameSync(imported, current)
        entry.installed = true
      }
    }
  } catch (error) {
    const failed: string[] = []
    for (const entry of journal.reverse()) {
      try {
        const current = join(paths.home, entry.name)
        if (entry.installed) rmSync(current, { recursive: true, force: true })
        if (entry.hadCurrent) {
          renameSync(join(rollback, entry.name), current)
        }
      } catch { failed.push(entry.name) }
    }
    throw new Error(`${error instanceof Error ? error.message : String(error)}${failed.length === 0
      ? '' : `；回滚未完成：${failed.join(', ')}`}；恢复副本目录：${staging}`, { cause: error })
  }
}

function sanitizePreferences(value: Uint8Array): Uint8Array {
  let parsed: unknown
  try { parsed = JSON.parse(strFromU8(value)) } catch { throw new Error('备份中的 preferences.json 不是有效 JSON。') }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('备份中的 preferences.json 格式无效。')
  const document = parsed as Record<string, unknown>
  if (document['defaultPermissionMode'] === 'danger-full-access') {
    document['defaultPermissionMode'] = 'workspace-write'
  }
  return strToU8(`${JSON.stringify(document, null, 2)}\n`)
}

function sanitizeImportedKnowledge(root: string, path: string, value: Uint8Array): Uint8Array | undefined {
  if (!path.startsWith('knowledge/')) return value
  const pathKey = process.platform === 'win32' || process.platform === 'darwin'
    ? (name: string) => name.toLowerCase() : (name: string) => name
  const key = pathKey(path)
  if (/^knowledge\/(?:\.registry\.lock(?:[./-]|$)|\.staging\/|query-references\/)/u.test(key)) return undefined
  const registry = key === 'knowledge/registry.json'
  const journal = /^knowledge\/\.transactions\/[^/]+\.json$/u.test(key)
  if (!registry && !journal) return value
  const record = (input: unknown): Record<string, unknown> => {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error(`备份中的 ${path} 格式无效。`)
    }
    return input as Record<string, unknown>
  }
  const document = record(JSON.parse(strFromU8(value)))
  if (registry && document['format'] === KNOWLEDGE_REGISTRY_FORMAT && Array.isArray(document['skills'])) {
    document['skills'] = document['skills'].map(record)
  } else if (journal && document['format'] === 'mcu-knowledge-install/0.1') {
    const entry = record(document['entry'])
    const { skillId, version } = entry
    if (typeof skillId !== 'string' || !KNOWLEDGE_SKILL_ID.test(skillId) || typeof version !== 'string'
      || !KNOWLEDGE_VERSION.test(version) || key !== pathKey(`knowledge/.transactions/${skillId}@${version}.json`)) {
      throw new Error(`备份中的 ${path} 安装身份无效。`)
    }
    document['target'] = join(root, 'skills', skillId, version)
  } else {
    throw new Error(`备份中的 ${path} 格式无效。`)
  }
  return strToU8(`${JSON.stringify(document, null, 2)}\n`)
}

function parseDrafts(value: Uint8Array): Record<string, string> {
  let parsed: unknown
  try { parsed = JSON.parse(strFromU8(value)) } catch { throw new Error('备份中的输入框草稿不是有效 JSON。') }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('备份中的输入框草稿格式无效。')
  const drafts: Record<string, string> = {}
  let count = 0
  for (const [key, text] of Object.entries(parsed)) {
    // 兼容之前误将布局宽度写入草稿备份的归档。
    if (key === 'dsh.conversation.contentWidth') continue
    if (!DSH_DRAFT_KEY.test(key) || typeof text !== 'string' || text.length > 1024 * 1024) {
      throw new Error('备份中的输入框草稿包含无效条目。')
    }
    if (++count > MAX_DSH_DRAFTS) throw new Error(`备份中的输入框草稿超过 ${MAX_DSH_DRAFTS} 条。`)
    drafts[key] = text
  }
  return drafts
}

export function prepareImport(paths: AppPaths, source: string): PreparedDataImport {
  const stat = statSync(source)
  if (!stat.isFile() || stat.size > MAX_BACKUP_BYTES) throw new Error('数据备份超过 512 MiB 上限。')
  const bytes = readFileSync(source)
  let entries = 0
  let uncompressed = 0
  const rawNames = new Set<string>()
  const archive = unzipSync(bytes, {
    filter: file => {
      entries += 1
      uncompressed += file.originalSize
      if (entries > MAX_BACKUP_FILES + 1) throw new Error('数据备份文件数超过上限。')
      if (uncompressed > MAX_BACKUP_BYTES) throw new Error('数据备份解压后超过 512 MiB 上限。')
      const normalized = process.platform === 'win32' || process.platform === 'darwin'
        ? file.name.toLowerCase() : file.name
      if (rawNames.has(normalized)) throw new Error(`备份包含重复条目：${file.name}`)
      rawNames.add(normalized)
      if (file.name !== 'manifest.json') safeArchivePath(file.name)
      return true
    },
  })
  const manifestBytes = archive['manifest.json']
  if (manifestBytes === undefined) throw new Error('备份缺少 manifest.json。')
  let manifest: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(strFromU8(manifestBytes))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('invalid')
    manifest = parsed as Record<string, unknown>
  } catch {
    throw new Error('备份 manifest.json 无法解析。')
  }
  if (manifest['format'] !== BACKUP_FORMAT) throw new Error('不支持的备份格式。')
  const dataKeys = Object.keys(archive).filter(key => key !== 'manifest.json')
  const dataBytes = dataKeys.reduce((total, key) => total + (archive[key]?.byteLength ?? 0), 0)
  if (manifest['files'] !== dataKeys.length || manifest['bytes'] !== dataBytes) {
    throw new Error('备份清单与实际内容不一致。')
  }
  const staging = mkdtempSync(join(paths.home, IMPORT_STAGING_PREFIX))
  try {
    let drafts: Record<string, string> = {}
    const seenPaths = new Set<string>()
    for (const key of dataKeys) {
      const relativePath = safeArchivePath(key)
      if (relativePath === undefined) continue
      const normalized = process.platform === 'win32' || process.platform === 'darwin'
        ? relativePath.toLowerCase() : relativePath
      if (seenPaths.has(normalized)) throw new Error(`备份包含重复的落盘路径：${relativePath}`)
      seenPaths.add(normalized)
      const value = archive[key]!
      if (relativePath === DRAFTS_FILE) {
        drafts = parseDrafts(value)
        continue
      }
      // 执行授权在导入后必须重新确认，不能直接进入正式目录。
      if (AUTHORIZATION_FILES.has(relativePath)) continue
      const staged = relativePath === 'preferences.json' ? sanitizePreferences(value)
        : sanitizeImportedKnowledge(paths.knowledgeDir, relativePath, value)
      if (staged === undefined) continue
      const target = join(staging, 'data', relativePath)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, staged)
      // Package payloads are hash-bound bytes and can contain SDK JSONC.
      const packagePayload = /^knowledge\/skills\/[^/]+\/[^/]+\/references\//u.test(normalized)
      if (target.endsWith('.json') && !packagePayload) {
        try { JSON.parse(strFromU8(staged)) } catch { throw new Error(`备份中的 ${relativePath} 不是有效 JSON。`) }
      }
    }
    return { staging, files: dataKeys.length, drafts }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    throw error
  }
}

export function applyImport(paths: AppPaths, prepared: PreparedDataImport, currentDrafts?: Readonly<Record<string, string>>): DataImportResult {
  mkdirSync(paths.backupsDir, { recursive: true })
  const backupFile = join(paths.backupsDir, `import-${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}.zip`)
  exportData(paths, backupFile, currentDrafts)
  publishEntries(paths, prepared.staging, EXPORTABLE)
  rmSync(prepared.staging, { recursive: true, force: true })
  return { backupFile, files: prepared.files, drafts: prepared.drafts, restartRequired: true }
}

export function importData(paths: AppPaths, source: string, currentDrafts?: Readonly<Record<string, string>>): DataImportResult {
  return applyImport(paths, prepareImport(paths, source), currentDrafts)
}

export function resetData(paths: AppPaths, drafts?: Readonly<Record<string, string>>): DataResetResult {
  mkdirSync(paths.backupsDir, { recursive: true })
  const backupFile = join(paths.backupsDir, `reset-${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}.zip`)
  exportData(paths, backupFile, drafts)
  for (const name of RESETTABLE) rmSync(join(paths.home, name), { recursive: true, force: true })
  for (const entry of readdirSync(paths.home, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    for (const prefix of [IMPORT_STAGING_PREFIX, WORKSPACE_DELETE_STAGING_PREFIX]) {
      if (entry.name.startsWith(prefix) && /^[a-z0-9]{6}$/iu.test(entry.name.slice(prefix.length))) {
        rmSync(join(paths.home, entry.name), { recursive: true, force: true })
      }
    }
  }
  mkdirSync(paths.workspacesDir, { recursive: true })
  mkdirSync(paths.logsDir, { recursive: true })
  return { backupFile, restartRequired: true }
}

export function discardImport(prepared: PreparedDataImport): void {
  rmSync(prepared.staging, { recursive: true, force: true })
}

export function clearCache(paths: AppPaths): void {
  rmSync(paths.cacheDir, { recursive: true, force: true })
  mkdirSync(paths.cacheDir, { recursive: true })
}

function readManagedJson(file: string): Record<string, unknown> | undefined {
  const info = lstatSync(file, { throwIfNoEntry: false })
  if (info === undefined) return undefined
  if (!info.isFile()) throw new Error('不是常规文件')
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('不是 JSON 对象')
  return parsed as Record<string, unknown>
}

function filteredGrants(file: string, key: 'grants' | 'workspaces', keep: (row: Record<string, unknown>) => boolean): Record<string, unknown> | undefined {
  try {
    const document = readManagedJson(file)
    if (document === undefined) return undefined
    const rows = document[key]
    if (!Array.isArray(rows)) throw new Error('missing grants')
    const next = rows.filter(row => typeof row !== 'object' || row === null || Array.isArray(row) || keep(row as Record<string, unknown>))
    return { ...document, [key]: next }
  } catch (error) {
    throw new Error(`无法清理授权文件 ${file}：${error instanceof Error ? error.message : String(error)}`)
  }
}

function sessionStateWithout(file: string, workspaceIds: readonly string[]): Record<string, unknown> | undefined {
  try {
    const document = readManagedJson(file)
    if (document === undefined) return undefined
    for (const key of ['pinnedSessionIds', 'archivedSessionIds']) {
      const value = document[key]
      if (value === undefined) continue
      if (!Array.isArray(value)) throw new Error(`无效的 ${key}`)
      document[key] = value.filter(row => typeof row !== 'string' || !workspaceIds.some(id => row.startsWith(`${id}:`)))
    }
    return document
  } catch (error) {
    throw new Error(`无法清理会话状态 ${file}：${error instanceof Error ? error.message : String(error)}`)
  }
}

function workspaceStorageIds(workspace: StorageWorkspace): readonly string[] {
  return [...new Set([workspace.workspaceId, workspaceLegacyId(workspace.path)])]
}

/** 在 DSH renderer 的 localStorage 中只移除指定工程的会话草稿。 */
export function workspaceDraftDeletionScript(workspace: StorageWorkspace): string {
  return `(() => {
    const ids = new Set(${JSON.stringify(workspaceStorageIds(workspace))});
    const draftKey = ${DSH_DRAFT_KEY.toString()};
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && ids.has(draftKey.exec(key)?.[1])) localStorage.removeItem(key);
    }
  })()`
}

/** 删除一个工作区的状态与会话级授权，保留工作区登记。 */
export function deleteWorkspaceData(paths: AppPaths, workspace: StorageWorkspace): DeleteWorkspaceDataResult {
  const stateRoot = assertOwnedStateRoot(paths.home, workspace.workspaceId)
  const removedBytes = sizeOf(stateRoot).bytes
  const ids = workspaceStorageIds(workspace)
  const keepGrant = (row: Record<string, unknown>): boolean => typeof row['workspaceId'] !== 'string' || !ids.includes(row['workspaceId'])
  const root = canonicalWorkspaceRoot(workspace.path)
  const sessionState = sessionStateFileFor(paths.sessionStateDir)
  const updates = [
    [paths.permissionGrantsFile, filteredGrants(paths.permissionGrantsFile, 'grants', keepGrant)],
    [paths.mcpTrustFile, filteredGrants(paths.mcpTrustFile, 'grants', keepGrant)],
    [paths.projectResourceGrantsFile, filteredGrants(paths.projectResourceGrantsFile, 'workspaces', row =>
      typeof row['root'] !== 'string' || canonicalWorkspaceRoot(row['root']) !== root)],
    [sessionState, sessionStateWithout(sessionState, ids)],
  ] as const
  const projects = join(paths.knowledgeDir, 'projects')
  const history = join(paths.knowledgeDir, 'history')
  for (const directory of [paths.knowledgeDir, projects, history]) {
    const info = lstatSync(directory, { throwIfNoEntry: false })
    if (info !== undefined && !info.isDirectory()) throw new Error(`知识目录不可用：${directory}`)
  }
  const staging = mkdtempSync(join(paths.home, WORKSPACE_DELETE_STAGING_PREFIX))
  const names: string[] = []
  try {
    mkdirSync(join(staging, 'data'))
    for (const [file, document] of updates) {
      if (document === undefined) continue
      const name = relative(paths.home, file)
      writeFileSync(join(staging, 'data', name), `${JSON.stringify(document, null, 2)}\n`)
      names.push(name)
    }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    throw error
  }
  for (const id of ids) {
    names.push(relative(paths.home, join(projects, `${id}.json`)), relative(paths.home, join(history, id)))
  }
  names.push(relative(paths.home, stateRoot))
  publishEntries(paths, staging, names)
  try {
    rmSync(staging, { recursive: true, force: true })
  } catch (error) {
    throw new Error(`工作区数据已移除，但恢复目录未能清理：${staging}`, { cause: error })
  }
  if (existsSync(paths.knowledgeDir)) {
    try { new KnowledgeSkillStore({ root: paths.knowledgeDir }).removeDeletedWorkspaceSessionReferences(stateRoot) }
    catch (error) { throw new Error(`工作区数据已移除，但知识引用未能清理，请重试删除。${String(error)}`, { cause: error }) }
  }
  return { removedBytes }
}

export function dataStorageStatus(paths: AppPaths, workspaces: readonly StorageWorkspace[], inputDraftBytes = 0): DataStorageStatus {
  return {
    root: paths.home,
    categories: [
      { id: 'workspaces', label: '工作区会话与状态', bytes: sizeOf(paths.workspacesDir).bytes },
      { id: 'knowledge', label: '知识库与绑定', bytes: sizeOf(paths.knowledgeDir).bytes },
      { id: 'drafts', label: '产品草稿', bytes: sizeOf(paths.draftsDir).bytes },
      { id: 'input-drafts', label: '输入框草稿', bytes: inputDraftBytes },
      { id: 'logs', label: '日志', bytes: sizeOf(paths.logsDir).bytes },
      { id: 'cache', label: '缓存', bytes: sizeOf(paths.cacheDir).bytes },
      { id: 'backups', label: '备份', bytes: sizeOf(paths.backupsDir).bytes },
      { id: 'sensitive', label: '凭据与密钥', bytes: sizeOfAll([paths.credentialsDir, paths.evidenceKeyDir]) },
      { id: 'other', label: '偏好与其他', bytes: sizeOfAll([paths.embeddedSkillsDir, paths.workspacesIndex, paths.projectRootsIndex,
        paths.permissionGrantsFile, paths.mcpTrustFile, paths.projectResourceGrantsFile,
        join(paths.home, 'preferences.json'), join(paths.home, 'settings-document.json')]) },
    ],
    workspaces: workspaces.map(row => {
      try {
        return { ...row, bytes: sizeOf(assertOwnedStateRoot(paths.home, row.workspaceId)).bytes }
      } catch (error) {
        return { ...row, bytes: 0, problem: error instanceof Error ? error.message : String(error) }
      }
    }),
  }
}
