import type { CodingQueryWorkspace } from '@agent-desktop/desktop-host/coding-session-queries'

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
