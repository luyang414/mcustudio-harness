import { matchesCodingContext, parseHostParams, type CodingActionContext } from '@agent-desktop/desktop-protocol'
import { canonicalWorkspaceRoot, workspaceFiles, workspaceRealPath } from '@agent-desktop/workspace-fs'
import type { HostClient } from '../host-client.js'
import type { LocalWorkspaces } from '../local-workspaces.js'
import type { ProjectWindowRegistry } from '../project-window-registry.js'
import { readScopedWorkspaceFile, workspaceFileProjectKey } from '../scoped-workspace-files.js'
import { publishWorkspaceSwitch, routeWorkspaceWindow, startReplacementHost, WorkspaceBootError } from '../workspace-host.js'
import type { WorkspaceRuntime } from './runtime.js'

type InvokeEvent = Electron.IpcMainInvokeEvent

export const workspaceBusyReply = { error: { code: 'workspace/busy', message: '工作区正在切换，请稍后重试。' } } as const

interface WorkspaceIpcDependencies {
  readonly runtime: WorkspaceRuntime
  readonly windows: Pick<ProjectWindowRegistry, 'window' | 'windowForProject'>
  readonly workspaces: () => Pick<LocalWorkspaces, 'registerActive' | 'adopt' | 'resolveAny' | 'currentIdForPath'>
  readonly acceptsOperations: () => boolean
  readonly configuringModel: () => boolean
  readonly canReadFiles: () => boolean
  readonly isFrame: (event: InvokeEvent) => boolean
  readonly windowId: (event: InvokeEvent) => string | undefined
  readonly createdRoot: (frame: Electron.WebFrameMain) => string | undefined
  readonly assertRootAllowed: (root: string) => void
  readonly archived: (workspaceId: string, sessionId: string) => boolean
  readonly hasSavedSession: (workspaceId: string, sessionId: string) => boolean
  readonly activeTasks: () => Promise<{ tasks: readonly unknown[]; known: boolean }>
  readonly assertNoPendingBuildSwitch: (root: string) => Promise<void>
  readonly waitForHostExits: () => Promise<void>
  readonly createHost: (root: string, workspaceId: string, sessionId?: string) => HostClient
  readonly lastSessionInWindow: (windowId: string) => string | undefined
  readonly rememberProjectRoot: (root: string) => void
  readonly moveWindow: (windowId: string, root: string) => void
  readonly pushView: () => void
  readonly selectSession: (windowId: string, workspaceId: string, sessionId: string, replacing?: string) => void
  readonly focusWindow: (windowId: string) => void
  readonly pushCatalog: () => void
  readonly read?: typeof workspaceFiles
}

export function workspaceCodingContext(client: HostClient, payload: unknown): CodingActionContext {
  const input = parseHostParams('codingAction', { kind: 'createSession', context: payload })
  if (!input.ok || !matchesCodingContext(client.instanceId, client.snapshot()?.coding, input.value.context)) {
    throw new Error('Inactive workspace context')
  }
  return input.value.context
}

export function registerWorkspaceIpc(ipc: Pick<Electron.IpcMain, 'handle'>, deps: WorkspaceIpcDependencies): void {
  const { runtime, windows } = deps
  ipc.handle('desktop:dsh-open-workspace', async (event, payload: unknown) => {
    const frame = event.senderFrame
    if (frame === null) throw new Error('Workspace is unavailable')
    const isFrameCurrent = () => event.senderFrame === frame && !frame.isDestroyed() && deps.isFrame(event)
    if (!deps.acceptsOperations() || !isFrameCurrent() || deps.configuringModel()
      || typeof payload !== 'object' || payload === null) throw new Error('Workspace is unavailable')
    const input = payload as Record<string, unknown>
    if (runtime.busy) {
      if (typeof input['workspaceId'] === 'string' && typeof input['targetSessionId'] === 'string' && input['path'] === undefined) {
        return workspaceBusyReply
      }
      throw new Error('Workspace is unavailable')
    }
    const { client: owner, root } = runtime.current()
    workspaceCodingContext(owner, input['context'])
    const senderWindow = deps.windowId(event)
    const sourceProjectKey = senderWindow === undefined ? undefined : windows.window(senderWindow)?.projectKey
    if (senderWindow === undefined || sourceProjectKey === undefined || sourceProjectKey !== runtime.bindingFor(owner)?.projectKey) {
      throw new Error('Inactive workspace window')
    }
    const ownsSource = () => deps.acceptsOperations() && isFrameCurrent() && runtime.client === owner && deps.windowId(event) === senderWindow
      && windows.window(senderWindow)?.projectKey === sourceProjectKey
    let registeredPath = false
    let sentTransition = false
    let transitionCommitted = false
    runtime.setBusy(true)
    try {
      const { tasks, known } = await deps.activeTasks()
      if (!ownsSource()) throw new Error('Workspace is unavailable')
      const context = workspaceCodingContext(owner, input['context'])
      if (!known || tasks.length > 0) throw new Error('Stop the active turn before switching workspace')

      const requestedPath = input['path']
      const targetSessionId = input['targetSessionId']
      if (targetSessionId !== undefined && (typeof targetSessionId !== 'string'
        || typeof input['workspaceId'] !== 'string' || requestedPath !== undefined)) throw new Error('Invalid workspace session target')
      const workspaces = deps.workspaces()
      if (typeof requestedPath === 'string') deps.assertRootAllowed(requestedPath)
      const createdRoot = deps.createdRoot(frame)
      const createdHere = typeof requestedPath === 'string' && requestedPath === createdRoot
        && workspaceRealPath(requestedPath) === createdRoot
      const entry = typeof requestedPath === 'string'
        ? (createdHere ? workspaces.registerActive(requestedPath, root) : workspaces.adopt(requestedPath, root))
        : typeof input['workspaceId'] === 'string' ? workspaces.resolveAny(input['workspaceId']) : undefined
      if (entry === undefined) throw new Error('Unknown workspace')
      registeredPath = typeof requestedPath === 'string'
      deps.assertRootAllowed(entry.path)
      if (typeof targetSessionId === 'string' && deps.archived(entry.workspaceId, targetSessionId)) {
        return { error: { code: 'workspace/session-archived' as const, message: '会话已归档，请先取消归档。' } }
      }

      // Host 切换按持久化 ID 判断，窗口复用按真实工程键判断。
      const activeWorkspaceId = owner.snapshot()?.coding?.workspaceId ?? workspaces.currentIdForPath(root)
      if (entry.workspaceId === activeWorkspaceId) {
        if (typeof targetSessionId === 'string' && targetSessionId !== context.sessionId) {
          if (!owner.snapshot()?.coding?.sessions?.some(row => row.id === targetSessionId)
            && !deps.hasSavedSession(entry.workspaceId, targetSessionId)) throw new Error('Unknown workspace session')
          const result = await owner.call('codingAction', { kind: 'switchSession', context, targetSessionId })
          if (result.agentPresetError !== undefined) return { error: { ...result.agentPresetError, code: 'agent-preset/unavailable' as const } }
          if (result.sessionId !== targetSessionId) throw new Error('Workspace session did not switch')
          deps.pushView()
        }
        return entry
      }

      await deps.assertNoPendingBuildSwitch(root)
      await deps.waitForHostExits()
      if (!ownsSource()) throw new Error('Workspace is unavailable')
      workspaceCodingContext(owner, context)
      // 等待期间 junction 可能改指，启动 Host 前按登记 ID 重新解析。
      const current = workspaces.resolveAny(entry.workspaceId)
      deps.assertRootAllowed(current.path)
      if (typeof targetSessionId === 'string' && !deps.hasSavedSession(current.workspaceId, targetSessionId)) {
        throw new Error('Unknown workspace session')
      }
      const requestedWindow = routeWorkspaceWindow(windows, senderWindow, current.path)
      const preferred = typeof targetSessionId === 'string' ? targetSessionId
        : requestedWindow.existing ? deps.lastSessionInWindow(requestedWindow.windowId) : undefined
      const targetProjectKey = canonicalWorkspaceRoot(current.path)
      if (typeof targetSessionId === 'string' && !requestedWindow.existing) {
        runtime.beginFileTransition({ windowId: senderWindow, sourceProjectKey, workspaceId: current.workspaceId, targetProjectKey, frame })
        frame.send('desktop:dsh-workspace-file-transition', current.workspaceId)
        sentTransition = true
      }

      let replacement: HostClient
      try {
        const candidate = deps.createHost(current.path, current.workspaceId, preferred)
        replacement = await startReplacementHost(owner, candidate, () => ownsSource()
          && matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, context)
          && canonicalWorkspaceRoot(current.path) === targetProjectKey)
      } catch (error) {
        if (typeof targetSessionId === 'string' && error instanceof WorkspaceBootError && error.reason === 'agent-preset-unavailable') {
          return { error: { code: 'agent-preset/unavailable' as const, message: error.message } }
        }
        throw error
      }
      runtime.publish(replacement, current.path)
      deps.rememberProjectRoot(current.path)
      const openedInOtherWindow = publishWorkspaceSwitch(windows, senderWindow, current.path, () => {
        if (windows.window(senderWindow)?.projectKey === sourceProjectKey) deps.moveWindow(senderWindow, current.path)
        transitionCommitted = windows.window(senderWindow)?.projectKey === targetProjectKey
      }, deps.pushView, destination => {
        // 恢复发起窗口的乐观选择，让目标窗口接收新会话。
        if (typeof targetSessionId === 'string') deps.selectSession(senderWindow, context.workspaceId, context.sessionId,
          `${current.workspaceId}:${targetSessionId}`)
        const selected = replacement.snapshot()?.coding
        if (selected !== undefined) deps.selectSession(destination, selected.workspaceId, selected.sessionId)
        deps.focusWindow(destination)
      })
      return openedInOtherWindow ? { workspaceId: current.workspaceId, openedInOtherWindow: true as const } : current
    } finally {
      runtime.endFileTransition(transitionCommitted)
      runtime.setBusy(false)
      if (sentTransition && isFrameCurrent()) frame.send('desktop:dsh-workspace-file-transition', undefined)
      if (registeredPath && runtime.client === owner) deps.pushCatalog()
    }
  })

  ipc.handle('desktop:workspace-files', (event, payload: unknown) => {
    const frame = event.senderFrame
    if (frame === null) return undefined
    const transition = runtime.fileTransitionFor(frame)
    let usedTransition = false
    return readScopedWorkspaceFile(payload,
      () => deps.canReadFiles() && event.senderFrame === frame && !frame.isDestroyed() && deps.isFrame(event),
      workspaceId => {
        const sender = deps.windowId(event)
        if (sender === undefined || (usedTransition && transition?.revoked)) return undefined
        // A later attempt at the same project cannot renew an earlier read's authorization.
        const active = transition === runtime.fileTransitionFor(frame) ? transition : undefined
        const projectKey = workspaceFileProjectKey(windows, sender, workspaceId, active)
        if (active !== undefined && projectKey === active.targetProjectKey && projectKey !== windows.window(sender)?.projectKey) {
          usedTransition = true
        }
        return projectKey
      },
      workspaceId => {
        const entry = deps.workspaces().resolveAny(workspaceId)
        const root = workspaceRealPath(entry.path)
        deps.assertRootAllowed(root)
        return { root, registeredPath: entry.path }
      }, deps.read ?? workspaceFiles)
  })
}
