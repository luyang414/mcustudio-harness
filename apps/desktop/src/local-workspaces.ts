import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { canonicalWorkspaceRoot, sameWorkspace, workspaceIdForRoot, workspaceLegacyId } from '@agent-desktop/agent-host/workspace-identity'
import { workspaceIdsByCanonicalRoot, type WorkspaceIdentityRow } from './workspace-identity-rows.js'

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

/**
 * 已保存的 canonical ID 优先；Phase 1 旧公式仍按路径换成 canonical。
 * 保存时记录了规范目标，当前 junction/符号链接目标变化时返回 undefined，停止沿用这条别名。
 */
export function workspaceWithSavedId(path: string, savedId: unknown, savedCanonicalRoot: unknown): LocalWorkspace | undefined {
  const entry = row(path)
  const target = canonicalWorkspaceRoot(path)
  const pathExists = existsSync(path)
  if (typeof savedId !== 'string' || !/^workspace-[\da-f]{64}$/u.test(savedId)) return entry
  if (!pathExists) {
    // 目录暂时不可用，无法核对目标；保留已保存 ID，等恢复后再判断。
    return savedId === workspaceLegacyId(path) ? entry : { ...entry, workspaceId: savedId }
  }
  if (typeof savedCanonicalRoot === 'string' && savedCanonicalRoot !== target) return undefined
  if (savedId === entry.workspaceId || savedId === workspaceLegacyId(path)
    || savedId === workspaceLegacyId(target)) return entry
  return savedCanonicalRoot === target ? { ...entry, workspaceId: savedId } : undefined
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
  /** 登记时目标与当前 junction/符号链接目标不符的别名路径；不再为其生成旧 ID 映射。 */
  private readonly stalePaths = new Set<string>()
  private pending: string | undefined

  constructor(private readonly file: string, private readonly initial: string) {
    const registrations: Array<LocalWorkspace & { canonicalRoot: string; detached: boolean }> = []
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (Array.isArray(saved) && saved.length <= MAX_SAVED) for (const value of saved) {
        const path = typeof value === 'string' ? value
          : typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['path'] : undefined
        const title = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['title'] : undefined
        const detached = typeof value === 'object' && value !== null && (value as Record<string, unknown>)['detached'] === true
        const savedId = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['workspaceId'] : undefined
        const savedCanonicalRoot = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['canonicalRoot'] : undefined
        const stale = typeof value === 'object' && value !== null && (value as Record<string, unknown>)['stale'] === true
        if (typeof path === 'string' && path.length <= 4096 && resolve(path) === path) {
          if (stale) {
            this.stalePaths.add(resolve(path))
            continue
          }
          const entry = workspaceWithSavedId(path, savedId, savedCanonicalRoot)
          if (entry === undefined) {
            this.stalePaths.add(resolve(path))
            continue
          }
          const canonicalRoot = typeof savedCanonicalRoot === 'string' ? savedCanonicalRoot : canonicalWorkspaceRoot(entry.path)
          registrations.push({ ...entry, title: validTitle(title) ? title.trim() : entry.title, canonicalRoot, detached })
        }
      }
    } catch { /* No saved workspace index yet. */ }
    const savedIds = workspaceIdsByCanonicalRoot(registrations)
    for (const { path, title, canonicalRoot, detached, workspaceId: registeredId } of registrations) {
      const workspaceId = savedIds.get(canonicalRoot) ?? registeredId
      this.identity.set(`${workspaceId}\u0000${path}`, { path, workspaceId, canonicalRoot })
      const entry = { path, title, workspaceId }
      // 同一 ID 的多条登记保留第一条作为显示项，identity 表保留全部别名。
      if (detached) {
        if (!this.entries.has(workspaceId) && !this.detached.has(workspaceId)) this.detached.set(workspaceId, entry)
      } else {
        if (!this.entries.has(workspaceId)) this.entries.set(workspaceId, entry)
        this.detached.delete(workspaceId)
      }
    }
    const current = this.entryForPath(initial) ?? row(initial)
    const currentRoot = canonicalWorkspaceRoot(current.path)
    if (!this.stalePaths.has(current.path)) {
      this.identity.set(`${current.workspaceId}\u0000${current.path}`, { path: current.path, workspaceId: current.workspaceId, canonicalRoot: currentRoot })
    }
    const initialRow = row(initial)
    if (!this.stalePaths.has(initialRow.path)) {
      this.identity.set(`${current.workspaceId}\u0000${initialRow.path}`, {
        path: initialRow.path, workspaceId: current.workspaceId, canonicalRoot: currentRoot,
      })
    }
    // 活动根被删除后以 detached 持久化，重启时不能把它重新登记为工作区。
    if (!this.entries.has(current.workspaceId) && !this.detached.has(current.workspaceId)) {
      this.entries.set(current.workspaceId, current)
    }
    for (const id of this.entries.keys()) this.detached.delete(id)
    const active = this.entryForPath(initial) ?? current
    this.trim(new Set([current.workspaceId, active.workspaceId]))
    this.trimDetached()
  }

  private registeredTarget(entry: LocalWorkspace): string | undefined {
    return this.identity.get(`${entry.workspaceId}\u0000${entry.path}`)?.canonicalRoot
  }

  private targetChanged(entry: LocalWorkspace): boolean {
    const registered = this.registeredTarget(entry)
    if (registered === undefined || !existsSync(entry.path)) return false
    try { return canonicalWorkspaceRoot(entry.path) !== registered }
    catch { return true }
  }

  private replacementFor(entry: LocalWorkspace): LocalWorkspace | undefined {
    for (const row of this.identity.values()) {
      if (row.workspaceId !== entry.workspaceId || row.path === entry.path || this.stalePaths.has(row.path)) continue
      if (!existsSync(row.path) || !statSync(row.path).isDirectory()) continue
      if (row.canonicalRoot !== undefined && canonicalWorkspaceRoot(row.path) !== row.canonicalRoot) continue
      return { workspaceId: entry.workspaceId, path: row.path, title: entry.title }
    }
    return undefined
  }

  private markStale(entry: LocalWorkspace): LocalWorkspace | undefined {
    const active = this.entries.get(entry.workspaceId)?.path === entry.path
    const detached = this.detached.get(entry.workspaceId)?.path === entry.path
    this.stalePaths.add(resolve(entry.path))
    this.identity.delete(`${entry.workspaceId}\u0000${entry.path}`)
    if (active) this.entries.delete(entry.workspaceId)
    if (detached) this.detached.delete(entry.workspaceId)
    // 同一 ID 下还有有效真实路径时，用真实路径继续显示/授权，不能整个 ID 删掉。
    const replacement = this.replacementFor(entry)
    if (replacement === undefined) return undefined
    if (active) this.entries.set(entry.workspaceId, replacement)
    else if (detached) this.detached.set(entry.workspaceId, replacement)
    return replacement
  }

  private entryForPath(path: string): LocalWorkspace | undefined {
    for (const entry of [...this.entries.values(), ...this.detached.values()]) {
      const current = this.targetChanged(entry) ? this.markStale(entry) : entry
      if (current !== undefined && sameWorkspace(current.path, path)) return current
    }
    return undefined
  }

  /** 运行时解析：登记后 junction 改指时移除旧登记，绝不用旧 ID 启动新目标。 */
  currentIdForPath(path: string): string {
    return this.entryForPath(path)?.workspaceId ?? row(path).workspaceId
  }

  /** 去重前的全部登记路径与 canonical ID；供旧 ID 迁移使用。 */
  workspaceIdentityRows(): readonly WorkspaceIdentityRow[] { return [...this.identity.values()] }

  /** 把当前登记写回 canonical workspaceId；去重前的别名路径也保留，重启后仍能迁移旧 ID。 */
  persistIndex(): void { this.persist() }

  private reconcileStale(): void {
    for (const entry of [...this.entries.values(), ...this.detached.values()]) {
      if (this.targetChanged(entry)) this.markStale(entry)
    }
  }

  list(): readonly LocalWorkspace[] {
    this.reconcileStale()
    return [...this.entries.values()]
  }

  /** 已删除登记但仍保留在“未分组”中的工作区根；用于继续列出和打开其会话。 */
  listDetached(): readonly LocalWorkspace[] {
    this.reconcileStale()
    return [...this.detached.values()]
  }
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
    const candidateRoot = canonicalWorkspaceRoot(candidate.path)
    if (!this.stalePaths.has(candidate.path)) {
      this.identity.set(`${candidate.workspaceId}\u0000${candidate.path}`, {
        path: candidate.path, workspaceId: candidate.workspaceId, canonicalRoot: candidateRoot,
      })
    }
    const pickedRow = row(path)
    if (!this.stalePaths.has(pickedRow.path)) {
      this.identity.set(`${candidate.workspaceId}\u0000${pickedRow.path}`, {
        path: pickedRow.path, workspaceId: candidate.workspaceId, canonicalRoot: candidateRoot,
      })
    }
    const activeRow = this.entryForPath(activePath) ?? row(activePath)
    const activeRoot = canonicalWorkspaceRoot(activeRow.path)
    if (!this.stalePaths.has(activeRow.path)) {
      this.identity.set(`${activeRow.workspaceId}\u0000${activeRow.path}`, {
        path: activeRow.path, workspaceId: activeRow.workspaceId, canonicalRoot: activeRoot,
      })
    }
    const activePickedRow = row(activePath)
    if (!this.stalePaths.has(activePickedRow.path)) {
      this.identity.set(`${activeRow.workspaceId}\u0000${activePickedRow.path}`, {
        path: activePickedRow.path, workspaceId: activeRow.workspaceId, canonicalRoot: activeRoot,
      })
    }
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

  private assertTargetCurrent(entry: LocalWorkspace): void {
    if (!this.targetChanged(entry)) return
    this.markStale(entry)
    throw new Error('Workspace target changed')
  }

  /** 只解析仍登记的工作区。 */
  resolve(id: string): LocalWorkspace {
    const entry = this.entries.get(id)
    if (entry === undefined) throw new Error('Workspace is unavailable')
    this.assertTargetCurrent(entry)
    if (!existsSync(entry.path) || !statSync(entry.path).isDirectory()) throw new Error('Workspace is unavailable')
    return entry
  }

  /** 打开会话时要求工程目录可用；清理应用状态时也允许工程目录已移除。 */
  resolveAny(id: string, { requireDirectory = true }: { requireDirectory?: boolean } = {}): LocalWorkspace {
    const entry = this.entries.get(id) ?? this.detached.get(id)
    if (entry === undefined) throw new Error('Workspace is unavailable')
    this.assertTargetCurrent(entry)
    if (requireDirectory && (!existsSync(entry.path) || !statSync(entry.path).isDirectory())) throw new Error('Workspace is unavailable')
    return entry
  }

  private persist(): void {
    mkdirSync(dirname(this.file), { recursive: true })
    const temporary = `${this.file}.tmp`
    const identityFor = (path: string, workspaceId: string): string =>
      [...this.identity.values()].find(row => row.path === path && row.workspaceId === workspaceId)?.canonicalRoot
      ?? canonicalWorkspaceRoot(path)
    const records = [
      ...[...this.entries.values()].map(({ path, title, workspaceId }) =>
        ({ path, title, workspaceId, canonicalRoot: identityFor(path, workspaceId), ...(this.stalePaths.has(path) ? { stale: true } : {}) })),
      ...[...this.detached.values()].map(({ path, title, workspaceId }) =>
        ({ path, title, workspaceId, canonicalRoot: identityFor(path, workspaceId), detached: true, ...(this.stalePaths.has(path) ? { stale: true } : {}) })),
    ] as Array<{ path: string; title: string; workspaceId: string; canonicalRoot: string; detached?: true; stale?: true }>
    const seen = new Set(records.map(record => record.path))
    // 别名/junction 登记在新版本合并为同一 canonical ID；保留其路径，旧 ID 才能持续映射。
    for (const identity of this.identity.values()) {
      if (records.length >= MAX_SAVED) break
      if (this.stalePaths.has(identity.path)) continue
      if (seen.has(identity.path)) continue
      const entry = this.entries.get(identity.workspaceId) ?? this.detached.get(identity.workspaceId)
      if (entry === undefined) continue
      seen.add(identity.path)
      records.push({
        path: identity.path, title: entry.title, workspaceId: identity.workspaceId,
        canonicalRoot: identity.canonicalRoot ?? canonicalWorkspaceRoot(identity.path),
        ...(this.entries.has(identity.workspaceId) ? {} : { detached: true }),
      })
    }
    // 目标已变化的别名即使不再属于任何显示项，也要保留 stale 记录，避免下次启动重新建立映射。
    for (const path of this.stalePaths) {
      if (records.length >= MAX_SAVED) break
      if (seen.has(path)) continue
      seen.add(path)
      records.push({ path, title: path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path,
        workspaceId: workspaceIdForPath(path), canonicalRoot: canonicalWorkspaceRoot(path), stale: true })
    }
    writeFileSync(temporary, JSON.stringify(records), 'utf8')
    renameSync(temporary, this.file)
  }
}
