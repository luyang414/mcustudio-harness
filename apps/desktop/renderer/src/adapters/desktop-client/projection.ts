import { ATTACHMENT_LIMITS, projectJournalMessages, type CodingJournalRecord, type CodingMessageView, type CodingQuestionView, type CodingView } from '@mcustudio/desktop-protocol'
import { permissionOptions } from './permissions.js'

type Event = { readonly seq: number; readonly type: string; readonly time: number; readonly data: Record<string, unknown>; readonly surfaceOp?: 'append' }
type RecordFrame = { readonly type: 'event'; readonly event: Event }
type Chunk = { readonly type: string; readonly index: number; readonly [key: string]: unknown }
type TimedChunk = { readonly type: 'chunk'; readonly time: number; readonly chunk: Chunk }
type Live = { readonly message: CodingMessageView; readonly turn: number; readonly step: number }
type AssistantFrame = { readonly type: 'assistant-stream'; readonly frame: Record<string, unknown> }
type SnapshotFrame = {
  readonly type: 'snapshot'
  readonly header: { readonly id: string; readonly version: 3; readonly createdAt: number; readonly cwd: string; readonly isSeeded: false }
  readonly cursor: number
  readonly records: readonly RecordFrame[]
  readonly hasMore: boolean
  readonly projections: ReturnType<typeof sessionProjection>
  readonly assistantStream: Record<string, unknown>
}
export type JournalFrame = RecordFrame | AssistantFrame | SnapshotFrame

function tokenUsage(coding: CodingView) {
  if (coding.journal?.usage !== undefined) return coding.journal.usage
  const totals = { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  let measured = false
  for (const message of coding.messages) {
    const usage = message.role === 'assistant' ? message.usage : undefined
    if (usage === undefined) continue
    const next = {
      uncachedInputTokens: totals.uncachedInputTokens + usage.inputTokens,
      outputTokens: totals.outputTokens + usage.outputTokens,
      cacheReadTokens: totals.cacheReadTokens + usage.cacheReadTokens,
      cacheWriteTokens: totals.cacheWriteTokens + usage.cacheWriteTokens,
    }
    if (Object.values(next).some(value => !Number.isSafeInteger(value))) return undefined
    Object.assign(totals, next)
    measured ||= usage.totalTokens > 0
  }
  return measured ? totals : undefined
}

export function dshQuestionItems(row: CodingQuestionView) {
  return row.questions.map(question => ({ id: question.id, question: question.text,
    ...(question.options === undefined ? {} : { options: question.options.map(({ label }) => ({ label })) }),
    ...(question.multiple === undefined ? {} : { multiSelect: question.multiple }) }))
}

export function sessionProjection(coding: CodingView, asOfSeq = -1, queueRpcIds: ReadonlyMap<string, string> = new Map(), continuedQuestionCalls: ReadonlySet<string> = new Set()) {
  const model = coding.model?.configured === true ? { provider: coding.model.providerId, model: coding.model.modelId,
    ...(coding.model.reasoningEffort === undefined ? {} : { reasoningEffort: coding.model.reasoningEffort }) } : null
  const usage = tokenUsage(coding)
  // DSH only steers next-turn rows. Keep accepted steering in next-step so its submission echo can settle.
  const turnRows = []
  const stepRows = []
  for (const item of coding.queue?.items ?? []) {
    const rpcId = item.requestId ?? queueRpcIds.get(item.text)
    const row = { id: item.id, source: { kind: 'user', ...(rpcId === undefined ? {} : { rpcId }) }, content: [{ type: 'text', text: item.text }] }
    if (item.lane === 'steer') stepRows.push(row)
    else turnRows.push(row)
  }
  const userQuestions = {
    active: (coding.questions ?? []).filter(row => row.status === 'waiting').map(row => ({ callId: row.callId,
      questions: dshQuestionItems(row),
      state: continuedQuestionCalls.has(row.callId) ? 'continued' as const : 'open' as const })),
    settled: (coding.questions ?? []).filter(row => row.status !== 'waiting').map(row => ({ callId: row.callId,
      questions: dshQuestionItems(row),
      answers: (row.answers ?? []).map(answer => ({ id: answer.id,
        selected: answer.selected.map(id => row.questions.find(question => question.id === answer.id)?.options?.find(option => option.id === id)?.label ?? id),
        ...(answer.custom === undefined ? {} : { custom: answer.custom }) })),
    })),
  }
  return { asOfSeq, values: {
    title: coding.sessions?.find((row) => row.id === coding.sessionId)?.name ?? '当前会话',
    agentPreset: coding.agentPreset ?? 'mcu',
    ...(coding.agentPresets === undefined ? {} : { agentPresets: coding.agentPresets }),
    ...(coding.agentPresetLocked === undefined ? {} : { agentPresetLocked: coding.agentPresetLocked }),
    imageLimits: {
      mediaTypes: ATTACHMENT_LIMITS.mediaTypes,
      maxImageBytes: ATTACHMENT_LIMITS.maxImageBytes,
      maxMessageImageBytes: ATTACHMENT_LIMITS.maxMessageImageBytes,
      maxImageDimension: ATTACHMENT_LIMITS.maxImageDimension,
      maxImagePixels: ATTACHMENT_LIMITS.maxImagePixels,
      maxImagesPerMessage: ATTACHMENT_LIMITS.maxImagesPerMessage,
    },
    modelSelection: { next: model, lastUsed: null },
    permissions: { options: permissionOptions(coding), currentValue: coding.permissionMode },
    goal: coding.goal == null ? null : { goal: { id: coding.goal.id, revision: coding.goal.revision, objective: coding.goal.objective,
      phase: coding.goal.phase, maxGoalRounds: coding.goal.maxGoalRounds,
      ...(coding.goal.blockedReason === undefined ? {} : { blockedReason: coding.goal.blockedReason }) },
      roundsStarted: coding.goal.roundsStarted, createdAt: coding.goal.createdAt, updatedAt: coding.goal.updatedAt },
    plan: { active: coding.planMode === true, pending: false },
    todos: coding.todos ?? [],
    userQuestions,
    ...(usage === undefined ? {} : { tokenUsage: usage }),
    inbox: { 'next-turn': turnRows, 'next-step': stepRows, ...(coding.queue?.recovery === undefined ? {} : { localQueueRecovery: coding.queue.recovery }) },
  } }
}

function project(coding: CodingView, requestIds: ReadonlyMap<string, string>) {
  const records = projectJournalMessages(coding.messages, requestIds, {
    ...(coding.activeTurnId === undefined ? {} : { activeTurnId: coding.activeTurnId }),
    ...(coding.activeMessageTurnId === undefined ? {} : { activeMessageTurnId: coding.activeMessageTurnId }),
  })
  let turn = -1
  let step = 0
  let turnId: string | undefined
  let live: Live | undefined
  for (const message of coding.messages) {
    if (message.turnId !== turnId) {
      turnId = message.turnId
      turn++
      step = 0
    }
    if (message.role === 'assistant') {
      if (message.state === 'streaming') live = { message, turn, step }
      step++
    }
  }
  return { records, live }
}

function chunks(previous: Live | undefined, next: Live): readonly TimedChunk[] {
  return next.message.blocks.flatMap<TimedChunk>((block, index) => {
    if (block.type !== 'text' && block.type !== 'thinking') return []
    const old = previous?.message.blocks[index]
    const prefix = old?.type === block.type ? old.text : ''
    if (!block.text.startsWith(prefix)) throw new Error('Assistant prefix changed before settlement')
    const type = block.type === 'text' ? 'text' : 'reasoning'
    const suffix = block.text.slice(prefix.length)
    const time = next.message.timestamp
    return [
      ...(old === undefined ? [{ type: 'chunk' as const, time, chunk: { type: 'block-start', index, blockType: type } }] : []),
      ...(suffix === '' ? [] : [{ type: 'chunk' as const, time, chunk: { type: `${type}-delta`, index, text: suffix } }]),
    ]
  })
}

/** DSH forks only at a published completed-turn boundary; translate it back to Pi's durable entry. */
export function forkSourceAt(coding: CodingView, atSeq?: number): string | undefined {
  // Host seq values are global. A reprojected messages tail starts at zero and can
  // match the requested seq while naming an entirely different turn.
  const records = coding.journal?.records ?? project(coding, new Map()).records
  const ends = records.filter(row => row.event.type === 'turn/end')
  const end = atSeq === undefined ? ends.at(-1) : ends.find(row => row.event.seq === atSeq)
  const source = end?.event.data['localSourceId']
  return typeof source === 'string' ? source : undefined
}

/** Page the projected journal, never Pi message indexes. Appends retain the fixed upper bound. */
export function historyPage(coding: CodingView, input: { beforeSeq?: number; throughSeq?: number; limit?: number } = {}, requestIds: ReadonlyMap<string, string> = new Map()) {
  const records = project(coding, requestIds).records
  const latest = records.length - 1
  const limit = input.limit ?? 100
  const through = input.throughSeq ?? latest
  const before = input.beforeSeq ?? through + 1
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200 || !Number.isSafeInteger(through) || through < -1
    || through > latest || !Number.isSafeInteger(before) || before < 0) throw new Error('历史游标无效，请重新载入会话。')
  const eligible = records.filter(row => row.event.seq <= through && row.event.seq < before)
  const prefix = JSON.stringify(records.filter(row => row.event.seq <= through).map(row => row.event))
  let a = 0x811c9dc5, b = 0x9e3779b9
  for (let index = 0; index < prefix.length; index++) {
    const code = prefix.charCodeAt(index)
    a = Math.imul(a ^ code, 0x01000193)
    b = Math.imul(b ^ code, 0x85ebca6b)
  }
  const generation = `h-${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`
  return { cursor: through, generation, records: eligible.slice(-limit), hasMore: eligible.length > limit }
}

export function retainedToolResult(coding: CodingView, seq: number) {
  const event = coding.journal === undefined ? project(coding, new Map()).records[seq]?.event
    : coding.journal.records.find(row => row.event.seq === seq)?.event
  return journalToolResult(event)
}

export function journalToolResult(event: Event | undefined) {
  if (event?.type !== 'tool/result') return undefined
  const message = event.data['message'] as Record<string, unknown>
  return { content: message['content'], isError: message['isError'], meta: event.data['meta'] }
}

export function journalRequestId(row: CodingJournalRecord, requestIds: ReadonlyMap<string, string>): CodingJournalRecord {
  const id = row.event.data['id']
  const rpcId = row.event.type === 'user/message' && typeof id === 'string' ? requestIds.get(id) : undefined
  if (rpcId === undefined) return row
  return { ...row, event: { ...row.event, data: { ...row.event.data, source: { ...row.event.data['source'] as object, rpcId } } } }
}

export class SessionJournal {
  private cursor: number | undefined
  private revision = 0
  private live: Live | undefined
  private chunkIndex = 0

  private snapshot(coding: CodingView, records: readonly CodingJournalRecord[], cursor: number, sessionId: string,
    projectionRevision: number | undefined, queueRpcIds: ReadonlyMap<string, string>, continuedQuestionCalls: ReadonlySet<string>,
    live: Live | undefined): SnapshotFrame {
    const stream = live === undefined ? [] : chunks(undefined, live)
    this.chunkIndex = stream.length
    return { type: 'snapshot', header: { id: sessionId, version: 3, createdAt: coding.journal?.createdAt ?? coding.messages[0]?.timestamp ?? 0, cwd: coding.workspaceRoot, isSeeded: false },
      cursor, records: coding.journal === undefined ? records.slice(-100) : records, hasMore: coding.journal?.hasMore ?? records.length > 100, projections: sessionProjection(coding, projectionRevision ?? cursor, queueRpcIds, continuedQuestionCalls), assistantStream: {
        revision: this.revision, ...(live === undefined ? {} : { activeAttempt: {
          attemptId: live.message.id, turn: live.turn, step: live.step, startedAfterSeq: cursor, nextIndex: this.chunkIndex, stream,
        } }),
      },
    }
  }

  update(coding: CodingView, requestIds: ReadonlyMap<string, string> = new Map(), sessionId = coding.sessionId, projectionRevision?: number, queueRpcIds: ReadonlyMap<string, string> = new Map(), continuedQuestionCalls: ReadonlySet<string> = new Set()): readonly JournalFrame[] {
    const projected = project(coding, requestIds)
    const records = coding.journal === undefined ? projected.records : coding.journal.records.map(row => journalRequestId(row, requestIds))
    const cursor = coding.journal?.cursor ?? records.at(-1)?.event.seq ?? -1
    const live = projected.live
  if (live !== undefined && coding.journal !== undefined) {
    const step = [...coding.journal.records].reverse().find(row => row.event.type === 'step/start')
    if (step !== undefined) Object.assign(live, {
      turn: step.event.data['turn'] as number,
      step: step.event.data['step'] as number,
    })
  }
    if (this.cursor === undefined) {
      this.cursor = cursor
      this.live = live
      return [this.snapshot(coding, records, cursor, sessionId, projectionRevision, queueRpcIds, continuedQuestionCalls, live)]
    }
    if (cursor < this.cursor) throw new Error('Session history changed while following it')
    const frames: JournalFrame[] = []
    const emit = (frame: Record<string, unknown>) => frames.push({ type: 'assistant-stream', frame: { ...frame, revision: ++this.revision } })
    const previous = this.live
    const settling = previous !== undefined && previous.message.id !== live?.message.id
    const added = records.filter(({ event }) => event.seq > this.cursor!)
    if (added.length > 0 && added[0]!.event.seq !== this.cursor + 1) throw new Error('Session history page required before following newer records')
    const commit = settling ? added.find(({ event }) => event.type === 'assistant/message'
      && (event.data['message'] as { id: string }).id === previous.message.id) : undefined
    const end = (outcome: object) => emit({ type: 'end', attemptId: previous?.message.id, index: this.chunkIndex, outcome })
    if (settling && commit === undefined) end({ kind: 'abandoned' })
    for (const frame of added) {
      frames.push(frame)
      if (frame === commit) end({ kind: 'committed', eventType: 'assistant/message', seq: frame.event.seq })
    }
    this.cursor = cursor
    if (live !== undefined) {
      const same = previous?.message.id === live.message.id
      if (!same) {
        this.chunkIndex = 0
        emit({ type: 'start', attemptId: live.message.id, startedAfterSeq: cursor, turn: live.turn, step: live.step })
      }
      for (const { time, chunk } of chunks(same ? previous : undefined, live)) {
        emit({ type: 'chunk', attemptId: live.message.id, index: this.chunkIndex++, time, chunk })
      }
    }
    this.live = live
    return frames
  }
}
