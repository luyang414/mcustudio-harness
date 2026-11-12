import type { DesktopView } from '@agent-desktop/desktop-protocol'
import { dshSessionId } from './session-id'

export interface LiveCommandOutput {
  readonly output: string
  readonly cwd: string
}

export interface LiveCommandOutputSource {
  subscribe(listener: () => void): () => void
  getSnapshot(sessionId: string, callId: string): LiveCommandOutput | undefined
}

/** Transient presentation only: the journal keeps one final result per tool call. */
export function createLiveCommandOutputSource() {
  const listeners = new Set<() => void>()
  let entries = new Map<string, LiveCommandOutput>()
  let scope: string | undefined
  const key = (sessionId: string, callId: string) => JSON.stringify([sessionId, callId])
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    getSnapshot(sessionId: string, callId: string) { return entries.get(key(sessionId, callId)) },
    accept(view: DesktopView) {
      const coding = view.connection === 'connected' && view.snapshot?.session.status === 'ready' ? view.snapshot.coding : undefined
      const nextScope = coding === undefined ? undefined : JSON.stringify([view.hostInstanceId, coding.workspaceId, coding.sessionId, coding.activeTurnId])
      const next = new Map<string, LiveCommandOutput>()
      if (coding?.activeTurnId !== undefined) for (const message of coding.messages) for (const block of message.blocks) {
        if (block.type !== 'tool-call' || block.name !== 'exec_command' || block.status !== 'running' || block.commandOutput === undefined) continue
        const id = key(dshSessionId(coding.workspaceId, coding.sessionId), block.id)
        const { stdout, stderr, cwd, executionBoundary } = block.commandOutput
        const output = [stdout, stderr].filter(Boolean).join('\n')
          + (executionBoundary === undefined ? '' : `\n[${executionBoundary}]`)
          + (block.truncated ? '\n[输出已截断；超出执行器上限的部分无法恢复]' : '')
        const old = nextScope === scope ? entries.get(id) : undefined
        next.set(id, old?.output === output && old.cwd === cwd ? old : { output, cwd })
      }
      const changed = next.size !== entries.size || [...next].some(([id, output]) => entries.get(id) !== output)
      entries = next
      scope = nextScope
      if (changed) for (const listener of listeners) listener()
    },
  }
}
