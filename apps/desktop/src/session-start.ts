/** 启动时选择最近的非空历史会话，不改变 Host 的会话列表与持久化格式。 */
import { join } from 'node:path'
import { readCodingSessionEntries } from '@agent-desktop/desktop-host/session-catalog'

/**
 * 选择工作区最近更新的非空会话。
 * @param workspaceRoot 工作区根目录。
 * @returns 会话 id；无索引或只有空会话时 undefined（调用方回落到 desktop-session）。
 */
export function lastSessionIdFor(workspaceRoot: string): string | undefined {
  const entries = readCodingSessionEntries(join(workspaceRoot, '.mcu-desktop'))
  const candidate = [...entries]
    .filter(entry => entry.blank !== true)
    .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))[0]
  return candidate?.id
}

/** One registered workspace root used to find the most recent non-blank history entry. */
export interface WorkspaceHistoryRoot {
  workspaceId: string
  path: string
}

/**
 * Find the most recent non-blank historical session across registered workspaces.
 * Used by the preload before DSH's own selection store is read, so a blank
 * persisted selection cannot hide all existing conversations after restart.
 */
export function bestHistoricalSessionId(roots: readonly WorkspaceHistoryRoot[]): string | undefined {
  let best: { workspaceId: string; sessionId: string; updatedAt: number } | undefined
  for (const root of roots) {
    for (const entry of readCodingSessionEntries(join(root.path, '.mcu-desktop'))) {
      if (entry.blank === true) continue
      const updatedAt = entry.updatedAt ?? 0
      if (best === undefined || updatedAt > best.updatedAt) {
        best = { workspaceId: root.workspaceId, sessionId: entry.id, updatedAt }
      }
    }
  }
  return best === undefined ? undefined : `${best.workspaceId}:${best.sessionId}`
}
