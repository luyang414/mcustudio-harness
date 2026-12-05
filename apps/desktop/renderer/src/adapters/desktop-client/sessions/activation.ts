import type { CodingAction, CodingActionResult, CodingView, CodingWorkspaceSummary, DesktopView } from '@agent-desktop/desktop-protocol'
import type { LiveView } from '../binding'
import { pollDelay, streamDenied, type RecordValue } from '../rpc'
import { dshSessionId, splitDshSessionId } from '../session-id'

type ActivationPreview = { reference: NonNullable<ReturnType<typeof splitDshSessionId>> }

interface SessionActivationDeps {
  current(): LiveView | undefined
  opening(signal: AbortSignal): Promise<LiveView>
  getView(): Promise<DesktopView>
  acceptView(view: DesktopView): void
  sessionState(): Promise<{ readonly archivedSessionIds: readonly string[] }>
  workspaceCatalog(coding: CodingView): Promise<readonly CodingWorkspaceSummary[]>
  changeWorkspace(input: { workspaceId: string; targetSessionId: string }, signal: AbortSignal): Promise<LiveView>
  switchSession(input: Extract<CodingAction, { kind: 'switchSession' }>, signal: AbortSignal): Promise<CodingActionResult>
  notify(): void
}

export class SessionActivationError extends Error {
  readonly dshRemoteStreamFailure: { kind: 'remote'; code: string; details: RecordValue }

  constructor(code: string, message: string) {
    super(message)
    this.dshRemoteStreamFailure = { kind: 'remote', code, details: {} }
  }
}

export function createSessionActivation(deps: SessionActivationDeps) {
  let sessionActivation = Promise.resolve()
  const pendingActivations = new Map<string, Promise<LiveView>>()

  async function followTarget(target: string, start: LiveView, signal: AbortSignal, preview: ActivationPreview | undefined): Promise<LiveView> {
    const reference = splitDshSessionId(target)
    if (reference === undefined) throw streamDenied()
    let live = start
    for (let attempt = 0; attempt < 60; attempt += 1) {
      signal.throwIfAborted()
      if (live.sessionId === target) return live
      if (preview !== undefined && preview.reference.workspaceId !== live.coding.workspaceId) {
        live = await deps.changeWorkspace({ workspaceId: preview.reference.workspaceId,
          targetSessionId: preview.reference.sessionId }, signal)
        continue
      }
      let member = live.coding.sessions?.find(({ id }) => dshSessionId(live.coding.workspaceId, id) === target)
      if (member === undefined) {
        const catalog = await deps.workspaceCatalog(live.coding)
        const owner = catalog.find(item => item.sessions?.some(row => dshSessionId(item.workspaceId, row.id) === target))
        if (owner === undefined) throw streamDenied()
        if (owner.workspaceId !== live.coding.workspaceId) {
          live = await deps.changeWorkspace({ workspaceId: owner.workspaceId, targetSessionId: reference.sessionId }, signal)
          continue
        }
        member = live.coding.sessions?.find(({ id }) => dshSessionId(live.coding.workspaceId, id) === target)
        if (member === undefined) {
          // Startup can expose a ready Host before its index finishes moving.
          await pollDelay(signal, 100)
          live = await deps.opening(signal)
          continue
        }
      }
      const changedHost = live.context.hostInstanceId
      let result: CodingActionResult
      try {
        result = await deps.switchSession({ kind: 'switchSession', context: live.context, targetSessionId: member.id }, signal)
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof SessionActivationError) throw error
        const now = deps.current()
        if (now === undefined || now.context.hostInstanceId === changedHost) throw streamDenied()
        live = now
        continue
      }
      signal.throwIfAborted()
      if (result.agentPresetError !== undefined) throw new SessionActivationError(result.agentPresetError.code, result.agentPresetError.message)
      const switched = deps.current()
      if (switched?.sessionId === target) return switched
      live = switched ?? live
      if (attempt > 0 && live.sessionId !== target) {
        await pollDelay(signal, 100)
        live = await deps.opening(signal)
      }
    }
    throw streamDenied()
  }

  function activate(target: string, workspaceId: string, signal: AbortSignal, preview: Promise<ActivationPreview | undefined>) {
    // Electron invokes already in flight still own Main's workspace lock after the stream is aborted.
    const next = sessionActivation.then(async () => {
      signal.throwIfAborted()
      const saved = await preview
      signal.throwIfAborted()
      if ((await deps.sessionState()).archivedSessionIds.includes(target)) {
        throw new SessionActivationError('workspace/session-archived', '会话已归档，请先取消归档。')
      }
      let retrySignal = signal
      for (;;) {
        retrySignal.throwIfAborted()
        deps.acceptView(await deps.getView())
        try {
          return await followTarget(target, await deps.opening(retrySignal), retrySignal, saved)
        } catch (error) {
          signal.throwIfAborted()
          if (!(error instanceof SessionActivationError) || retrySignal.aborted) throw error
          const { code } = error.dshRemoteStreamFailure
          if (code !== 'workspace/busy' && code !== 'session/inactive') throw error
          // Main rejected before dispatch. Re-resolve the target against the next view.
          if (retrySignal === signal) retrySignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)])
          await pollDelay(retrySignal, 100)
        }
      }
    }).finally(() => {
      if (pendingActivations.get(workspaceId) === next) {
        pendingActivations.delete(workspaceId)
        deps.notify()
      }
    })
    pendingActivations.set(workspaceId, next)
    sessionActivation = next.then(() => undefined, () => undefined)
    return next
  }

  function hasPending(workspaceId?: string): boolean {
    return workspaceId === undefined ? pendingActivations.size > 0 : pendingActivations.has(workspaceId)
  }

  return { activate, hasPending }
}
