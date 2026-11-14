/** 语义事件：对外审计与回放的唯一真源。 */
export const SEMANTIC_EVENT_TYPES = [
  'run.started',
  'turn.started',
  'turn.completed',
  'model.requested',
  'model.responded',
  'model.attempt.started',
  'model.attempt.response',
  'model.attempt.first-content',
  'model.attempt.ended',
  'tool.proposed',
  'approval.requested',
  'approval.decided',
  'tool.dispatched',
  'tool.completed',
  'tool.call',
  'tool.result',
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
  /** 单调整数；缺省视为 v1（历史日志）。 */
  schemaVersion: number
  type: SemanticEventType
  payload: T
  /** 允许旧读者忽略的扩展字段名；吸收新词汇但不吞掉未知事件类型。 */
  ignorable?: readonly string[]
  prevHash: string
  /** 覆盖写入时原始 body 的哈希；读取升级后的对象不能重算此值。 */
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
    readonly code:
      | 'invalid-session'
      | 'invalid-event'
      | 'not-json'
      | 'index-corrupt'
      | 'schema-invalid'
      | 'unsupported-version'
      | 'unknown-event-type'
      | 'missing-upgrader'
      | 'path-escape',
    message: string,
  ) {
    super(message)
    this.name = 'EventStoreError'
  }
}
