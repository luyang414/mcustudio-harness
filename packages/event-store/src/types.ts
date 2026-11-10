/** 13 类语义事件：对外审计与回放的唯一真源。 */
export const SEMANTIC_EVENT_TYPES = [
  'run.started',
  'model.requested',
  'model.responded',
  'tool.proposed',
  'approval.requested',
  'approval.decided',
  'tool.dispatched',
  'tool.completed',
  'verifier.completed',
  'verifier.retried',
  'context.compacted',
  'run.state_changed',
  'error',
] as const

export type SemanticEventType = (typeof SEMANTIC_EVENT_TYPES)[number]

export interface SemanticEvent<T = unknown> {
  sessionId: string
  seq: number
  ts: string
  type: SemanticEventType
  payload: T
  prevHash: string
  hash: string
  /** 可选 HMAC-SHA256(hash)，仅在配置 signingKey 时写入。 */
  sig?: string
}

export interface EventCursor {
  sessionId: string
  /** 已消费到的 seq；下一次读取从 seq + 1 开始。 */
  seq: number
}

export interface VerifyReport {
  ok: boolean
  count: number
  brokenAt?: number
  reason?: string
  truncatedTail: boolean
}

export class EventStoreError extends Error {
  constructor(
    readonly code: 'invalid-session' | 'invalid-event' | 'not-json' | 'index-corrupt',
    message: string,
  ) {
    super(message)
    this.name = 'EventStoreError'
  }
}
