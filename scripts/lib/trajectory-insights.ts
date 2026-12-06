type EventRow = Record<string, unknown>
type Outcome = 'completed' | 'failed' | 'cancelled' | 'unknown'

interface EventLocation {
  seq?: number
}

interface Activity {
  startSeq?: number
  endSeq?: number
  status: Outcome
  durationMs?: number
}

interface RequestEvidence {
  version: 1 | 2
  historyLeaf?: string
  compactionEntry?: string
}

export interface TrajectoryUsage {
  uncachedInputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  totalTokens: number
}

interface Attempt extends Activity {
  attemptId: string
  logicalStepId?: string
  request?: RequestEvidence
  responseMs?: number
  ttftMs?: number
  usage?: TrajectoryUsage
}

interface ToolCall extends Activity {
  toolCallId: string
  attemptId?: string
  toolName?: string
  exitCode?: number
}

interface Retry extends EventLocation {
  scheduledDelayMs?: number
}

interface Compaction extends EventLocation {
  runId?: string
  trigger: 'manual' | 'threshold' | 'overflow' | 'unknown'
  status: Outcome
  beforeTokens?: number
  estimatedAfterTokens?: number
}

interface Turn {
  hostSessionId: string
  runId: string
  turnId: string
  startSeq?: number
  endSeq?: number
  status: Outcome
  attempts: Attempt[]
  tools: ToolCall[]
  retries: Retry[]
  compactions: Compaction[]
}

export interface TrajectoryInsights {
  source: 'pi-semantic-events' | 'unavailable'
  unscopedEvents: number
  unscopedCompactions: Compaction[]
  turns: Turn[]
}

interface TurnState {
  turn: Turn
  attempts: Map<string, Attempt>
  tools: Map<string, ToolCall>
  closed: boolean
}

function record(value: unknown): EventRow {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as EventRow : {}
}

function identifier(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-z\d_.:-]{1,192}$/iu.test(value) ? value : undefined
}

function nonnegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function sequence(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

export function readTrajectoryUsage(value: unknown): TrajectoryUsage | undefined {
  const usage = record(value)
  const input = nonnegative(usage['inputTokens'] ?? usage['input'])
  const output = nonnegative(usage['outputTokens'] ?? usage['output'])
  const total = nonnegative(usage['totalTokens'])
  if (input === undefined || output === undefined) return undefined
  const rawRead = usage['cacheReadTokens'] ?? usage['cacheRead']
  const rawWrite = usage['cacheWriteTokens'] ?? usage['cacheWrite']
  const read = nonnegative(rawRead)
  const write = nonnegative(rawWrite)
  // DSH may omit zero buckets. Recover only when the reported total accounts for all tokens.
  const hasCompleteTotal = total === input + output + (read ?? 0) + (write ?? 0)
  const cacheRead = read ?? (rawRead === undefined && hasCompleteTotal ? 0 : undefined)
  const cacheWrite = write ?? (rawWrite === undefined && hasCompleteTotal ? 0 : undefined)
  if (cacheRead === undefined || cacheWrite === undefined) return undefined
  const sum = input + output + cacheRead + cacheWrite
  if (sum === 0 || (total !== undefined && total !== sum)) return undefined
  return { uncachedInputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, totalTokens: total ?? sum }
}

function outcome(value: unknown): Outcome {
  return value === 'completed' || value === 'failed' || value === 'cancelled' ? value : 'unknown'
}

function compactionTrigger(value: unknown): Compaction['trigger'] {
  return value === 'manual' || value === 'threshold' || value === 'overflow' ? value : 'unknown'
}

function compactionRecord(type: string, body: EventRow, seq: number | undefined, runId: string | undefined): Compaction {
  const beforeTokens = nonnegative(body['beforeTokens'])
  const estimatedAfterTokens = nonnegative(body['estimatedAfterTokens'])
  const status: Outcome = type === 'context.compacted' ? 'completed' : body['code'] === 'compaction-failed' ? 'failed' : 'cancelled'
  return {
    ...(seq === undefined ? {} : { seq }),
    ...(runId === undefined ? {} : { runId }),
    trigger: compactionTrigger(body['trigger'] ?? body['reason']),
    status,
    ...(beforeTokens === undefined ? {} : { beforeTokens }),
    ...(estimatedAfterTokens === undefined ? {} : { estimatedAfterTokens }),
  }
}

function requestEvidence(value: unknown): RequestEvidence | undefined {
  const body = record(value)
  const version = body['version']
  if (version !== 1 && version !== 2) return undefined
  const historyLeaf = identifier(body['historyLeaf'])
  const compactionEntry = identifier(body['compactionEntry'])
  return { version, ...(historyLeaf === undefined ? {} : { historyLeaf }), ...(compactionEntry === undefined ? {} : { compactionEntry }) }
}

function finishActivity(item: Activity, body: EventRow, seq: number | undefined): void {
  const durationMs = nonnegative(body['durationMs'])
  item.status = outcome(body['status'])
  if (durationMs !== undefined) item.durationMs = durationMs
  if (seq !== undefined) item.endSeq = seq
}

function applyAttempt(state: TurnState, type: 'model.attempt.started' | 'model.attempt.ended', body: EventRow, seq: number | undefined): boolean {
  const attemptId = identifier(body['attemptId'])
  if (attemptId === undefined) return false
  const step = identifier(body['logicalStepId'])
  let attempt = state.attempts.get(attemptId)
  if (attempt === undefined) {
    attempt = { attemptId, status: 'unknown' }
    state.attempts.set(attemptId, attempt)
    state.turn.attempts.push(attempt)
  }
  if (step !== undefined) attempt.logicalStepId = step
  if (type === 'model.attempt.started') {
    const request = requestEvidence(body['request'])
    if (seq !== undefined) attempt.startSeq ??= seq
    if (request !== undefined) attempt.request ??= request
  } else {
    finishActivity(attempt, body, seq)
    const responseMs = nonnegative(body['responseMs'])
    const ttftMs = nonnegative(body['ttftMs'])
    const usage = readTrajectoryUsage(body['usage'])
    if (responseMs !== undefined) attempt.responseMs = responseMs
    if (ttftMs !== undefined) attempt.ttftMs = ttftMs
    if (usage !== undefined) attempt.usage = usage
  }
  return true
}

function applyTool(state: TurnState, type: 'tool.call' | 'tool.result', body: EventRow, seq: number | undefined): boolean {
  const toolCallId = identifier(body['toolCallId'])
  if (toolCallId === undefined) return false
  const attemptId = identifier(body['attemptId'])
  const key = JSON.stringify([attemptId, toolCallId])
  let tool = state.tools.get(key)
  if (tool === undefined) {
    tool = { toolCallId, ...(attemptId === undefined ? {} : { attemptId }), status: 'unknown' }
    state.tools.set(key, tool)
    state.turn.tools.push(tool)
  }
  const toolName = identifier(body['toolName'])
  if (toolName !== undefined) tool.toolName = toolName
  if (type === 'tool.call') {
    if (seq !== undefined) tool.startSeq ??= seq
  } else {
    finishActivity(tool, body, seq)
    const exitCode = body['exitCode']
    if (typeof exitCode === 'number' && Number.isSafeInteger(exitCode)) tool.exitCode = exitCode
    if (tool.status !== 'cancelled' && (body['isError'] === true || (tool.exitCode !== undefined && tool.exitCode !== 0))) tool.status = 'failed'
  }
  return true
}

/** Append order scopes legacy run-level events only when one started turn is still open. */
export function buildTrajectoryInsights(events: readonly EventRow[]): TrajectoryInsights {
  const report: TrajectoryInsights = { source: 'unavailable', unscopedEvents: 0, unscopedCompactions: [], turns: [] }
  const turns = new Map<string, TurnState>()
  const openTurns = new Map<string, Set<TurnState>>()
  for (const event of events) {
    const type = typeof event['type'] === 'string' ? event['type'] : ''
    const body = record(event['payload'])
    const code = body['code']
    const retry = type === 'error' && code === 'auto-retry-start'
    const compaction = type === 'context.compacted' || (type === 'error' && (code === 'compaction-failed' || code === 'compaction-aborted'))
    if (!(retry || compaction || type === 'turn.started' || type === 'turn.completed'
      || type === 'model.attempt.started' || type === 'model.attempt.ended' || type === 'tool.call' || type === 'tool.result')) continue
    const seq = sequence(event['seq'])
    const hostSessionId = identifier(event['sessionId'])
    const runId = identifier(body['runId'])
    const turnId = identifier(body['turnId'])
    if (hostSessionId === undefined || runId === undefined) {
      report.unscopedEvents++
      if (compaction) report.unscopedCompactions.push(compactionRecord(type, body, seq, runId))
      continue
    }
    const runKey = JSON.stringify([hostSessionId, runId])
    const open = openTurns.get(runKey) ?? new Set<TurnState>()
    let state: TurnState | undefined
    if (turnId !== undefined) {
      const key = JSON.stringify([hostSessionId, runId, turnId])
      state = turns.get(key)
      if (state === undefined) {
        const turn: Turn = { hostSessionId, runId, turnId, status: 'unknown', attempts: [], tools: [], retries: [], compactions: [] }
        state = { turn, attempts: new Map(), tools: new Map(), closed: false }
        turns.set(key, state)
        report.turns.push(turn)
      }
    } else if (body['turnId'] === undefined && (retry || compaction) && open.size === 1) state = open.values().next().value
    if (state === undefined) {
      report.unscopedEvents++
      if (compaction) report.unscopedCompactions.push(compactionRecord(type, body, seq, runId))
      continue
    }
    const { turn } = state
    const location = seq === undefined ? {} : { seq }
    switch (type) {
      case 'turn.started':
        if (!state.closed) {
          open.add(state)
          openTurns.set(runKey, open)
        }
        if (seq !== undefined) turn.startSeq ??= seq
        break
      case 'turn.completed':
        state.closed = true
        open.delete(state)
        if (open.size === 0) openTurns.delete(runKey)
        turn.status = outcome(body['status'])
        if (seq !== undefined) turn.endSeq = seq
        break
      case 'model.attempt.started': case 'model.attempt.ended':
        if (!applyAttempt(state, type, body, seq)) report.unscopedEvents++
        break
      case 'tool.call': case 'tool.result':
        if (!applyTool(state, type, body, seq)) report.unscopedEvents++
        break
      default:
        if (retry) {
          const scheduledDelayMs = nonnegative(body['delayMs'])
          turn.retries.push({ ...location, ...(scheduledDelayMs === undefined ? {} : { scheduledDelayMs }) })
        } else {
          turn.compactions.push(compactionRecord(type, body, seq, runId))
        }
    }
  }
  if (report.turns.length > 0) report.source = 'pi-semantic-events'
  return report
}
