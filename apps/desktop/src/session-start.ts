/** 启动时选择最近的非空历史会话，不改变 Host 的会话列表与持久化格式。 */
import { randomUUID } from 'node:crypto'
import { codingSessionIndexExists, readCodingSessionEntries, SessionIndexError } from '@agent-desktop/desktop-host/session-catalog'

function readableSessions(stateRoot: string): ReturnType<typeof readCodingSessionEntries> {
  try {
    return readCodingSessionEntries(stateRoot)
  } catch (error) {
    // Leave corrupt indexes to the Host to report; other workspaces can still be restored.
    if (error instanceof SessionIndexError) return []
    throw error
  }
}

function lastNonBlank(entries: ReturnType<typeof readCodingSessionEntries>): string | undefined {
  return entries.filter(entry => entry.blank !== true)
    .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))[0]?.id
}

/**
 * 选择工作区最近更新的非空会话。
 * @param stateRoot 工作区状态根；旧 `.mcu-desktop` 不参与回退。
 * @returns 会话 id；无索引、只有空会话或索引损坏时 undefined（调用方回落到 desktop-session，Host 会报告索引错误）。
 */
export function lastSessionIdFor(stateRoot: string): string | undefined {
  return lastNonBlank(readableSessions(stateRoot))
}

/** Pick a target the Host can use without falling back to an archived index row. */
export function codingStartupTarget(stateRoot: string, workspaceId: string, archivedSessions: ReadonlySet<string>, preferred?: string):
  { sessionId: string; createInitialSession?: true } {
  const entries = readableSessions(stateRoot)
  const archived = (id: string) => archivedSessions.has(`${workspaceId}:${id}`)
  const visible = entries.filter(entry => !archived(entry.id))
  const fallback = 'desktop-session'
  if (preferred !== undefined && preferred.trim() !== '' && !archived(preferred)) {
    return codingSessionIndexExists(stateRoot) && !visible.some(entry => entry.id === preferred)
      ? { sessionId: preferred, createInitialSession: true } : { sessionId: preferred }
  }
  if (visible.length === entries.length && !archived(fallback)) {
    return { sessionId: lastNonBlank(visible) ?? fallback }
  }
  const sessionId = lastNonBlank(visible) ?? visible[0]?.id
  return sessionId === undefined ? { sessionId: randomUUID(), createInitialSession: true } : { sessionId }
}

/** One registered workspace root used to find the most recent non-blank history entry. */
export interface WorkspaceHistoryRoot {
  workspaceId: string
  path: string
  stateRoot: string
}

/**
 * Find the most recent non-blank historical session across registered workspaces.
 * Used by the preload before DSH's own selection store is read, so a blank
 * persisted selection cannot hide all existing conversations after restart.
 */
export function bestHistoricalSessionId(roots: readonly WorkspaceHistoryRoot[], archivedSessions?: ReadonlySet<string>): string | undefined {
  let best: { workspaceId: string; sessionId: string; updatedAt: number } | undefined
  for (const root of roots) {
    for (const entry of readableSessions(root.stateRoot)) {
      if (entry.blank === true || archivedSessions?.has(`${root.workspaceId}:${entry.id}`) === true) continue
      const updatedAt = entry.updatedAt ?? 0
      if (best === undefined || updatedAt > best.updatedAt) {
        best = { workspaceId: root.workspaceId, sessionId: entry.id, updatedAt }
      }
    }
  }
  return best === undefined ? undefined : `${best.workspaceId}:${best.sessionId}`
}
