import type { SemanticEvent, SemanticEventType } from './types.js'
import type { SemanticEventStore } from './store.js'

export interface ReplayTimelineEntry {
  seq: number
  at: string
  type: SemanticEventType
  runId?: string
  summary: string
}

export interface ReplaySummary {
  sessionId: string
  count: number
  verdict?: string
  finalState?: string
  proposals: number
  approvals: { requested: number; approved: number; denied: number; timeout: number }
  tools: { dispatched: number; completed: number }
  turns: number
  modelAttempts: number
  toolCalls: { called: number; resulted: number }
  verifierRuns: number
  compacted: number
  errors: number
}

export interface ReplayResult {
  timeline: readonly ReplayTimelineEntry[]
  summary: ReplaySummary
}

function payloadOf(event: SemanticEvent): Record<string, unknown> {
  return (event.payload ?? {}) as Record<string, unknown>
}

function summarize(event: SemanticEvent): string {
  const payload = payloadOf(event)
  switch (event.type) {
    case 'tool.proposed':
      return `${String(payload.toolName ?? '?')} ${String(payload.proposalId ?? '').slice(0, 8)}`
    case 'approval.decided':
      return String(payload.decision ?? '?')
    case 'tool.completed':
      return String(payload.status ?? '?')
    case 'turn.started':
      return `turn ${String(payload.turnIndex ?? '?')}`
    case 'model.attempt.started':
      return `${String(payload.attemptId ?? '?')} step=${String(payload.stepIndex ?? '?')}`
    case 'model.attempt.ended':
      return String(payload.status ?? '?')
    case 'tool.call':
      return String(payload.toolName ?? '?')
    case 'tool.result':
      return String(payload.status ?? '?')
    case 'verifier.completed':
      return String(payload.verdict ?? '?')
    case 'run.state_changed':
      return `${String(payload.from ?? '?')} -> ${String(payload.to ?? '?')}`
    case 'error':
      return String(payload.code ?? payload.message ?? '?')
    case 'context.compacted':
      return String(payload.firstKeptEntryId ?? '?')
    default:
      return ''
  }
}

/** 纯回放：不执行工具、不写盘，只把事件流重建为时间线与 Run 结论。 */
export function replaySession(
  store: SemanticEventStore,
  sessionId: string,
  options: { fromSeq?: number } = {},
): ReplayResult {
  const events = store.read(sessionId, { sessionId, seq: options.fromSeq ?? 0 })
  const timeline: ReplayTimelineEntry[] = []
  const summary: ReplaySummary = {
    sessionId,
    count: events.length,
    proposals: 0,
    approvals: { requested: 0, approved: 0, denied: 0, timeout: 0 },
    tools: { dispatched: 0, completed: 0 },
    turns: 0,
    modelAttempts: 0,
    toolCalls: { called: 0, resulted: 0 },
    verifierRuns: 0,
    compacted: 0,
    errors: 0,
  }

  for (const event of events) {
    const payload = payloadOf(event)
    const entry: ReplayTimelineEntry = { seq: event.seq, at: event.ts, type: event.type, summary: summarize(event) }
    const runId = payload.runId
    if (typeof runId === 'string' && runId.length > 0) entry.runId = runId
    timeline.push(entry)

    switch (event.type) {
      case 'tool.proposed':
        summary.proposals += 1
        break
      case 'approval.requested':
        summary.approvals.requested += 1
        break
      case 'approval.decided': {
        const decision = String(payload.decision ?? '')
        if (decision === 'approved') summary.approvals.approved += 1
        else if (decision === 'timeout') summary.approvals.timeout += 1
        else summary.approvals.denied += 1
        break
      }
      case 'tool.dispatched':
        summary.tools.dispatched += 1
        break
      case 'tool.completed':
        summary.tools.completed += 1
        break
      case 'turn.started':
        summary.turns += 1
        break
      case 'model.attempt.started':
        summary.modelAttempts += 1
        break
      case 'tool.call':
        summary.toolCalls.called += 1
        break
      case 'tool.result':
        summary.toolCalls.resulted += 1
        break
      case 'verifier.completed':
        summary.verifierRuns += 1
        summary.verdict = String(payload.verdict ?? summary.verdict ?? '')
        break
      case 'run.state_changed':
        summary.finalState = String(payload.to ?? summary.finalState ?? '')
        break
      case 'context.compacted':
        summary.compacted += 1
        break
      case 'error':
        summary.errors += 1
        break
      default:
        break
    }
  }

  return { timeline, summary }
}
