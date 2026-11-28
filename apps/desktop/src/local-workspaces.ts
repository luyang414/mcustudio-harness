import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { canonicalWorkspaceRoot, sameWorkspace, workspaceIdForRoot, workspaceLegacyId } from '@agent-desktop/agent-host/workspace-identity'

export interface WorkspaceIdentityRow { readonly path: string; readonly workspaceId: string }

/** 已登记工作区与“删除后仍保留会话”的未分组根。 */
export interface LocalWorkspace { readonly workspaceId: string; readonly path: string; readonly title: string }

const MAX_WORKSPACES = 50
const MAX_DETACHED = 50
const MAX_SAVED = 200

function row(path: string): LocalWorkspace {
  const absolute = resolve(path)
  return { workspaceId: workspaceIdForRoot(absolute), path: absolute,
    title: absolute.split(/[\\/]/u).filter(Boolean).at(-1) ?? absolute }
}

/** 已保存的 canonical ID 优先；Phase 1 旧公式仍按路径换成 canonical。 */
function withSavedId(path: string, savedId: unknown): LocalWorkspace {
  const entry = row(path)
  if (typeof savedId !== 'string' || !/^workspace-[\da-f]{64}$/u.test(savedId)) return entry
  if (savedId === entry.workspaceId || savedId === workspaceLegacyId(path)
    || savedId === workspaceLegacyId(canonicalWorkspaceRoot(path))) return entry
  return { ...entry, workspaceId: savedId }
}

/** 工作区授权文件与 Host 共用同一身份公式。 */
export function workspaceIdForPath(path: string): string {
  return row(path).workspaceId
}

function validTitle(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= 512
}

export class LocalWorkspaces {
  private readonly entries = new Map<string, LocalWorkspace>()
  private readonly detached = new Map<string, LocalWorkspace>()
  /** 去重前的登记行；用于把 alias/junction 的旧 ID 迁移到 canonical ID。 */
  private readonly identity = new Map<string, WorkspaceIdentityRow>()
  private pending: string | undefined

  constructor(private readonly file: string, private readonly initial: string) {
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (Array.isArray(saved) && saved.length <= MAX_SAVED) for (const value of saved) {
        const path = typeof value === 'string' ? value
          : typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['path'] : undefined
        const title = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['title'] : undefined
        const detached = typeof value === 'object' && value !== null && (value as Record<string, unknown>)['detached'] === true
        const savedId = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['workspaceId'] : undefined
        if (typeof path === 'string' && path.length <= 4096 && resolve(path) === path) {
          const entry = withSavedId(path, savedId)
          this.identity.set(`${entry.workspaceId}\u0000${entry.path}`, { path: entry.path, workspaceId: entry.workspaceId })
          const resolved = validTitle(title) ? { ...entry, title: title.trim() } : entry
          // 同一 canonical ID 的多条旧登记保留第一条作为显示项，但 identity 表保留全部别名。
          if (detached) {
            if (!this.entries.has(entry.workspaceId) && !this.detached.has(entry.workspaceId)) this.detached.set(entry.workspaceId, resolved)
          } else {
            if (!this.entries.has(entry.workspaceId)) this.entries.set(entry.workspaceId, resolved)
            this.detached.delete(entry.workspaceId)
          }
        }
      }
    } catch { /* No saved workspace index yet. */ }
    const current = this.entryForPath(initial) ?? row(initial)
    this.identity.set(`${current.workspaceId}\u0000${current.path}`, { path: current.path, workspaceId: current.workspaceId })
    const initialRow = row(initial)
    this.identity.set(`${current.workspaceId}\u0000${initialRow.path}`, { path: initialRow.path, workspaceId: current.workspaceId })
    // 活动根被删除后以 detached 持久化，重启时不能把它重新登记为工作区。
    if (!this.entries.has(current.workspaceId) && !this.detached.has(current.workspaceId)) {
      this.entries.set(current.workspaceId, current)
    }
    for (const id of this.entries.keys()) this.detached.delete(id)
    const active = this.entryForPath(initial) ?? current
    this.trim(new Set([current.workspaceId, active.workspaceId]))
    this.trimDetached()
  }

  private entryForPath(path: string): LocalWorkspace | undefined {
    return [...this.entries.values(), ...this.detached.values()].find(entry => sameWorkspace(entry.path, path))
  }

  /** 去重前的全部登记路径与 canonical ID；供旧 ID 迁移使用。 */
  workspaceIdentityRows(): readonly WorkspaceIdentityRow[] { return [...this.identity.values()] }

  /** 把当前登记写回 canonical workspaceId；去重前的别名路径也保留，重启后仍能迁移旧 ID。 */
  persistIndex(): void { this.persist() }

  list(): readonly LocalWorkspace[] { return [...this.entries.values()] }

  /** 已删除登记但仍保留在“未分组”中的工作区根；用于继续列出和打开其会话。 */
  listDetached(): readonly LocalWorkspace[] { return [...this.detached.values()] }
  clearPick(): void { this.pending = undefined }

  picked(path: string): string {
    const absolute = realpathSync.native(path)
    if (!statSync(absolute).isDirectory()) throw new Error('Selected path is not a directory')
    this.pending = absolute
    return absolute
  }

  private trim(keep: ReadonlySet<string>): void {
    for (const id of this.entries.keys()) {
      if (this.entries.size <= MAX_WORKSPACES) break
      if (!keep.has(id)) this.entries.delete(id)
    }
  }

  private trimDetached(): void {
    while (this.detached.size > MAX_DETACHED) this.detached.delete(this.detached.keys().next().value!)
  }

  adopt(path: string, activePath = this.initial): LocalWorkspace {
    if (path !== this.pending) throw new Error('Directory was not selected by the native chooser')
    this.pending = undefined
    return this.registerActive(path, activePath)
  }

  /** Register a root authorized by the native workspace chooser. */
  registerActive(path: string, activePath = this.initial): LocalWorkspace {
    const candidate = this.entryForPath(path) ?? row(path)
    this.identity.set(`${candidate.workspaceId}\u0000${candidate.path}`, { path: candidate.path, workspaceId: candidate.workspaceId })
    const pickedRow = row(path)
    this.identity.set(`${candidate.workspaceId}\u0000${pickedRow.path}`, { path: pickedRow.path, workspaceId: candidate.workspaceId })
    const activeRow = this.entryForPath(activePath) ?? row(activePath)
    this.identity.set(`${activeRow.workspaceId}\u0000${activeRow.path}`, { path: activeRow.path, workspaceId: activeRow.workspaceId })
    const activePickedRow = row(activePath)
    this.identity.set(`${activeRow.workspaceId}\u0000${activePickedRow.path}`, { path: activePickedRow.path, workspaceId: activeRow.workspaceId })
    const entry = this.entries.get(candidate.workspaceId) ?? this.detached.get(candidate.workspaceId) ?? candidate
    this.detached.delete(entry.workspaceId)
    this.entries.set(entry.workspaceId, entry)
    this.trim(new Set([
      this.entryForPath(this.initial)?.workspaceId ?? row(this.initial).workspaceId,
      activeRow.workspaceId,
      entry.workspaceId,
    ]))
    this.persist()
    return entry
  }

  rename(id: string, title: string): LocalWorkspace {
    const current = this.entries.get(id)
    if (current === undefined) throw new Error('Workspace is unavailable')
    if (!validTitle(title)) throw new Error('Workspace title must be between 1 and 512 characters')
    const normalized = title.trim()
    if ([...this.entries].some(([otherId, entry]) => otherId !== id && entry.title === normalized)) {
      throw new Error('Workspace title already exists')
    }
    const updated = { ...current, title: normalized }
    this.entries.set(id, updated)
    this.persist()
    return updated
  }

  remove(id: string): boolean {
    const entry = this.entries.get(id)
    if (entry === undefined) throw new Error('Workspace is unavailable')
    this.entries.delete(id)
    // 删除登记但保留目录与会话：记录 detached 根，会话继续出现在“未分组”。
    // 活动工作区同样只移除登记，当前 Host 与会话不受影响。
    this.detached.set(id, entry)
    this.trimDetached()
    this.persist()
    return true
  }

  /** 只解析仍登记的工作区。 */
  resolve(id: string): LocalWorkspace {
    const entry = this.entries.get(id)
    if (entry === undefined || !existsSync(entry.path) || !statSync(entry.path).isDirectory()) throw new Error('Workspace is unavailable')
    return entry
  }

  /** 解析登记或未分组根；打开未分组会话时使用，不重新登记工作区。 */
  resolveAny(id: string): LocalWorkspace {
    const entry = this.entries.get(id) ?? this.detached.get(id)
    if (entry === undefined || !existsSync(entry.path) || !statSync(entry.path).isDirectory()) throw new Error('Workspace is unavailable')
    return entry
  }

  private persist(): void {
    mkdirSync(dirname(this.file), { recursive: true })
    const temporary = `${this.file}.tmp`
    const records = [
      ...[...this.entries.values()].map(({ path, title, workspaceId }) => ({ path, title, workspaceId })),
      ...[...this.detached.values()].map(({ path, title, workspaceId }) => ({ path, title, workspaceId, detached: true })),
    ] as Array<{ path: string; title: string; workspaceId: string; detached?: true }>
    const seen = new Set(records.map(record => record.path))
    // 别名/junction 登记在新版本合并为同一 canonical ID；保留其路径，旧 ID 才能持续映射。
    for (const identity of this.identity.values()) {
      if (records.length >= MAX_SAVED) break
      if (seen.has(identity.path)) continue
      const entry = this.entries.get(identity.workspaceId) ?? this.detached.get(identity.workspaceId)
      if (entry === undefined) continue
      seen.add(identity.path)
      records.push({
        path: identity.path, title: entry.title, workspaceId: identity.workspaceId,
        ...(this.entries.has(identity.workspaceId) ? {} : { detached: true }),
      })
    }
    writeFileSync(temporary, JSON.stringify(records), 'utf8')
    renameSync(temporary, this.file)
  }
}
