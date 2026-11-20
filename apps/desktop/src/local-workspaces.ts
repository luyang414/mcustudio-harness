import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

/** 已登记工作区与“删除后仍保留会话”的未分组根。 */
export interface LocalWorkspace { readonly workspaceId: string; readonly path: string; readonly title: string }

const MAX_WORKSPACES = 50
const MAX_DETACHED = 50
const MAX_SAVED = 200

function row(path: string): LocalWorkspace {
  const absolute = resolve(path)
  const normalized = process.platform === 'win32' ? absolute.toLowerCase() : absolute
  return { workspaceId: `workspace-${createHash('sha256').update(normalized).digest('hex')}`, path: absolute,
    title: absolute.split(/[\\/]/u).filter(Boolean).at(-1) ?? absolute }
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
  private pending: string | undefined

  constructor(private readonly file: string, private readonly initial: string) {
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (Array.isArray(saved) && saved.length <= MAX_SAVED) for (const value of saved) {
        const path = typeof value === 'string' ? value
          : typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['path'] : undefined
        const title = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['title'] : undefined
        const detached = typeof value === 'object' && value !== null && (value as Record<string, unknown>)['detached'] === true
        if (typeof path === 'string' && path.length <= 4096 && resolve(path) === path) {
          const entry = row(path)
          const resolved = validTitle(title) ? { ...entry, title: title.trim() } : entry
          if (detached) this.detached.set(entry.workspaceId, resolved)
          else this.entries.set(entry.workspaceId, resolved)
        }
      }
    } catch { /* No saved workspace index yet. */ }
    const current = row(initial)
    // 活动根被删除后以 detached 持久化，重启时不能把它重新登记为工作区。
    if (!this.entries.has(current.workspaceId) && !this.detached.has(current.workspaceId)) {
      this.entries.set(current.workspaceId, current)
    }
    for (const id of this.entries.keys()) this.detached.delete(id)
    this.trim(new Set([current.workspaceId]))
    this.trimDetached()
  }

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

  /** Register a root already authorized by an active platform/DSH workspace switch. */
  registerActive(path: string, activePath = this.initial): LocalWorkspace {
    const candidate = row(path)
    const entry = this.entries.get(candidate.workspaceId) ?? this.detached.get(candidate.workspaceId) ?? candidate
    this.detached.delete(entry.workspaceId)
    this.entries.set(entry.workspaceId, entry)
    this.trim(new Set([row(this.initial).workspaceId, row(activePath).workspaceId, entry.workspaceId]))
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
      ...[...this.entries.values()].map(({ path, title }) => ({ path, title })),
      ...[...this.detached.values()].map(({ path, title }) => ({ path, title, detached: true })),
    ]
    writeFileSync(temporary, JSON.stringify(records), 'utf8')
    renameSync(temporary, this.file)
  }
}
