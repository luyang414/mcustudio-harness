import type { VerificationResult } from './types.js'

export type RunState =
  | 'running'
  | 'awaiting_approval'
  | 'awaiting_verification'
  | 'awaiting_human_verification'
  | 'awaiting_user'
  | 'done'
  | 'partial'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export type RunEvent =
  | { type: 'completion_reported' }
  | { type: 'verification_completed'; result: VerificationResult; humanGate?: boolean }
  | { type: 'human_approved' }
  | { type: 'human_rejected'; reason?: string }
  | { type: 'approval_requested' }
  | { type: 'approval_decided'; approved: boolean }
  | { type: 'model_stopped' }
  | { type: 'resumed' }
  | { type: 'cancelled' }
  | { type: 'interrupted' }

export const TERMINAL_STATES: ReadonlySet<RunState> = new Set(['done', 'partial', 'failed', 'cancelled', 'interrupted'])

const ACTIVE_STATES: ReadonlySet<RunState> = new Set([
  'running',
  'awaiting_approval',
  'awaiting_verification',
  'awaiting_human_verification',
  'awaiting_user',
])

export class TransitionError extends Error {
  constructor(
    readonly from: RunState,
    readonly event: RunEvent,
  ) {
    super(`illegal transition: ${from} --${event.type}-->`)
    this.name = 'TransitionError'
  }
}

/**
 * 唯一的完成状态机。
 * 铁律：`done` 只能由“Verifier 通过（无人门禁）”或“人工确认 Verifier 已通过”产生；
 * `completion_reported` 永远只进入 awaiting_verification。
 */
export function transition(state: RunState, event: RunEvent): RunState {
  if (TERMINAL_STATES.has(state)) throw new TransitionError(state, event)

  if (event.type === 'cancelled' || event.type === 'interrupted') {
    if (!ACTIVE_STATES.has(state)) throw new TransitionError(state, event)
    return event.type === 'cancelled' ? 'cancelled' : 'interrupted'
  }

  switch (event.type) {
    case 'completion_reported':
      if (state !== 'running') throw new TransitionError(state, event)
      return 'awaiting_verification'

    // 基线 §4.10.5：running 中在 tool_call 挂起 → awaiting_approval；
    // 超时/拒绝 → cancelled/failed（保留现场，不回到 running 静默继续）。
    case 'approval_requested':
      if (state !== 'running') throw new TransitionError(state, event)
      return 'awaiting_approval'

    case 'approval_decided':
      if (state !== 'awaiting_approval') throw new TransitionError(state, event)
      return event.approved ? 'running' : 'cancelled'

    case 'verification_completed': {
      if (state !== 'awaiting_verification') throw new TransitionError(state, event)
      const { result } = event
      if (result.verdict === 'passed') return event.humanGate === true ? 'awaiting_human_verification' : 'done'
      // ADR-0002：partial 只有在不可重试时才是终态；retryable 时按 attempt 预算在同一 Run 内修复。
      if (result.verdict === 'partial') return result.retryable ? 'running' : 'partial'
      return result.retryable ? 'running' : 'failed'
    }

    case 'human_approved':
      if (state !== 'awaiting_human_verification') throw new TransitionError(state, event)
      return 'done'

    case 'human_rejected':
      if (state !== 'awaiting_human_verification') throw new TransitionError(state, event)
      return 'failed'

    case 'model_stopped':
      if (state !== 'running') throw new TransitionError(state, event)
      return 'awaiting_user'

    case 'resumed':
      if (state !== 'awaiting_user') throw new TransitionError(state, event)
      return 'running'
  }
}

export function isTerminal(state: RunState): boolean {
  return TERMINAL_STATES.has(state)
}
