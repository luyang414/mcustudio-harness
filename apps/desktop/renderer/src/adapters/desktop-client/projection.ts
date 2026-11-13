import { ATTACHMENT_LIMITS, type CodingMessageBlock, type CodingMessageView, type CodingView } from '@agent-desktop/desktop-protocol'
import { toolPresentation, toolResultPresentation } from './tool-presentation.js'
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
  readonly hasMore: false
  readonly projections: ReturnType<typeof sessionProjection>
  readonly assistantStream: Record<string, unknown>
}
export type JournalFrame = RecordFrame | AssistantFrame | SnapshotFrame

const textBlock = (text: string) => ({ type: 'text', text })
const isTool = (block: CodingMessageBlock): block is Extract<CodingMessageBlock, { type: 'tool-call' }> => block.type === 'tool-call'
const completedTime = (message: CodingMessageView) => Math.max(message.timestamp, message.completedAt ?? message.timestamp,
  ...message.blocks.filter(isTool).map(block => block.completedAt ?? message.timestamp))

function contentBlock(block: CodingMessageBlock) {
  switch (block.type) {
    case 'text': return textBlock(block.text)
    case 'thinking': return { type: 'reasoning', text: block.text }
    case 'tool-call': return { type: 'tool-call', id: block.id, ...toolPresentation(block) }
    case 'attachment': return textBlock('[此附件暂不支持本地预览]')
    case 'file-attachment': return { type: 'file', attachment: block.attachment }
    case 'image-attachment': return { type: 'image', attachment: block.attachment }
  }
}

function tokenUsage(coding: CodingView) {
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

export function sessionProjection(coding: CodingView, asOfSeq = -1, queueRpcIds: ReadonlyMap<string, string> = new Map()) {
  const model = coding.model?.configured === true ? { provider: coding.model.providerId, model: coding.model.modelId,
    ...(coding.model.reasoningEffort === undefined ? {} : { reasoningEffort: coding.model.reasoningEffort }) } : null
  const usage = tokenUsage(coding)
  // DSH 队列条读取 inbox.next-turn；每行 source.rpcId 匹配对应提交的 requestId 才会让「发送中」回声退役。
  const turnRows = (coding.queue?.items ?? []).map(item => {
    const rpcId = queueRpcIds.get(item.text)
    return { id: item.id, source: { kind: 'user', ...(rpcId === undefined ? {} : { rpcId }) }, content: [{ type: 'text', text: item.text }] }
  })
  return { asOfSeq, values: {
    title: coding.sessions?.find((row) => row.id === coding.sessionId)?.name ?? '当前会话',
    agentPreset: 'local-coding',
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
    ...(usage === undefined ? {} : { tokenUsage: usage }),
    inbox: { 'next-turn': turnRows, 'next-step': [] },
  } }
}

function project(coding: CodingView, requestIds: ReadonlyMap<string, string>) {
  const records: RecordFrame[] = []
  const append = (type: string, time: number, data: Event['data'], surface = false) => {
    const seq = records.length
    records.push({ type: 'event', event: { type, seq, time, data, ...(surface ? { surfaceOp: 'append' } : {}) } })
  }
  let live: Live | undefined
  let turn = -1
  let step = 0
  let turnId: string | undefined
  let latest: CodingMessageView | undefined
  const closeTurn = () => {
    if (latest === undefined) return
    const reason = latest.state === 'interrupted' ? { kind: 'aborted', reason: { kind: 'legacy' } }
      : latest.state === 'error' ? { kind: 'error', error: { code: 'UNKNOWN', message: '本地模型未完成这次响应。' } }
        : latest.role === 'user' ? { kind: 'interrupted' } : { kind: 'completed' }
    append('turn/end', completedTime(latest), { turn, reason })
  }
  for (const [index, message] of coding.messages.entries()) {
    const time = message.timestamp
    if (message.turnId !== turnId) {
      closeTurn()
      turnId = message.turnId
      turn += 1
      step = 0
      append('turn/start', time, { turn })
    }
    latest = message
    if (message.role === 'user') {
      const rpcId = requestIds.get(message.id)
      append('user/message', time, { id: message.id, role: 'user', source: { kind: 'user', ...(rpcId === undefined ? {} : { rpcId }) }, content: message.blocks.map(contentBlock) }, true)
      continue
    }
    const position = { turn, step }
    append('step/start', time, { ...position, timingRecorded: message.state === 'streaming' || message.completedAt !== undefined })
    if (message.state === 'streaming') {
      live = { message, ...position }
      continue
    }
    const content = message.blocks.map(contentBlock)
    const stream = content.flatMap((block, index) => [
      { type: 'chunk', time, chunk: { type: 'block-start', index, blockType: block.type } },
      { type: 'chunk', time, chunk: { type: 'block-end', index, block } },
    ])
    const modelEnd = message.completedAt ?? time
    append('assistant/message', modelEnd, {
      ...position, message: { id: message.id, role: 'assistant', source: { kind: 'model', provider: message.provider ?? '', model: message.model ?? '' }, content }, stream,
      ...(message.usage === undefined ? {} : { usage: message.usage }),
      ...(message.state === 'interrupted' ? { interrupted: true } : {}),
    }, true)
    const tools = message.blocks.filter(isTool)
    for (const block of tools) {
      append('tool/call', modelEnd, { ...position, timingRecorded: message.completedAt !== undefined, callId: block.id, ...toolPresentation(block) })
    }
    // Append tool results in call order; later results cannot move an earlier published record.
    let pending = false
    for (const block of tools) {
      if (block.status === 'queued' || block.status === 'running') { pending = true; break }
      // Pi's execution-end notification precedes its durable tool-result entry.
      // Wait for that entry so the published span keeps the same time after reload.
      if (coding.activeTurnId !== undefined && message.completedAt !== undefined && block.completedAt === undefined) { pending = true; break }
      const { meta, ...result } = toolResultPresentation(block)
      append('tool/result', block.completedAt ?? modelEnd, { ...position, timingRecorded: block.completedAt !== undefined, meta, message: {
        id: `${block.id}:result`, role: 'tool', toolCallId: block.id, source: { kind: 'tool', callId: block.id },
        ...result,
      } }, true)
    }
    const next = coding.messages[index + 1]
    if (message.retry !== undefined) {
      const retry = message.retry
      const failure = message.blocks.filter(block => block.type === 'text').at(-1)?.text ?? '模型请求失败。'
      // Pi persists each failed response as its own step. Its retry card belongs
      // to that step even when the retry budget's attempt number is greater than one.
      const data = { ...position, retryId: `retry:${message.id}`, localIndependentRetry: true, provider: message.provider ?? '', model: message.model ?? '',
        retry: retry.attempt, maxRetries: retry.maxAttempts, mode: 'normal', delayMs: retry.delayMs ?? 0,
        ...(retry.delayMs === undefined ? { localDelayUnknown: true } : {}),
        failure: { code: 'UNKNOWN', message: failure + (retry.delayMs === undefined ? '历史记录未包含退避时长。' : '') } }
      append('llm/retry', retry.timestamp, data)
      if (next?.role === 'assistant' && next.turnId === message.turnId) append('llm/retry-started', next.timestamp, data)
    }
    // Retry evidence arrives after message_end. Keep the failed step open until
    // Pi schedules its retry or settles, so incremental records never move.
    const awaitingRetry = message.state === 'error' && next === undefined && coding.activeTurnId !== undefined
    if (!pending && !awaitingRetry) append('step/end', Math.max(completedTime(message), message.retry?.timestamp ?? 0), position)
    step += 1
  }
  if (turnId !== coding.activeMessageTurnId && live === undefined) closeTurn()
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
  const ends = project(coding, new Map()).records.filter(row => row.event.type === 'turn/end')
  const end = atSeq === undefined ? ends.at(-1) : ends.find(row => row.event.seq === atSeq)
  if (end === undefined) return undefined
  const turns = [...new Set(coding.messages.map(row => row.turnId))]
  const turnId = turns[end.event.data['turn'] as number]
  const message = coding.messages.filter(row => row.turnId === turnId).at(-1)
  return message?.role === 'assistant' && message.state === 'complete' ? message.sourceId : undefined
}

export class SessionJournal {
  private cursor: number | undefined
  private revision = 0
  private live: Live | undefined
  private chunkIndex = 0

  update(coding: CodingView, requestIds: ReadonlyMap<string, string> = new Map(), sessionId = coding.sessionId, projectionRevision?: number, queueRpcIds: ReadonlyMap<string, string> = new Map()): readonly JournalFrame[] {
    const { records, live } = project(coding, requestIds)
    const cursor = records.length - 1
    if (this.cursor === undefined) {
      this.cursor = cursor
      this.live = live
      const stream = live === undefined ? [] : chunks(undefined, live)
      this.chunkIndex = stream.length
      return [{ type: 'snapshot', header: { id: sessionId, version: 3, createdAt: coding.messages[0]?.timestamp ?? 0, cwd: coding.workspaceRoot, isSeeded: false },
        cursor, records, hasMore: false, projections: sessionProjection(coding, projectionRevision ?? cursor, queueRpcIds), assistantStream: {
          revision: this.revision, ...(live === undefined ? {} : { activeAttempt: {
            attemptId: live.message.id, turn: live.turn, step: live.step, startedAfterSeq: cursor, nextIndex: this.chunkIndex, stream,
          } }),
        },
      }]
    }
    if (cursor < this.cursor) throw new Error('Session history changed while following it')
    const frames: JournalFrame[] = []
    const emit = (frame: Record<string, unknown>) => frames.push({ type: 'assistant-stream', frame: { ...frame, revision: ++this.revision } })
    const previous = this.live
    const settling = previous !== undefined && previous.message.id !== live?.message.id
    const added = records.slice(this.cursor + 1)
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
