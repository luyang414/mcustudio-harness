import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalWorkspaceRoot, workspaceCanonicalId, workspaceLegacyId } from '@agent-desktop/agent-host/workspace-identity'

export interface WorkspaceIdentityRow {
  readonly path: string
  readonly workspaceId: string
}

/** 旧 ID/当前 canonical ID → 已保存 ID；相同 ID 不生成映射。 */
export function workspaceIdMappings(rows: readonly WorkspaceIdentityRow[]): Map<string, string> {
  // 同一 canonical 工程可能有真实路径和别名多条登记；先统一目标 ID，避免别名的旧 ID 映射到不同值。
  const targets = new Map<string, string>()
  for (const row of rows) {
    const root = canonicalWorkspaceRoot(row.path)
    const existing = targets.get(root)
    if (existing === undefined || (existing === workspaceCanonicalId(row.path) && row.workspaceId !== existing)) {
      targets.set(root, row.workspaceId)
    }
  }
  const mappings = new Map<string, string>()
  for (const row of rows) {
    const target = targets.get(canonicalWorkspaceRoot(row.path)) ?? row.workspaceId
    for (const candidate of [workspaceLegacyId(row.path), workspaceCanonicalId(row.path)]) {
      if (candidate !== target && !mappings.has(candidate)) mappings.set(candidate, target)
    }
  }
  return mappings
}

function copyFileIfMissing(source: string, target: string): void {
  if (!existsSync(source) || existsSync(target)) return
  mkdirSync(join(target, '..'), { recursive: true })
  copyFileSync(source, target)
}

function copyDirectoryIfMissing(source: string, target: string): void {
  if (!existsSync(source)) return
  mkdirSync(target, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name)
    const to = join(target, entry.name)
    if (entry.isDirectory()) copyDirectoryIfMissing(from, to)
    else if (entry.isFile()) copyFileIfMissing(from, to)
  }
}

/** 把旧会话权限授权的 workspaceId 改为 canonical ID；无法映射的记录保留。 */
export function migratePermissionGrantWorkspaceIds(file: string, mappings: ReadonlyMap<string, string>): void {
  if (mappings.size === 0 || !existsSync(file)) return
  let parsed: unknown
  try { parsed = JSON.parse(readFileSync(file, 'utf8')) } catch { return }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return
  const record = parsed as Record<string, unknown>
  if (!Array.isArray(record['grants'])) return
  let changed = false
  const mapped = record['grants'].map(row => {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) return row
    const grant = row as Record<string, unknown>
    const next = typeof grant['workspaceId'] === 'string' ? mappings.get(grant['workspaceId']) : undefined
    if (next === undefined || next === grant['workspaceId']) return row
    changed = true
    return { ...grant, workspaceId: next }
  })
  // 同一会话可能从旧 ID 和 canonical ID 各来一条；保留 confirmedAt 更新的一条。
  const bySession = new Map<string, Record<string, unknown>>()
  for (const row of mapped) {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) continue
    const grant = row as Record<string, unknown>
    const key = `${String(grant['workspaceId'])}\u0000${String(grant['sessionId'])}`
    const existing = bySession.get(key)
    const timestamp = typeof grant['confirmedAt'] === 'number' ? grant['confirmedAt'] : 0
    const previous = existing === undefined ? -1 : typeof existing['confirmedAt'] === 'number' ? existing['confirmedAt'] : 0
    if (!bySession.has(key) || timestamp > previous) bySession.set(key, grant)
  }
  const grants = [...bySession.values()]
  if (!changed && grants.length === mapped.length) return
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temporary, `${JSON.stringify({ ...record, grants }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(temporary, file)
}

/** 把旧知识绑定和历史复制到 canonical workspaceId 目录；源文件保留。返回逐工程诊断。 */
export function migrateKnowledgeWorkspaceIds(knowledgeDir: string, mappings: ReadonlyMap<string, string>): string[] {
  if (mappings.size === 0 || !existsSync(knowledgeDir)) return []
  const problems: string[] = []
  for (const [legacy, current] of mappings) {
    if (legacy === current) continue
    try {
      copyFileIfMissing(join(knowledgeDir, 'projects', `${legacy}.json`), join(knowledgeDir, 'projects', `${current}.json`))
      copyDirectoryIfMissing(join(knowledgeDir, 'history', legacy), join(knowledgeDir, 'history', current))
    } catch (error) {
      problems.push(`${legacy}->${current}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return problems
}
