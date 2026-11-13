import { useSyncExternalStore } from 'react'
import type { DesktopView } from '@agent-desktop/desktop-protocol'
import { dshSessionId } from './session-id'

interface ContextPressure {
  readonly projectedTokens: number
  readonly contextWindow: number
  readonly breakdown?: { readonly systemTokens: number; readonly toolsTokens: number; readonly messageTokens: number }
}

/** Pi context is a current reading, independent of the immutable conversation event cursor. */
export function createLiveContextPressure() {
  const listeners = new Set<() => void>()
  let sessionId: string | undefined
  let scope: string | undefined
  let pressure: ContextPressure | undefined
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    getSnapshot(id: string | undefined) { return id === sessionId ? pressure : undefined },
    accept(view: DesktopView) {
      const coding = view.connection === 'connected' && view.snapshot?.session.status === 'ready' ? view.snapshot.coding : undefined
      const usage = coding?.contextUsage
      const nextScope = coding === undefined ? undefined : JSON.stringify([view.hostInstanceId, coding.workspaceId, coding.sessionId])
      const next = coding?.messages.length === 0 || usage === undefined || usage.tokens === null ? undefined
        : { projectedTokens: usage.tokens, contextWindow: usage.contextWindow, ...(usage.breakdown === undefined ? {} : { breakdown: usage.breakdown }) }
      if (nextScope === scope && pressure?.projectedTokens === next?.projectedTokens && pressure?.contextWindow === next?.contextWindow
        && pressure?.breakdown?.systemTokens === next?.breakdown?.systemTokens && pressure?.breakdown?.toolsTokens === next?.breakdown?.toolsTokens
        && pressure?.breakdown?.messageTokens === next?.breakdown?.messageTokens) return
      scope = nextScope
      sessionId = coding === undefined ? undefined : dshSessionId(coding.workspaceId, coding.sessionId)
      pressure = next
      for (const listener of listeners) listener()
    },
  }
}

export type LiveContextPressure = ReturnType<typeof createLiveContextPressure>
const emptySubscribe = () => () => {}
const emptySnapshot = () => undefined

/** Called by the original context meter; the upstream preview still uses its own projection. */
export function useLiveContextPressure<T>(sessionId: string | undefined, upstream: T) {
  const source = (globalThis as { __DSH_CONTEXT_PRESSURE__?: LiveContextPressure }).__DSH_CONTEXT_PRESSURE__
  const pressure = useSyncExternalStore(source?.subscribe ?? emptySubscribe, () => source?.getSnapshot(sessionId), emptySnapshot)
  return source === undefined ? upstream : pressure
}

export function useLiveContextBreakdown<T>(sessionId: string | undefined, upstream: T) {
  const source = (globalThis as { __DSH_CONTEXT_PRESSURE__?: LiveContextPressure }).__DSH_CONTEXT_PRESSURE__
  const pressure = useSyncExternalStore(source?.subscribe ?? emptySubscribe, () => source?.getSnapshot(sessionId), emptySnapshot)
  return source === undefined ? upstream : pressure?.breakdown
}
