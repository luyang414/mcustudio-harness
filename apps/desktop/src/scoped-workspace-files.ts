import { parseHostResult, scopedWorkspaceFileRequestAt, type WorkspaceFileOperation, type WorkspaceFileResult } from '@agent-desktop/desktop-protocol'
import { canonicalWorkspaceRoot } from '@agent-desktop/agent-host/workspace-identity'

interface ResolvedWorkspace {
  readonly root: string
  readonly registeredPath: string
}

/** The workspace registry and the window's recorded project authorize file access. */
export async function readScopedWorkspaceFile(payload: unknown, accessible: () => boolean,
  projectKeyForCaller: () => string | undefined,
  resolveWorkspace: (workspaceId: string) => ResolvedWorkspace | undefined,
  read: (root: string, operation: WorkspaceFileOperation, registeredPath: string) => Promise<WorkspaceFileResult>): Promise<WorkspaceFileResult | undefined> {
  if (!accessible()) return undefined
  try {
    const { scope, ...operation } = scopedWorkspaceFileRequestAt(payload)
    const projectKey = projectKeyForCaller()
    if (projectKey === undefined) return undefined
    const workspace = resolveWorkspace(scope.workspaceId)
    if (workspace === undefined || canonicalWorkspaceRoot(workspace.root) !== projectKey) return undefined
    const result = await read(workspace.root, operation, workspace.registeredPath)
    if (!accessible() || projectKeyForCaller() !== projectKey) return undefined
    const current = resolveWorkspace(scope.workspaceId)
    if (current?.root === workspace.root && current.registeredPath === workspace.registeredPath
      && canonicalWorkspaceRoot(current.root) === projectKey) {
      const parsed = parseHostResult('workspaceFiles', result)
      if (parsed.ok) return parsed.value
    }
  } catch {
    // Unavailable paths, expired frames, and removed scopes are ordinary preview failures.
  }
  return undefined
}
