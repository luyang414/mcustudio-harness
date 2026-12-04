import { parseHostResult, scopedWorkspaceFileRequestAt, type WorkspaceFileOperation, type WorkspaceFileResult } from '@agent-desktop/desktop-protocol'
import { canonicalWorkspaceRoot } from '@agent-desktop/agent-host/workspace-identity'
import type { ProjectWindowRegistry } from './project-window-registry.js'

interface ResolvedWorkspace {
  readonly root: string
  readonly registeredPath: string
}

export interface WorkspaceFileTransition {
  readonly windowId: string
  readonly sourceProjectKey: string
  readonly workspaceId: string
  readonly targetProjectKey: string
}

export function workspaceFileProjectKey(windows: Pick<ProjectWindowRegistry, 'window' | 'windowForProject'>,
  windowId: string, workspaceId: string, transition: WorkspaceFileTransition | undefined): string | undefined {
  const projectKey = windows.window(windowId)?.projectKey
  if (transition?.windowId === windowId && transition.workspaceId === workspaceId && transition.sourceProjectKey === projectKey
    && windows.windowForProject(transition.targetProjectKey) === undefined) {
    return transition.targetProjectKey
  }
  return projectKey
}

/** Recheck the registered root and the window's file access after asynchronous I/O. */
export async function readScopedWorkspaceFile(payload: unknown, accessible: () => boolean,
  projectKeyForCaller: (workspaceId: string) => string | undefined,
  resolveWorkspace: (workspaceId: string) => ResolvedWorkspace | undefined,
  read: (root: string, operation: WorkspaceFileOperation, registeredPath: string) => Promise<WorkspaceFileResult>): Promise<WorkspaceFileResult | undefined> {
  if (!accessible()) return undefined
  try {
    const { scope, ...operation } = scopedWorkspaceFileRequestAt(payload)
    const projectKey = projectKeyForCaller(scope.workspaceId)
    if (projectKey === undefined) return undefined
    const workspace = resolveWorkspace(scope.workspaceId)
    if (workspace === undefined || canonicalWorkspaceRoot(workspace.root) !== projectKey) return undefined
    const result = await read(workspace.root, operation, workspace.registeredPath)
    if (!accessible() || projectKeyForCaller(scope.workspaceId) !== projectKey) return undefined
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
