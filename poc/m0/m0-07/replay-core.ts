import { createHash } from 'node:crypto'
import type { RecordedEvent } from '../harness/recorder.ts'

export interface TimelineItem {
  seq: number
  kind: string
  detail: Record<string, unknown>
}

export interface ReplayResult {
  timeline: TimelineItem[]
  summary: Record<string, unknown>
}

/** 回放核心：纯函数，不读盘、不写盘、不起进程。 */
export function replay(events: RecordedEvent[]): ReplayResult {
  const timeline: TimelineItem[] = []
  let modelCalls = 0
  let toolCalls = 0
  let approvals = 0
  let verifierAttempts = 0
  let verifierPassed = false
  let settled: { aborted?: boolean } | undefined
  let compacted: { firstKeptEntryId?: string; summaryHash?: string } | undefined

  for (const event of events) {
    const payload = event.payload as Record<string, unknown>
    switch (event.type) {
      case 'agent_start':
        timeline.push({ seq: event.seq, kind: 'run.started', detail: {} })
        break
      case 'message_end': {
        const message = payload.message as { role?: string } | undefined
        if (message?.role === 'assistant') {
          modelCalls += 1
          timeline.push({ seq: event.seq, kind: 'model.responded', detail: { role: 'assistant' } })
        }
        break
      }
      case 'tool_execution_start':
        toolCalls += 1
        timeline.push({ seq: event.seq, kind: 'tool.dispatched', detail: { tool: payload.toolName ?? payload.name } })
        break
      case 'tool_execution_end':
        timeline.push({ seq: event.seq, kind: 'tool.completed', detail: { tool: payload.toolName ?? payload.name } })
        break
      case 'approval.requested':
        approvals += 1
        timeline.push({ seq: event.seq, kind: 'approval.requested', detail: { id: payload.id } })
        break
      case 'approval.decided':
        timeline.push({ seq: event.seq, kind: 'approval.decided', detail: { id: payload.id, decision: payload.decision } })
        break
      case 'verifier.completed':
        verifierAttempts += 1
        if (payload.passed === true) verifierPassed = true
        timeline.push({ seq: event.seq, kind: 'verifier.completed', detail: { attempt: payload.attempt, passed: payload.passed } })
        break
      case 'compaction_end': {
        const result = payload.result as { firstKeptEntryId?: string; summary?: string } | undefined
        if (result?.firstKeptEntryId) {
          compacted = { firstKeptEntryId: result.firstKeptEntryId, summaryHash: sha256(result.summary ?? '') }
          timeline.push({ seq: event.seq, kind: 'context.compacted', detail: { ...compacted } })
        }
        break
      }
      case 'agent_settled':
        settled = { aborted: payload.aborted === true }
        timeline.push({ seq: event.seq, kind: 'run.state_changed', detail: { settled: true, aborted: settled.aborted } })
        break
      default:
        break
    }
  }

  const status = settled?.aborted ? 'cancelled' : verifierPassed ? 'done' : 'awaiting_user'
  return {
    timeline,
    summary: { modelCalls, toolCalls, approvals, verifierAttempts, verifierPassed, status, compacted: compacted ?? null },
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function verifyChain(events: RecordedEvent[]): number {
  let prev = 'genesis'
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    const { hash, ...body } = event
    if (event.prevHash !== prev || sha256(JSON.stringify(body)) !== hash) return index
    prev = hash
  }
  return -1
}

export function checkSeq(events: RecordedEvent[]): number {
  for (let index = 1; index < events.length; index += 1) {
    if (events[index].seq !== events[index - 1].seq + 1) return index
  }
  return -1
}
