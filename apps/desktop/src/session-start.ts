/** 启动时选择最近的非空历史会话，不改变 Host 的会话列表与持久化格式。 */
import { readCodingSessionEntries, SessionIndexError } from '@agent-desktop/desktop-host/session-catalog'

/**
 * 选择工作区最近更新的非空会话。
 * @param stateRoot 工作区状态根；旧 `.mcu-desktop` 不参与回退。
 * @returns 会话 id；无索引、只有空会话或索引损坏时 undefined（调用方回落到 desktop-session，Host 会报告索引错误）。
 */
export function lastSessionIdFor(stateRoot: string): string | undefined {
  let entries: ReturnType<typeof readCodingSessionEntries>
  try {
    entries = readCodingSessionEntries(stateRoot)
  } catch (error) {
    // The Host must start far enough to project session-index-invalid; a corrupt
    // index cannot abort desktop initialization in the preload path.
    if (error instanceof SessionIndexError) return undefined
    throw error
  }
  const candidate = [...entries]
    .filter(entry => entry.blank !== true)
    .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))[0]
  return candidate?.id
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
export function bestHistoricalSessionId(roots: readonly WorkspaceHistoryRoot[]): string | undefined {
  let best: { workspaceId: string; sessionId: string; updatedAt: number } | undefined
  for (const root of roots) {
    let entries: ReturnType<typeof readCodingSessionEntries>
    try {
      entries = readCodingSessionEntries(root.stateRoot)
    } catch (error) {
      // One corrupt workspace must not hide healthy histories in other workspaces.
      if (error instanceof SessionIndexError) continue
      throw error
    }
    for (const entry of entries) {
      if (entry.blank === true) continue
      const updatedAt = entry.updatedAt ?? 0
      if (best === undefined || updatedAt > best.updatedAt) {
        best = { workspaceId: root.workspaceId, sessionId: entry.id, updatedAt }
      }
    }
  }
  return best === undefined ? undefined : `${best.workspaceId}:${best.sessionId}`
}
