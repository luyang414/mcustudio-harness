import type { SemanticEvent } from './types.js'
import type { SemanticEventStore } from './store.js'

/** 与 packages/verifier 的 RunState 结构兼容，但不引入其依赖。 */
export interface RunStateChange {
  runId: string
  from: string
  to: string
  reason?: string
}

export function recordRunState(
  store: SemanticEventStore,
  sessionId: string,
  change: RunStateChange,
  options: { ts?: string } = {},
): SemanticEvent<RunStateChange> {
  for (const field of ['runId', 'from', 'to'] as const) {
    if (!change[field].trim()) throw new Error(`run.state_changed: ${field} must not be empty`)
  }
  return store.append(sessionId, 'run.state_changed', change, options)
}
