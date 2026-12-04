import { decideView, type CodingActionContext, type CodingView, type DesktopView } from '@agent-desktop/desktop-protocol'
import type { McuDesktopApi } from '../../api'
import { dshSessionId } from './session-id'

export function bindDesktopView(
  api: Pick<McuDesktopApi, 'getView' | 'onView'>,
  sink: { accept(view: DesktopView): void; reportError(error: unknown): void },
): { readonly ready: Promise<void>; accept(view: DesktopView): void; dispose(): void } {
  let disposed = false
  let current: DesktopView | undefined
  const accept = (view: DesktopView): void => {
    if (disposed || !decideView(current, view).accept) return
    current = view
    sink.accept(view)
  }
  const off = api.onView(accept)
  const ready = (async () => {
    let initial: DesktopView
    try {
      initial = await api.getView()
    } catch (error) {
      if (!disposed && current === undefined) sink.reportError(error)
      return
    }
    accept(initial)
  })()
  return {
    ready,
    accept,
    dispose() {
      if (disposed) return
      disposed = true
      off()
    },
  }
}

export type LiveView = { view: DesktopView; coding: CodingView; context: CodingActionContext; sessionId: string }

export function liveView(view: DesktopView | undefined): LiveView | undefined {
  const coding = view?.snapshot?.coding
  const hostInstanceId = view?.hostInstanceId
  if (view?.connection !== 'connected' || coding === undefined || hostInstanceId === undefined) return undefined
  return { view, coding, context: { hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId },
    sessionId: dshSessionId(coding.workspaceId, coding.sessionId) }
}
