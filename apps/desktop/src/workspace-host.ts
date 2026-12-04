import type { HostClient } from './host-client.js'
import type { DesktopView } from '@agent-desktop/desktop-protocol'
import type { ProjectWindowRegistry } from './project-window-registry.js'

export function projectHostView(view: DesktopView, hostProjectKey: string | undefined, windowProjectKey: string | undefined): DesktopView {
  return windowProjectKey !== undefined && windowProjectKey === hostProjectKey ? view
    : { viewRevision: view.viewRevision, connection: 'starting' }
}

export function routeWorkspaceWindow(windows: Pick<ProjectWindowRegistry, 'windowForProject'>, sender: string, targetRoot: string) {
  const target = windows.windowForProject(targetRoot)
  return target !== undefined && target !== sender ? { windowId: target, existing: true } : { windowId: sender, existing: false }
}

/** Resolve the destination again after startup, then publish using its registered ownership. */
export function publishWorkspaceSwitch(windows: Pick<ProjectWindowRegistry, 'windowForProject'>, sender: string, targetRoot: string,
  reassignSender: () => void, publish: () => void, revealExisting: (windowId: string) => void): boolean {
  const destination = routeWorkspaceWindow(windows, sender, targetRoot)
  if (!destination.existing) reassignSender()
  publish()
  if (destination.existing) revealExisting(destination.windowId)
  return destination.existing
}

/** Resume the last focused project once the workspace lock is released. */
export function createWorkspaceFocusResume(isBusy: () => boolean, isFocused: (windowId: string) => boolean,
  resume: (windowId: string) => void) {
  let pending: string | undefined
  const resumeFocused = (windowId: string): void => {
    if (isFocused(windowId)) resume(windowId)
  }
  return {
    request(windowId: string): void {
      if (isBusy()) { pending = windowId; return }
      pending = undefined
      resumeFocused(windowId)
    },
    onIdle(): void {
      if (pending === undefined) return
      queueMicrotask(() => {
        if (isBusy() || pending === undefined) return
        const windowId = pending
        pending = undefined
        resumeFocused(windowId)
      })
    },
  }
}

type Candidate = Pick<HostClient, 'start' | 'dispose'> & {
  view?(): { snapshot?: { session: { status: string; reason?: string; error?: string } } }
}

export class WorkspaceBootError extends Error {
  constructor(readonly reason: string | undefined, message: string) {
    super(message)
  }
}

export async function waitForWorkspaceBoot(host: Required<Pick<Candidate, 'view'>>) {
  const deadline = Date.now() + 15_000
  for (;;) {
    const session = host.view().snapshot?.session
    if (session?.status === 'ready' || session?.status === 'failed'
      || (session?.status === 'idle' && session.reason !== undefined)) return session
    if (Date.now() >= deadline) throw new Error('Workspace session did not finish starting')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

/** Keep the visible workspace until both the process and its Coding session are ready. */
export async function startReplacementHost<T extends Candidate>(owner: Pick<HostClient, 'start' | 'dispose'>, candidate: T,
  canCommit?: () => boolean): Promise<T> {
  try {
    await candidate.start()
    if (candidate.view !== undefined) {
      const session = await waitForWorkspaceBoot({ view: () => candidate.view!() })
      if (session.status !== 'ready' && session.status !== 'idle') {
        throw new WorkspaceBootError(session.reason, session.error ?? 'Workspace session failed to start')
      }
    }
    if (canCommit?.() === false) throw new WorkspaceBootError('superseded', 'Workspace activation was superseded')
    await owner.dispose()
  }
  catch (error) { await candidate.dispose(); throw error }
  return candidate
}
