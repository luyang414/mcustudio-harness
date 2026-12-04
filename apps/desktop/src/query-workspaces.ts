import type { CodingQueryWorkspace } from '@agent-desktop/desktop-host/coding-session-queries'
import type { CodingQueryFailure, CodingQueryResult } from '@agent-desktop/desktop-protocol'
import { HostRpcError } from './host-client.js'

export async function queryWhileCurrent(
  current: () => boolean, read: () => Promise<CodingQueryResult>,
): Promise<CodingQueryResult> {
  const cancelled: CodingQueryFailure = { kind: 'error', code: 'cancelled', message: '会话已切换。' }
  if (!current()) return cancelled
  try {
    const result = await read()
    return current() ? result : cancelled
  } catch (error) {
    if (!current() || (error instanceof HostRpcError && error.code === 'not-found')) return cancelled
    if (error instanceof HostRpcError && (error.code === 'host-exit' || error.code === 'not-ready')) {
      return { kind: 'error', code: 'unavailable', message: '会话查询暂不可用。' }
    }
    throw error
  }
}

export interface RegisteredWorkspaceRow {
  readonly workspaceId: string
  readonly title: string
  readonly path: string
}

/**
 * 构建跨工程查询列表。单个状态根异常只跳过所属工程，不影响其它工程；
 * 调用方负责记录诊断。
 */
export function queryWorkspaces(
  rows: readonly RegisteredWorkspaceRow[],
  stateRootFor: (workspaceId: string) => string,
  onSkip: (workspaceId: string, error: unknown) => void,
): CodingQueryWorkspace[] {
  const workspaces: CodingQueryWorkspace[] = []
  for (const row of rows) {
    try {
      workspaces.push({ workspaceId: row.workspaceId, workspaceName: row.title, workspaceRoot: row.path, stateRoot: stateRootFor(row.workspaceId) })
    } catch (error) {
      onSkip(row.workspaceId, error)
    }
  }
  return workspaces
}
