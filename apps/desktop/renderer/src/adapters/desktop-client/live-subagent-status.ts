import type { CodingSubagentStatus, DesktopView } from '@agent-desktop/desktop-protocol'
import { dshSessionId } from './session-id'

export interface LiveSubagentStatusSource {
  subscribe(listener: () => void): () => void
  getSnapshot(sessionId: string, callId: string): CodingSubagentStatus | undefined
}

/** Card-only state. Journal events are appended when a result is available. */
export function createLiveSubagentStatusSource() {
  const listeners = new Set<() => void>()
  let hostInstanceId: string | undefined
  let sessionId: string | undefined
  let entries = new Map<string, CodingSubagentStatus>()
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    getSnapshot(session: string, callId: string) { return session === sessionId ? entries.get(callId) : undefined },
    accept(view: DesktopView) {
      const coding = view.connection === 'connected' && view.hostInstanceId !== undefined && view.snapshot?.session.status === 'ready'
        ? view.snapshot.coding : undefined
      const nextSession = coding === undefined ? undefined : dshSessionId(coding.workspaceId, coding.sessionId)
      const nextHost = coding === undefined ? undefined : view.hostInstanceId
      const next = new Map<string, CodingSubagentStatus>()
      if (coding?.activeTurnId !== undefined && coding.activeMessageTurnId !== undefined) for (const message of coding.messages) {
        if (message.turnId !== coding.activeMessageTurnId) continue
        for (const block of message.blocks) {
          if (block.type !== 'tool-call' || block.name !== 'Agent') continue
          next.set(block.id, block.subagent?.status ?? (block.status === 'failed' ? 'error' : block.status === 'cancelled' ? 'aborted' : block.status))
        }
      }
      const changed = nextSession !== sessionId || nextHost !== hostInstanceId
        || next.size !== entries.size || [...next].some(([id, status]) => entries.get(id) !== status)
      entries = next
      sessionId = nextSession
      hostInstanceId = nextHost
      if (changed) for (const listener of listeners) listener()
    },
  }
}

export function recordedSubagentStatus(meta: unknown): CodingSubagentStatus | undefined {
  if (typeof meta !== 'object' || meta === null || !('localSubagentStatus' in meta)) return undefined
  const status = meta.localSubagentStatus
  return status === 'completed' || status === 'error' || status === 'aborted' ? status : undefined
}
