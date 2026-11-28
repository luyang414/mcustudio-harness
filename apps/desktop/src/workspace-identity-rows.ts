import { workspaceCanonicalId } from '@agent-desktop/agent-host/workspace-identity'

export interface WorkspaceIdentityRow {
  readonly path: string
  readonly workspaceId: string
  readonly canonicalRoot?: string
}

/** 同一 canonical root 的多条登记选同一个持久化 ID，避免先载入的别名决定旧 ID。 */
export function workspaceIdsByCanonicalRoot(rows: readonly (WorkspaceIdentityRow & { canonicalRoot: string })[]): Map<string, string> {
  const ids = new Map<string, string>()
  for (const row of rows) {
    const current = ids.get(row.canonicalRoot)
    if (current === undefined || (current === workspaceCanonicalId(row.path) && row.workspaceId !== current)) {
      ids.set(row.canonicalRoot, row.workspaceId)
    }
  }
  return ids
}
