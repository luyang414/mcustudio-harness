/** 用户级会话置顶/归档状态：Electron 主进程是唯一写入者（见工程手册）。 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** 会话置顶与归档集合；数组顺序即展示顺序（最近置顶/归档在前）。 */
export interface SessionState {
  readonly pinnedSessionIds: readonly string[]
  readonly archivedSessionIds: readonly string[]
}

/** 单次会话状态变更。 */
export type SessionStateAction = 'pin' | 'unpin' | 'archive' | 'unarchive'

/** Called while Main holds its workspace lock, before the synchronous state write. */
export async function hasArchiveActivity(sessionId: string, host: {
  workspaceId: string
  hasPendingAction(sessionId: string): boolean
  activeTasks(): Promise<readonly { sessionId: string }[]>
}): Promise<boolean> {
  const prefix = `${host.workspaceId}:`
  if (!sessionId.startsWith(prefix)) return false
  const localSessionId = sessionId.slice(prefix.length)
  if (host.hasPendingAction(localSessionId)) return true
  return (await host.activeTasks()).some(task => task.sessionId === localSessionId)
}

/** 单个集合最多保留的会话 id 数，避免异常文件无限增长。 */
const MAX_SESSION_IDS = 5000

/** 会话 id 最大长度。 */
const MAX_SESSION_ID_LENGTH = 1024

/** 空状态；每次返回新的数组，避免调用方误改共享值。 */
function emptySessionState(): SessionState {
  return { pinnedSessionIds: [], archivedSessionIds: [] }
}

/** 会话 id 是 `<workspaceId>:<sessionId>` 形式的非空字符串（见 renderer 的 session-id.ts）。 */
function isSessionStateId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_SESSION_ID_LENGTH && value.includes(':')
}

/** 过滤非法/重复 id，保留首次出现的顺序，并应用数量上限。 */
function sanitizeIds(raw: unknown, excluded?: ReadonlySet<string>): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const ids: string[] = []
  for (const value of raw) {
    if (!isSessionStateId(value) || seen.has(value) || excluded?.has(value) === true) continue
    seen.add(value)
    ids.push(value)
    if (ids.length >= MAX_SESSION_IDS) break
  }
  return ids
}

/** 清洗状态对象：字段缺失/非法回退空数组；pinned 与 archived 交集时 archived 优先。 */
function sanitizeSessionState(raw: unknown): SessionState {
  const record = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const archivedSessionIds = sanitizeIds(record['archivedSessionIds'])
  const pinnedSessionIds = sanitizeIds(record['pinnedSessionIds'], new Set(archivedSessionIds))
  return { pinnedSessionIds, archivedSessionIds }
}

/** 会话状态文件路径。 */
export function sessionStateFileFor(dataRoot: string): string {
  return join(dataRoot, 'session-state.json')
}

/** 读取会话状态；文件缺失/损坏时回退空状态，不抛错。 */
export function readSessionState(userDataPath: string): SessionState {
  const file = sessionStateFileFor(userDataPath)
  if (!existsSync(file)) return emptySessionState()
  try {
    return sanitizeSessionState(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return emptySessionState()
  }
}

/** 把动作应用到状态上，返回新的不可变视图（不修改入参）。 */
export function applySessionState(state: SessionState, action: SessionStateAction, sessionId: string): SessionState {
  const pinnedWithout = state.pinnedSessionIds.filter(id => id !== sessionId)
  const archivedWithout = state.archivedSessionIds.filter(id => id !== sessionId)
  switch (action) {
    case 'pin':
      if (state.archivedSessionIds.includes(sessionId)) return state
      return { pinnedSessionIds: [sessionId, ...pinnedWithout].slice(0, MAX_SESSION_IDS), archivedSessionIds: archivedWithout }
    case 'unpin':
      return { pinnedSessionIds: pinnedWithout, archivedSessionIds: [...state.archivedSessionIds] }
    case 'archive':
      return { pinnedSessionIds: pinnedWithout, archivedSessionIds: [sessionId, ...archivedWithout].slice(0, MAX_SESSION_IDS) }
    case 'unarchive':
      return { pinnedSessionIds: [...state.pinnedSessionIds], archivedSessionIds: archivedWithout }
  }
}

/** 原子写入会话状态：先写 `.tmp` 再 rename，避免半截文件。 */
export function writeSessionState(userDataPath: string, state: SessionState): void {
  const file = sessionStateFileFor(userDataPath)
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.tmp`
  writeFileSync(temporary, `${JSON.stringify(sanitizeSessionState(state), null, 2)}\n`, 'utf8')
  renameSync(temporary, file)
}

/** 读-改-写一次会话状态变更，并返回落盘后的新状态。 */
export function mutateSessionState(dataRoot: string, action: SessionStateAction, sessionId: string): SessionState {
  const before = readSessionState(dataRoot)
  const next = applySessionState(before, action, sessionId)
  if (next !== before) writeSessionState(dataRoot, next)
  // 与 writeSessionState 的清洗结果保持一致，避免返回未落盘内容。
  return sanitizeSessionState(next)
}

/** 会话删除后同时移除置顶/归档残留，避免重建同名 id 时继承旧状态。 */
export function forgetSessionState(dataRoot: string, sessionId: string): SessionState {
  const before = readSessionState(dataRoot)
  const next = {
    pinnedSessionIds: before.pinnedSessionIds.filter(id => id !== sessionId),
    archivedSessionIds: before.archivedSessionIds.filter(id => id !== sessionId),
  }
  if (next.pinnedSessionIds.length !== before.pinnedSessionIds.length
    || next.archivedSessionIds.length !== before.archivedSessionIds.length) writeSessionState(dataRoot, next)
  return sanitizeSessionState(next)
}
