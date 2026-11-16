#!/usr/bin/env tsx
/**
 * 只读轨迹分析：消费 Pi 语义事件或 DSH 原始事件，输出计数、工具分布、读取窗口重复与有证据的延迟。
 * 不发起模型请求、不启动桌面、不执行历史工具；不输出问题正文、工具结果或绝对路径。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { summarizeDelegation } from './lib/subagent-evaluation.ts'

const MAX_INPUT_BYTES = 64 * 1024 * 1024

export interface LatencyStats {
  samples: number
  minMs: number
  medianMs: number
  maxMs: number
}

/** 固定条件清单：只允许标识与配置，不复制问题正文、工具结果、凭据或机器绝对路径。 */
export interface ComparisonConditions {
  project?: string
  question?: string
  provider?: string
  api?: string
  model?: string
  effort?: string
  maxTokens?: number
  permission?: string
  resources?: string
  initialSession?: string
  buildId?: string
  cache?: string
  runIndex?: number
}

const CONDITION_KEYS = ['project', 'question', 'provider', 'api', 'model', 'effort', 'maxTokens',
  'permission', 'resources', 'initialSession', 'buildId', 'cache', 'runIndex'] as const

export function conditionsFrom(value: unknown): ComparisonConditions | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const source = value as Record<string, unknown>
  const result: ComparisonConditions = {}
  for (const key of CONDITION_KEYS) {
    const entry = source[key]
    if (key === 'maxTokens' || key === 'runIndex') {
      if (typeof entry === 'number' && Number.isFinite(entry)) (result as Record<string, unknown>)[key] = entry
    } else if (key === 'question') {
      // 问题只接受标识符，避免把问题正文写进报告。
      if (typeof entry === 'string' && /^[A-Za-z0-9._:-]{1,80}$/u.test(entry)) result.question = entry
    } else if (typeof entry === 'string' && entry.length <= 160) {
      (result as Record<string, unknown>)[key] = entry
    }
  }
  // 只有 runIndex 等于没有固定条件；拒绝这种结果，避免无模型/问题/环境的样本被认作同条件。
  const fixedKeys = Object.keys(result).filter(key => key !== 'runIndex')
  return fixedKeys.length === 0 ? undefined : result
}

export interface TrajectorySummary {
  /** Separate from existing parent usage; missing child telemetry keeps combined totals unknown. */
  delegation?: ReturnType<typeof summarizeDelegation>
  format: 'pi' | 'dsh'
  sessionId?: string
  runId?: string
  /** 09′：操作者提供的固定条件；不同条件的结果不得混算。 */
  conditions?: ComparisonConditions
  counts: {
    turns: number
    cycles?: number
    modelAttempts: number
    steps: number
    toolCalls: number
    toolSteps?: number
    retries?: number
    errors?: number
    failedAttempts?: number
    unknownAttemptOutcomes?: number
    /** 02′：结果分类只在能按 attemptId 合并时给出；noAssistantMessage 与 status 分类重叠。 */
    cancelledAttempts?: number
    noAssistantMessageAttempts?: number
    missingEndAttempts?: number
    attemptEvidence?: 'event' | 'legacy'
  }
  stepEvidence?: 'cycle' | 'legacy'
  compaction?: {
    completed: number
    failed?: number
    cancelled?: number
    triggers?: Record<string, number>
  }
  toolDistribution: Record<string, number>
  toolBatchDensity?: number
  repeatedReadWindows: {
    total: number
    distinctPaths: number
    exactDuplicates: number
    overlappingWindows: number
  }
  latency: {
    totalWallMs?: number
    ttft?: LatencyStats
    response?: LatencyStats
    attempt?: LatencyStats
    tool?: LatencyStats
  }
  usage?: {
    uncachedInputTokens?: number
    outputTokens?: number
    cacheReadTokens?: number
    cacheWriteTokens?: number
    totalTokens?: number
    measured: boolean
  }
  endReason?: string
  incompleteTail: boolean
}

interface JsonLine {
  value: Record<string, unknown>
}

function readBounded(path: string): { text: string; incompleteTail: boolean } {
  const raw = readFileSync(path)
  if (raw.byteLength > MAX_INPUT_BYTES) throw new Error(`input exceeds ${MAX_INPUT_BYTES} bytes`)
  const isZstd = raw[0] === 0x28 && raw[1] === 0xb5 && raw[2] === 0x2f && raw[3] === 0xfd
  const bytes = isZstd ? zstdDecompressSync(raw) : raw
  if (bytes.byteLength > MAX_INPUT_BYTES) throw new Error(`decompressed input exceeds ${MAX_INPUT_BYTES} bytes`)
  const text = bytes.toString('utf8')
  return { text, incompleteTail: text.length > 0 && !text.endsWith('\n') }
}

function parseLines(text: string): JsonLine[] {
  const lines: JsonLine[] = []
  for (const line of text.split(/\r?\n/u)) {
    if (line.trim() === '') continue
    try {
      const value: unknown = JSON.parse(line)
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) lines.push({ value: value as Record<string, unknown> })
    } catch {
      // 不完整/损坏的尾行不参与统计，由 incompleteTail 标记。
    }
  }
  return lines
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function addUsage(target: NonNullable<TrajectorySummary['usage']>, usage: unknown): void {
  if (typeof usage !== 'object' || usage === null) return
  const record = usage as Record<string, unknown>
  const input = number(record['inputTokens'] ?? record['input'])
  const output = number(record['outputTokens'] ?? record['output'])
  const total = number(record['totalTokens'])
  if (input === undefined || output === undefined) return
  const rawCacheRead = record['cacheReadTokens'] ?? record['cacheRead']
  const rawCacheWrite = record['cacheWriteTokens'] ?? record['cacheWrite']
  const parsedRead = number(rawCacheRead)
  const parsedWrite = number(rawCacheWrite)
  // The DSH Pi adapter omits zero cache buckets. Fill an omitted bucket only
  // if the reported total accounts for all tokens without it.
  const hasCompleteTotal = total === input + output + (parsedRead ?? 0) + (parsedWrite ?? 0)
  const cacheRead = parsedRead ?? (rawCacheRead === undefined && hasCompleteTotal ? 0 : undefined)
  const cacheWrite = parsedWrite ?? (rawCacheWrite === undefined && hasCompleteTotal ? 0 : undefined)
  if (cacheRead === undefined || cacheWrite === undefined) return
  const sum = input + output + cacheRead + cacheWrite
  if (sum === 0 || (total !== undefined && total !== sum)) return
  target.uncachedInputTokens = (target.uncachedInputTokens ?? 0) + input
  target.outputTokens = (target.outputTokens ?? 0) + output
  target.cacheReadTokens = (target.cacheReadTokens ?? 0) + cacheRead
  target.cacheWriteTokens = (target.cacheWriteTokens ?? 0) + cacheWrite
  target.totalTokens = (target.totalTokens ?? 0) + (total ?? sum)
  target.measured = true
}

function medianOf(sorted: readonly number[]): number {
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!
}

function stats(values: readonly number[]): LatencyStats | undefined {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  return { samples: sorted.length, minMs: sorted[0]!, medianMs: Math.round(medianOf(sorted)), maxMs: sorted.at(-1)! }
}

interface ReadWindow { path: string; offset: number; limit: number }

function readWindows(messages: readonly Record<string, unknown>[]): ReadWindow[] {
  const windows: ReadWindow[] = []
  for (const record of messages) {
    const message = record['message']
    if (typeof message !== 'object' || message === null) continue
    const content = (message as Record<string, unknown>)['content']
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (typeof block !== 'object' || block === null) continue
      const item = block as Record<string, unknown>
      if (item['type'] !== 'toolCall' || (item['name'] !== 'read_file' && item['name'] !== 'read')) continue
      const args = item['arguments']
      if (typeof args !== 'object' || args === null) continue
      const raw = args as Record<string, unknown>
      const path = typeof raw['path'] === 'string' ? raw['path'] : typeof raw['file_path'] === 'string' ? raw['file_path'] : undefined
      if (path === undefined) continue
      windows.push({ path, offset: number(raw['offset']) ?? 1, limit: number(raw['limit']) ?? 2000 })
    }
  }
  return windows
}

function summarizeReadWindows(windows: readonly ReadWindow[]): TrajectorySummary['repeatedReadWindows'] {
  const byPath = new Map<string, ReadWindow[]>()
  const keys = new Map<string, number>()
  let exactDuplicates = 0
  for (const window of windows) {
    const key = `${window.path}\u0000${window.offset}\u0000${window.limit}`
    const count = keys.get(key) ?? 0
    if (count > 0) exactDuplicates += 1
    keys.set(key, count + 1)
    const list = byPath.get(window.path) ?? []
    list.push(window)
    byPath.set(window.path, list)
  }
  let overlappingWindows = 0
  for (const list of byPath.values()) {
    const sorted = [...list].sort((a, b) => a.offset - b.offset || a.limit - b.limit)
    for (let index = 1; index < sorted.length; index += 1) {
      const previous = sorted[index - 1]!
      const current = sorted[index]!
      if (current.offset < previous.offset + previous.limit) overlappingWindows += 1
    }
  }
  return { total: windows.length, distinctPaths: byPath.size, exactDuplicates, overlappingWindows }
}

function classifyPi(records: readonly JsonLine[], events: readonly JsonLine[]): TrajectorySummary {
  const session = records.find(record => record.value['type'] === 'session')?.value
  const messages = records.filter(record => record.value['type'] === 'message').map(record => record.value)
  const eventValues = events.map(record => record.value)
  const payload = (record: Record<string, unknown>): Record<string, unknown> =>
    typeof record['payload'] === 'object' && record['payload'] !== null ? record['payload'] as Record<string, unknown> : {}
  const typed = (type: string) => eventValues.filter(record => record['type'] === type)
  const modelStarts = typed('model.attempt.started')
  const modelEnds = typed('model.attempt.ended')
  const toolCalls = typed('tool.call')
  const toolResults = typed('tool.result')
  const turns = typed('turn.started')
  const userMessages = messages.filter(record => (record['message'] as { role?: unknown } | undefined)?.role === 'user')
  const assistantMessages = messages.filter(record => {
    const body = record['message']
    return typeof body === 'object' && body !== null && (body as Record<string, unknown>)['role'] === 'assistant'
  })
  const errors = eventValues.filter(record => record['type'] === 'error')
  const retries = errors.filter(record => payload(record)['code'] === 'auto-retry-start')
  const compactions = typed('context.compacted')
  const compactionTriggers: Record<string, number> = {}
  for (const entry of compactions) {
    const trigger = payload(entry)['trigger']
    const key = trigger === 'manual' || trigger === 'threshold' || trigger === 'overflow' ? trigger : 'unknown'
    compactionTriggers[key] = (compactionTriggers[key] ?? 0) + 1
  }
  const startAttemptIds = new Set<string>()
  for (const record of modelStarts) {
    const id = payload(record)['attemptId']
    if (typeof id === 'string') startAttemptIds.add(id)
  }
  const attemptEvidence: 'event' | 'legacy' = modelStarts.length > 0 && startAttemptIds.size === modelStarts.length ? 'event' : 'legacy'
  const endPayloadById = new Map<string, Record<string, unknown>>()
  for (const record of modelEnds) {
    const id = payload(record)['attemptId']
    if (typeof id === 'string') endPayloadById.set(id, payload(record))
  }
  let cancelledAttempts = 0
  let noAssistantMessageAttempts = 0
  let missingEndAttempts = 0
  if (attemptEvidence === 'event') {
    for (const id of startAttemptIds) {
      const body = endPayloadById.get(id)
      if (body === undefined) { missingEndAttempts += 1; continue }
      if (body['status'] === 'cancelled') cancelledAttempts += 1
      if (body['outcome'] === 'no-assistant-message') noAssistantMessageAttempts += 1
    }
  }
  const stepKey = (record: Record<string, unknown>): string | undefined => {
    const body = payload(record)
    if (typeof body['logicalStepId'] === 'string') return body['logicalStepId']
    if (typeof body['turnIndex'] !== 'number' || typeof body['stepIndex'] !== 'number') return undefined
    const cycle = body['cycleId'] ?? body['runId'] ?? ''
    return JSON.stringify([record['sessionId'], cycle, body['turnIndex'], body['stepIndex']])
  }
  const cycles = new Set([...turns, ...modelStarts].map(record => payload(record)['cycleId']).filter(id => typeof id === 'string'))
  const toolDistribution: Record<string, number> = {}
  for (const record of toolCalls) {
    const name = payload(record)['toolName']
    if (typeof name === 'string') toolDistribution[name] = (toolDistribution[name] ?? 0) + 1
  }
  if (toolCalls.length === 0) {
    for (const message of messages) {
      const body = message['message']
      if (typeof body !== 'object' || body === null) continue
      const content = (body as Record<string, unknown>)['content']
      if (!Array.isArray(content)) continue
      for (const block of content) {
        if (typeof block === 'object' && block !== null && (block as Record<string, unknown>)['type'] === 'toolCall') {
          const name = (block as Record<string, unknown>)['name']
          if (typeof name === 'string') toolDistribution[name] = (toolDistribution[name] ?? 0) + 1
        }
      }
    }
  }
  const toolSteps = new Set<string>()
  for (const record of toolCalls) {
    const key = stepKey(record)
    if (key !== undefined) toolSteps.add(key)
  }
  const ttft: number[] = []
  const response: number[] = []
  const attempt: number[] = []
  const tool: number[] = []
  const usage: NonNullable<TrajectorySummary['usage']> = { measured: false }
  for (const record of modelEnds) {
    const body = payload(record)
    for (const [value, target] of [[body['ttftMs'], ttft], [body['responseMs'], response], [body['durationMs'], attempt]] as const) {
      const parsed = number(value)
      if (parsed !== undefined) target.push(parsed)
    }
    addUsage(usage, body['usage'])
  }
  if (!usage.measured) {
    for (const message of messages) {
      const body = message['message']
      if (typeof body === 'object' && body !== null) addUsage(usage, (body as Record<string, unknown>)['usage'])
    }
  }
  for (const record of toolResults) {
    const value = number(payload(record)['durationMs'])
    if (value !== undefined) tool.push(value)
  }
  const startTimes = eventValues.map(record => Date.parse(String(record['ts'] ?? ''))).filter(value => Number.isFinite(value))
  const totalWallMs = startTimes.length >= 2 ? Math.max(...startTimes) - Math.min(...startTimes) : undefined
  const end = typed('turn.completed').at(-1)
  const start = turns.at(-1)
  const endReason = end === undefined ? undefined : String(payload(end)['status'] ?? '')
  return {
    format: 'pi',
    ...(typeof session?.['id'] === 'string' ? { sessionId: session['id'] } : {}),
    stepEvidence: modelStarts.length > 0 && modelStarts.every(record => typeof payload(record)['cycleId'] === 'string') ? 'cycle' : 'legacy',
    counts: {
      turns: userMessages.length || new Set(turns.map((record, index) => payload(record)['turnId'] ?? index)).size || typed('run.started').length,
      ...(cycles.size === 0 ? {} : { cycles: cycles.size }),
      modelAttempts: modelStarts.length || typed('model.requested').length || assistantMessages.length,
      steps: new Set(modelStarts.map(stepKey).filter(key => key !== undefined)).size || assistantMessages.length,
      toolCalls: toolCalls.length || Object.values(toolDistribution).reduce((sum, value) => sum + value, 0),
      ...(toolSteps.size === 0 ? {} : { toolSteps: toolSteps.size }),
      ...(modelStarts.length === 0 && retries.length === 0 ? {} : { retries: retries.length }),
      ...(events.length === 0 ? {} : { errors: errors.length }),
      ...(modelEnds.length === 0 ? {} : { failedAttempts: modelEnds.filter(record => payload(record)['status'] === 'failed').length }),
      // 02′：只补结果分类，modelAttempts 仍按开始事件计数；缺 attemptId 的旧记录保持未知。
      attemptEvidence,
      ...(attemptEvidence === 'event' ? {
        ...(cancelledAttempts > 0 ? { cancelledAttempts } : {}),
        ...(noAssistantMessageAttempts > 0 ? { noAssistantMessageAttempts } : {}),
        ...(missingEndAttempts > 0 ? { missingEndAttempts } : {}),
      } : {}),
    },
    toolDistribution,
    ...(compactions.length === 0 && !records.some(record => record.value['type'] === 'compaction') && !errors.some(record => ['compaction-failed', 'compaction-aborted'].includes(String(payload(record)['code']))) ? {} : {
      compaction: {
        completed: compactions.length || records.filter(record => record.value['type'] === 'compaction').length,
        ...(compactions.length === 0 ? {} : { triggers: compactionTriggers }),
        ...(events.length === 0 ? {} : {
          failed: errors.filter(record => payload(record)['code'] === 'compaction-failed').length,
          cancelled: errors.filter(record => payload(record)['code'] === 'compaction-aborted').length,
        }),
      },
    }),
    ...(toolSteps.size === 0 || toolCalls.length === 0 ? {} : { toolBatchDensity: Number((toolCalls.length / toolSteps.size).toFixed(2)) }),
    repeatedReadWindows: summarizeReadWindows(readWindows(messages)),
    latency: {
      ...(totalWallMs === undefined ? {} : { totalWallMs }),
      ...(stats(ttft) === undefined ? {} : { ttft: stats(ttft)! }),
      ...(stats(response) === undefined ? {} : { response: stats(response)! }),
      ...(stats(attempt) === undefined ? {} : { attempt: stats(attempt)! }),
      ...(stats(tool) === undefined ? {} : { tool: stats(tool)! }),
    },
    ...(usage.measured ? { usage } : {}),
    ...(endReason === undefined ? {} : { endReason }),
    incompleteTail: start !== undefined && (end === undefined || eventValues.indexOf(start) > eventValues.indexOf(end)),
  }
}

function classifyDsh(records: readonly JsonLine[]): TrajectorySummary {
  const values = records.map(record => record.value)
  const typed = (type: string) => values.filter(record => record['type'] === type)
  const data = (record: Record<string, unknown>): Record<string, unknown> =>
    typeof record['data'] === 'object' && record['data'] !== null ? record['data'] as Record<string, unknown> : {}
  const session = values.find(record => record['type'] === 'session')
  const steps = typed('step/start')
  const toolCalls = typed('tool/call')
  const assistant = typed('assistant/message')
  const attempts = typed('assistant/attempt')
  const settled = values.filter(record => record['type'] === 'assistant/attempt' || record['type'] === 'assistant/message')
  const pendingRetries = new Set<string>()
  let retries = 0
  let failedAttempts = 0
  let unknownAttemptOutcomes = 0
  for (const record of settled) {
    const body = data(record)
    const key = typeof body['turn'] === 'number' && typeof body['step'] === 'number'
      ? JSON.stringify([body['turn'], body['step']]) : undefined
    if (key !== undefined && pendingRetries.delete(key)) retries += 1
    if (record['type'] !== 'assistant/attempt') continue
    const stream = Array.isArray(body['stream']) ? body['stream'] as unknown[] : []
    const terminal = [...stream].reverse().find((member): member is { chunk: { type: 'finish'; reason?: { kind?: string } } } => {
      if (typeof member !== 'object' || member === null) return false
      const chunk = (member as { chunk?: unknown }).chunk
      return typeof chunk === 'object' && chunk !== null && (chunk as { type?: unknown }).type === 'finish'
    })
    const kind = terminal?.chunk.reason?.kind
    if (kind === 'error') failedAttempts += 1
    else if (kind !== 'aborted') unknownAttemptOutcomes += 1
    if (key !== undefined && kind === 'error') pendingRetries.add(key)
  }
  const toolDistribution: Record<string, number> = {}
  const toolSteps = new Set<string>()
  const toolStarts = new Map<string, number>()
  const toolKey = (body: Record<string, unknown>, callId: unknown): string | undefined =>
    typeof body['turn'] === 'number' && typeof body['step'] === 'number' && typeof callId === 'string'
      ? JSON.stringify([body['turn'], body['step'], callId]) : undefined
  for (const record of toolCalls) {
    const body = data(record)
    const name = body['name']
    if (typeof name === 'string') toolDistribution[name] = (toolDistribution[name] ?? 0) + 1
    if (typeof body['turn'] === 'number' && typeof body['step'] === 'number') toolSteps.add(JSON.stringify([body['turn'], body['step']]))
    const key = toolKey(body, body['callId'])
    const start = number(record['time'])
    if (key !== undefined && start !== undefined) toolStarts.set(key, start)
  }
  const toolTimes = typed('tool/result').flatMap(record => {
    const body = data(record)
    const key = toolKey(body, (body['message'] as { toolCallId?: unknown } | undefined)?.toolCallId)
    const start = key === undefined ? undefined : toolStarts.get(key)
    const end = number(record['time'])
    if (key !== undefined) toolStarts.delete(key)
    return start === undefined || end === undefined || end < start ? [] : [end - start]
  })
  const toolLatency = stats(toolTimes)
  const turnEnds = typed('turn/end')
  const endReason = (data(turnEnds.at(-1) ?? {})['reason'] as { kind?: unknown } | undefined)?.kind
  const times = [...typed('turn/start'), ...typed('turn/end')]
    .map(record => number(record['time']))
    .filter(value => value !== undefined)
  const totalWallMs = times.length >= 2 ? Math.max(...times) - Math.min(...times) : undefined
  const compactionEnds = typed('compaction/end')
  const compactionSummaries = new Set(typed('compaction/summary').map(row => data(row)['compactionId']).filter(id => typeof id === 'string'))
  const compactionFailed = compactionEnds.filter(row => data(row)['error'] != null).length
  const usage: NonNullable<TrajectorySummary['usage']> = { measured: false }
  for (const record of assistant) {
    const body = data(record)
    const message = body['message']
    addUsage(usage, body['usage'] ?? (message as { usage?: unknown } | undefined)?.usage)
  }
  const dshWindows: ReadWindow[] = []
  for (const record of toolCalls) {
    const body = data(record)
    if (body['name'] !== 'read' && body['name'] !== 'read_file') continue
    const rawArgs = body['arguments']
    if (typeof rawArgs !== 'string') continue
    try {
      const args = JSON.parse(rawArgs) as Record<string, unknown>
      const path = typeof args['path'] === 'string' ? args['path'] : typeof args['file_path'] === 'string' ? args['file_path'] : undefined
      if (path !== undefined) dshWindows.push({ path, offset: number(args['offset']) ?? 1, limit: number(args['limit']) ?? 2000 })
    } catch { /* 历史参数不可解析时保持未知 */ }
  }
  return {
    format: 'dsh',
    ...(typeof session?.['id'] === 'string' ? { sessionId: session['id'] } : {}),
    counts: {
      turns: typed('turn/start').length,
      modelAttempts: assistant.length + attempts.length,
      steps: steps.length,
      toolCalls: toolCalls.length,
      ...(toolSteps.size === 0 ? {} : { toolSteps: toolSteps.size }),
      ...(retries === 0 && unknownAttemptOutcomes > 0 ? {} : { retries }),
      ...(unknownAttemptOutcomes > 0 ? {} : { errors: failedAttempts }),
      failedAttempts,
      unknownAttemptOutcomes,
    },
    toolDistribution,
    ...(compactionEnds.length === 0 ? {} : { compaction: {
      completed: compactionEnds.filter(row => {
        const id = data(row)['compactionId']
        return typeof id === 'string' && data(row)['error'] == null && compactionSummaries.has(id)
      }).length,
      failed: compactionFailed,
    } }),
    ...(toolSteps.size === 0 || toolCalls.some(record => typeof data(record)['turn'] !== 'number' || typeof data(record)['step'] !== 'number')
      ? {} : { toolBatchDensity: Number((toolCalls.length / toolSteps.size).toFixed(2)) }),
    repeatedReadWindows: summarizeReadWindows(dshWindows),
    latency: { ...(totalWallMs === undefined ? {} : { totalWallMs }), ...(toolLatency === undefined ? {} : { tool: toolLatency }) },
    ...(usage.measured ? { usage } : {}),
    ...(typeof endReason === 'string' && /^[a-z-]{1,48}$/u.test(endReason) ? { endReason } : {}),
    incompleteTail: false,
  }
}

export function analyzeTrajectory(input: {
  format: 'pi' | 'dsh'
  input: string
  events?: string
}, conditions?: ComparisonConditions): TrajectorySummary {
  const attach = (result: TrajectorySummary): TrajectorySummary =>
    conditions === undefined ? result : { ...result, conditions }
  const inputData = readBounded(input.input)
  const records = parseLines(inputData.text)
  if (input.format === 'dsh') {
    const result = classifyDsh(records)
    result.incompleteTail = inputData.incompleteTail
    return attach(result)
  }
  const eventData = input.events === undefined ? undefined : readBounded(input.events)
  const result = classifyPi(records, eventData === undefined ? [] : parseLines(eventData.text))
  const messages = records.filter(row => row.value['type'] === 'message').map(row => row.value['message'])
  if (messages.some(value => typeof value === 'object' && value !== null && (value as { toolName?: unknown }).toolName === 'Agent')) {
    result.delegation = summarizeDelegation(messages)
  }
  result.incompleteTail = inputData.incompleteTail || (eventData?.incompleteTail ?? false)
  return attach(result)
}

export interface ComparisonAggregate { min: number; median: number; max: number }

export interface ComparisonSummary {
  runs: number
  /** 汇总前已强制校验固定条件一致；不一致会直接抛错。 */
  conditionsEnforced: true
  conditions?: ComparisonConditions
  /** 脚本不判答案质量；质量 rubric 必须由人工先判定，再看这里的性能数字。 */
  qualityGate: 'not-evaluated'
  formats: string[]
  stepEvidence: string[]
  aggregates: Record<string, ComparisonAggregate>
}

function aggregate(values: readonly number[]): ComparisonAggregate | undefined {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  // 偶数样本取中间两值均值，不能直接取上方中间值。
  return { min: sorted[0]!, median: medianOf(sorted), max: sorted.at(-1)! }
}

const COMPARE_METRICS: Readonly<Record<string, (summary: TrajectorySummary) => number | undefined>> = {
  modelAttempts: summary => summary.counts.modelAttempts,
  steps: summary => summary.counts.steps,
  toolCalls: summary => summary.counts.toolCalls,
  failedAttempts: summary => summary.counts.failedAttempts,
  totalWallMs: summary => summary.latency.totalWallMs,
  parentAndChildTokens: summary => summary.delegation?.combined.totalTokens,
  childToolCalls: summary => summary.delegation?.children.toolCalls,
  delegations: summary => summary.delegation?.delegations,
}

/** 09′：汇总多轮已生成的只读结果；不同固定条件的结果只标记、不混算。 */
export function compareSummaries(paths: readonly string[]): ComparisonSummary {
  if (paths.length === 0) throw new Error('--compare requires at least one result file')
  const summaries = paths.map(path => {
    const raw = readFileSync(path, 'utf8')
    if (Buffer.byteLength(raw, 'utf8') > MAX_INPUT_BYTES) throw new Error('result file exceeds input budget')
    return JSON.parse(raw) as TrajectorySummary
  })
  // runIndex 是每轮自身的序号，不参与「固定条件是否一致」的判定。
  const key = (summary: TrajectorySummary): string => {
    const { runIndex: _runIndex, ...fixed } = summary.conditions ?? {}
    return JSON.stringify(fixed)
  }
  const conditionsMatch = summaries.every(summary => key(summary) === key(summaries[0]!))
  // 09′ P2：不同固定条件必须拒绝汇总，否则会把不同模型/路由/权限的样本合成一组中位数。
  if (!conditionsMatch) {
    throw new Error('--compare refused: fixed conditions differ across runs; aggregate each configuration separately')
  }
  // 缺少 conditions 的结果无法证明同配置，同样拒绝，避免老结果或手写 summary 被混算。
  if (summaries.some(summary => summary.conditions === undefined)) {
    throw new Error('--compare refused: every result must carry fixed conditions')
  }
  // 排除 runIndex 后不能为空：空条件等于没有模型/问题/环境信息，不能被认作同条件对照。
  if (Object.keys(summaries[0]!.conditions!).filter(key => key !== 'runIndex').length === 0) {
    throw new Error('--compare refused: fixed conditions must include more than runIndex')
  }
  const aggregates: Record<string, ComparisonAggregate> = {}
  for (const [name, get] of Object.entries(COMPARE_METRICS)) {
    const values = summaries.map(get).filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    if (['parentAndChildTokens', 'childToolCalls', 'delegations'].includes(name) && values.length !== summaries.length) continue
    const result = aggregate(values)
    if (result !== undefined) aggregates[name] = result
  }
  return {
    runs: summaries.length,
    conditionsEnforced: true,
    ...(summaries[0]?.conditions === undefined ? {} : { conditions: summaries[0]!.conditions }),
    qualityGate: 'not-evaluated',
    formats: [...new Set(summaries.map(summary => summary.format))],
    stepEvidence: [...new Set(summaries.map(summary => summary.stepEvidence ?? 'unknown'))],
    aggregates,
  }
}

/** 固定条件文件很小；限制读取大小，避免被替换成超大文件时一次读入。 */
function readConfig(path: string): unknown {
  const raw = readFileSync(path, 'utf8')
  if (Buffer.byteLength(raw, 'utf8') > 64 * 1024) throw new Error('config file exceeds 64 KiB')
  return JSON.parse(raw)
}

export interface AnalyzeArgs { format: 'pi' | 'dsh'; input: string; events?: string; output?: string; config?: string; compare?: readonly string[] }

export function parseArgs(argv: readonly string[]): AnalyzeArgs {
  const values = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]
    const value = argv[index + 1]
    if (key === undefined || value === undefined || !key.startsWith('--')) throw new Error('arguments must be --name value pairs')
    values.set(key.slice(2), value)
  }
  const format = values.get('format')
  if (format !== 'pi' && format !== 'dsh') throw new Error('--format must be pi or dsh')
  const input = values.get('input')
  const compare = values.get('compare')
  const common = {
    ...(values.has('events') ? { events: values.get('events')! } : {}),
    ...(values.has('output') ? { output: values.get('output')! } : {}),
    ...(values.has('config') ? { config: values.get('config')! } : {}),
  }
  if (compare !== undefined) {
    const paths = compare.split(',').map(path => path.trim()).filter(path => path !== '')
    if (paths.length === 0) throw new Error('--compare requires at least one result file')
    return { format, input: input ?? '', ...common, compare: paths }
  }
  if (input === undefined || input === '') throw new Error('--input is required')
  return { format, input, ...common }
}

if (process.argv[1]?.endsWith('analyze-coding-trajectory.ts') === true) {
  try {
    const args = parseArgs(process.argv.slice(2))
    const json = args.compare !== undefined
      ? JSON.stringify(compareSummaries(args.compare), null, 2)
      : JSON.stringify(analyzeTrajectory(args, args.config === undefined
        ? undefined : conditionsFrom(readConfig(args.config))), null, 2)
    if (args.output === undefined) process.stdout.write(`${json}\n`)
    else writeFileSync(args.output, `${json}\n`, 'utf8')
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
