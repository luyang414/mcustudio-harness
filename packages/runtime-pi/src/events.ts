import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { SEMANTIC_EVENT_TYPES, type SemanticEventType } from '@mcustudio/event-store'
import type {
  AgentBeforeSettleEvent,
  AgentSessionEvent,
  ContextWithSystemEvent,
  InlineExtension,
  SessionBoundaryDraft,
  ToolCallEvent,
} from '@earendil-works/pi-coding-agent'
import type {
  ApprovalDecision,
  ApprovalDescriptor,
  ApprovalGate,
  HostContextProvider,
  HostMode,
  HostStateHooks,
  HostToolResult,
  SemanticEventSink,
  VerifierGate,
} from './contracts.js'
import { ApprovalLedger, requiresApproval } from './tools.js'
import { wrapUntrusted } from './untrusted.js'
import { createRequestEvidence, requestRoute } from './request-evidence.js'
import { submissionIdentity } from './submission-identity.js'

/** 这些工具返回外部数据；进入模型上下文前必须包裹为不可信内容。 */
const UNTRUSTED_TOOL_RESULTS: ReadonlySet<string> = new Set([
  'read',
  'grep',
  'find',
  'ls',
  'bash',
  'powershell',
  'exec_command',
  'read_file',
  'list_files',
  'search_files',
  // 回读的是已保存的命令/MCP 正文，同样是外部数据，必须复用同一来源保护。
  'read_output',
  'job_output',
])

/** 外部工具（MCP）的结果全部是外部数据，按前缀判定，避免逐个登记遗漏。 */
const UNTRUSTED_TOOL_PREFIXES: readonly string[] = ['mcp__']

export function isUntrustedToolResult(toolName: string): boolean {
  return UNTRUSTED_TOOL_RESULTS.has(toolName) || UNTRUSTED_TOOL_PREFIXES.some((prefix) => toolName.startsWith(prefix))
}

/**
 * `read_output` 回读的是已保存的命令/MCP 正文；只有 `text` 字段是外部数据，
 * `offset` / `nextOffset` / `totalCharacters` 等分页元数据由代码写入，保持可信。
 * 只包裹正文，避免破坏模型读取分页字段，同时恢复 `available_skills` / `mcu-status` 等标记消毒。
 */
export function wrapReadOutputResult(text: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return wrapUntrusted('tool:read_output', text)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return wrapUntrusted('tool:read_output', text)
  }
  const record = parsed as Record<string, unknown>
  const body = record['text']
  if (typeof body !== 'string') return wrapUntrusted('tool:read_output', text)
  return JSON.stringify({ ...record, text: wrapUntrusted('tool:read_output', body) })
}

/**
 * 只包裹 stdout/stderr，保留 exitCode、enforcement 等由代码写入的字段。
 */
/**
 * 后台任务输出也是外部数据；保留末尾由 Host 生成的状态行供 job 卡解析。
 */
export function wrapJobOutputResult(text: string): string {
  const match = /\n\[status: [^\]\n]+\]$/u.exec(text)
  if (match === null || match.index === undefined) return wrapUntrusted('tool:job_output', text)
  return `${wrapUntrusted('tool:job_output', text.slice(0, match.index))}${match[0]}`
}

export function wrapExecCommandResult(text: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return wrapUntrusted('tool:exec_command', text)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return wrapUntrusted('tool:exec_command', text)
  }
  const record = parsed as Record<string, unknown>
  const next: Record<string, unknown> = { ...record }
  for (const field of ['stdout', 'stderr'] as const) {
    const value = record[field]
    if (typeof value === 'string' && value !== '') {
      next[field] = wrapUntrusted(`tool:exec_command:${field}`, value)
    }
  }
  // 超上限时结果只有 preview：它同样是外部输出，不能原样进入上下文。
  if (typeof record.preview === 'string' && record.preview !== '') {
    next.preview = wrapUntrusted('tool:exec_command:preview', record.preview)
  }
  return JSON.stringify(next)
}

/**
 * MCP 结果：`server` / `tool` / `isError` 由代码写入，保持可信；
 * `content` 每一块都是服务器输出，逐块包裹为不可信数据。
 */
export function wrapMcpToolResult(text: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return wrapUntrusted('tool:mcp', text)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return wrapUntrusted('tool:mcp', text)
  }
  const record = parsed as Record<string, unknown>
  const content = record.content
  if (!Array.isArray(content)) return wrapUntrusted('tool:mcp', text)
  const structured = record.structuredContent
  return JSON.stringify({
    ...record,
    // 结构化输出同样是服务器数据：不包裹就等于开了一个绕过消毒的来源边界。
    ...(structured === undefined
      ? {}
      : {
          structuredContent: wrapUntrusted(
            'tool:mcp:structured',
            typeof structured === 'string' ? structured : JSON.stringify(structured),
          ),
        }),
    content: content.map((block, index) =>
      typeof block === 'string' ? wrapUntrusted(`tool:mcp:content[${index}]`, block) : block),
  })
}

/**
 * 真实压缩产物在会话文件里，而 Pi 的压缩路径不保证发 `entry_appended`。
 * 这里从文件尾部（压缩条目总在末尾）找回条目 id；找不到就返回 undefined，不伪造引用。
 */
export function findLastCompactionEntryId(sessionFile: string, maxBytes = 2 * 1024 * 1024): string | undefined {
  try {
    const size = statSync(sessionFile).size
    if (size === 0) return undefined
    const start = Math.max(0, size - maxBytes)
    const fd = openSync(sessionFile, 'r')
    try {
      const buffer = Buffer.alloc(size - start)
      readSync(fd, buffer, 0, buffer.length, start)
      const lines = buffer.toString('utf8').split('\n')
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index]?.trim()
        if (line === undefined || line === '') continue
        try {
          const entry = JSON.parse(line) as { type?: unknown; id?: unknown }
          if (entry.type === 'compaction' && typeof entry.id === 'string' && entry.id.length > 0) {
            return entry.id
          }
        } catch {
          // 尾部截断的第一行可能不是完整 JSON，跳过继续向前找。
        }
      }
      return undefined
    } finally {
      closeSync(fd)
    }
  } catch {
    return undefined
  }
}

/** 从 assistant 消息提取累计用量的增量；没有 usage 时返回 undefined。 */export function usageDelta(message: unknown): { tokens: number; cost: number } | undefined {
  if (roleOf(message) !== 'assistant') return undefined
  const raw = (message as { usage?: unknown }).usage
  if (typeof raw !== 'object' || raw === null) return undefined
  const usage = raw as { totalTokens?: unknown; input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown; cost?: { total?: unknown } }
  const parts = [usage.input, usage.output, usage.cacheRead, usage.cacheWrite]
    .reduce<number>((sum, value) => sum + (typeof value === 'number' ? value : 0), 0)
  const tokens = typeof usage.totalTokens === 'number' ? usage.totalTokens : parts
  const cost = typeof usage.cost?.total === 'number' ? usage.cost.total : 0
  return { tokens, cost }
}

/** 静态前缀 + 当前动态段（+ 调用方追加段）；状态栏由 provider 放在最后。 */
export function composeContextPrompt(context: HostContextProvider, extraSuffix: readonly string[] = []): string {
  const extra = extraSuffix.filter((block) => block.trim() !== '')
  if (context.systemPrompt !== undefined) {
    const base = context.systemPrompt()
    return extra.length === 0 ? base : `${base}\n\n${extra.join('\n\n')}`
  }
  const suffix = [...context.dynamicSuffix(), ...extra].filter((block) => block.trim() !== '')
  return suffix.length === 0 ? context.staticPrefix : `${context.staticPrefix}\n\n${suffix.join('\n\n')}`
}

export interface BridgeContext {
  sessionId: string
  runId: string
  /** 结构化事件出口；生命周期事件由 ApprovalService 唯一写入。 */
  sink: SemanticEventSink
  ledger: ApprovalLedger
  approval: ApprovalGate
  /**
   * 追加审批要求（MCP 等外部工具）。只能收紧、不能放宽：
   * 内置 apply/exec 恒需审批，与这里的返回值取并集。
   */
  additionalApprovalRequired?: (toolName: string) => boolean
  /** 真实审批内容解析器；缺失时审批请求按 fail-closed 拒绝。 */
  descriptor?: ApprovalDescriptor
  verifier?: VerifierGate
  hooks?: HostStateHooks
  mode?: HostMode
  /** 真实 Pi 会话文件路径；summaryRef 指向其中的压缩条目。 */
  sessionFile?: string
  /** AgentRevision 引用；写入 run.started，供追溯本次配置快照。 */
  revisionRef?: string
  /** 上下文提供者：每次模型请求前刷新系统提示词，并在工具结果进入模型前包裹外部内容。 */
  context?: HostContextProvider
  contextSuffix?: () => readonly string[]
  contextPrepared?: (messages: ContextWithSystemEvent['messages']) => void
  codingContinuation?: () => string | undefined
  codingClaimGuard?: (finalText: string) => string | undefined
  codingToolGuard?: (name: string, args: unknown) => string | undefined
  codingSettled?: (result: CodingSettlement) => void
  codingToolAllowed?: (name: string) => boolean
  /** 调用方静态追加段（`HostSessionSpec.dynamicSuffix`）；与 context 同时存在时不得丢失。 */
  extraSuffix?: readonly string[]
  /** Coding 轨迹计时；同一对象同时供 session bridge 与 host extension 使用。 */
  timing?: ModelEventTracker
  /** 请求证据 v2 的持久密钥目录（工作区外）；未给定时退回进程内随机密钥。 */
  evidenceKeyDir?: string
  /** false 关闭请求证据 v2，回到进程内随机 HMAC + version:1。 */
  requestEvidenceV2?: boolean
  /** 整个会话的取消信号；审批与工具执行都据此收敛。 */
  signal?: AbortSignal
  maxAttempts?: number
  approvalTimeoutMs?: number
}

export interface CodingSettlement {
  outcome: 'completed' | 'failed' | 'truncated' | 'cancelled' | 'unknown'
  stopReason?: 'stop' | 'error' | 'length' | 'aborted' | 'toolUse'
}

function codingSettlement(aborted: boolean, reason: unknown): CodingSettlement {
  const stopReason = reason === 'stop' || reason === 'error' || reason === 'length' || reason === 'aborted' || reason === 'toolUse'
    ? reason : undefined
  return {
    outcome: aborted || stopReason === 'aborted' ? 'cancelled'
      : stopReason === 'error' ? 'failed' : stopReason === 'length' ? 'truncated'
        : stopReason === 'stop' ? 'completed' : 'unknown',
    ...(stopReason === undefined ? {} : { stopReason }),
  }
}

/** 生命周期事件的唯一真源：Host 侧 ApprovalService；状态迁移的唯一真源：L0 AgentHost。 */
export const LIFECYCLE_OWNER = 'ApprovalService' as const
export const STATE_CHANGE_OWNER = 'AgentHost(L0 state machine)' as const

const EVENT_TYPES: ReadonlySet<string> = new Set<string>(SEMANTIC_EVENT_TYPES)

function emit(sink: SemanticEventSink, sessionId: string, type: SemanticEventType, payload: HostToolResult, ignorable?: readonly string[]): void {
  if (!EVENT_TYPES.has(type)) throw new Error(`unknown semantic event type: ${type}`)
  if (ignorable === undefined) sink.append(sessionId, type, payload)
  else sink.append(sessionId, type, payload, { ignorable })
}

type AttemptStatus = 'completed' | 'failed' | 'cancelled'

interface AttemptState {
  attemptId: string
  logicalStepId: string
  turnIndex: number
  stepIndex: number
  attempt: number
  messageId?: string
  requestStartedAt: string
  requestStartedAtMono: number
  responseReceivedAt?: string
  responseReceivedAtMono?: number
  firstContentAt?: string
  firstContentAtMono?: number
  firstContentKind?: string
}

interface ToolState {
  toolCallId: string
  toolName: string
  argsHash: string
  turnIndex: number
  stepIndex: number
  attemptId?: string
  logicalStepId?: string
  startedAt: string
  startedAtMono: number
  messageSeen?: boolean
  ended?: {
    endedAt: string
    durationMs: number
    status: 'completed' | 'failed' | 'cancelled'
    isError: boolean
    exitCode?: number
    resultBytes: number
    subagent?: Record<string, unknown>
  }
}

function isoAt(ms: number): string {
  return new Date(ms).toISOString()
}

function numberField(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function attemptStatus(stopReason: unknown): AttemptStatus {
  if (stopReason === 'aborted') return 'cancelled'
  if (stopReason === 'error' || stopReason === 'length') return 'failed'
  return 'completed'
}

function usageOfMessage(message: unknown): Record<string, number> | undefined {
  if (typeof message !== 'object' || message === null) return undefined
  const usage = (message as { usage?: unknown }).usage
  if (typeof usage !== 'object' || usage === null) return undefined
  const raw = usage as Record<string, unknown>
  const inputTokens = numberField(raw['input'])
  const outputTokens = numberField(raw['output'])
  const cacheReadTokens = numberField(raw['cacheRead'])
  const cacheWriteTokens = numberField(raw['cacheWrite'])
  const totalTokens = numberField(raw['totalTokens'])
  if (inputTokens === undefined || outputTokens === undefined || cacheReadTokens === undefined
    || cacheWriteTokens === undefined || totalTokens === undefined) return undefined
  const cost = raw['cost']
  const costTotal = typeof cost === 'object' && cost !== null ? numberField((cost as Record<string, unknown>)['total']) : undefined
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens, ...(costTotal === undefined ? {} : { costTotal }) }
}

function contentDelta(event: { assistantMessageEvent?: unknown }): { kind: string; delta: string } | undefined {
  const update = event.assistantMessageEvent
  if (typeof update !== 'object' || update === null) return undefined
  const record = update as Record<string, unknown>
  const kind = record['type']
  const delta = record['delta']
  if (typeof kind !== 'string' || typeof delta !== 'string' || delta === '') return undefined
  if (kind !== 'text_delta' && kind !== 'thinking_delta' && kind !== 'toolcall_delta') return undefined
  return { kind, delta }
}

function resultDetails(result: unknown): Record<string, unknown> | undefined {
  if (typeof result !== 'object' || result === null) return undefined
  const details = (result as { details?: unknown }).details
  return typeof details === 'object' && details !== null ? details as Record<string, unknown> : undefined
}

function subagentEventDetails(details: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (details === undefined || typeof details['childSessionId'] !== 'string' || typeof details['roleName'] !== 'string'
    || typeof details['status'] !== 'string') return undefined
  const usage = details['usage']
  return {
    childSessionId: details['childSessionId'],
    roleName: details['roleName'],
    status: details['status'],
    ...(typeof details['model'] === 'string' ? { model: details['model'] } : {}),
    ...(typeof details['durationMs'] === 'number' && Number.isFinite(details['durationMs']) ? { durationMs: details['durationMs'] } : {}),
    ...(typeof usage === 'object' && usage !== null && !Array.isArray(usage) ? { usage } : {}),
    ...(typeof details['abortReason'] === 'string' ? { abortReason: details['abortReason'] } : {}),
  }
}

/**
 * Coding 轨迹计时：只消费 Pi 的公开 extension/session 事件，不读取 SDK 私有循环。
 * 事件按 attempt / step / toolCallId 关联；缺少采样时字段省略，绝不用 message_start 补造请求起点。
 */
export class ModelEventTracker {
  private cycleId: string | undefined
  private turnId: string | undefined
  private userMessageId: string | null = null
  private logicalStepId: string | undefined
  private cycleEnded = false
  private turnIndex = 0
  private stepIndex = 0
  private attemptInStep = 0
  private retryPending = false
  private current: AttemptState | undefined
  private lastAttemptId: string | undefined
  private lastStepIndex = 0
  private lastTurnIndex = 0
  private lastLogicalStepId: string | undefined
  private requestId: string | undefined
  private lastStatus: AttemptStatus = 'completed'
  private readonly toolRuns = new Map<string, ToolState>()

  constructor(private readonly options: {
    sessionId: string
    runId: string
    sink: SemanticEventSink
    mode?: HostMode
    codingTurnId?: () => string | undefined
  }) {}

  private write(type: SemanticEventType, payload: HostToolResult, ignorable?: readonly string[]): void {
    emit(this.options.sink, this.options.sessionId, type, {
      ...(this.turnId === undefined ? {} : { turnId: this.turnId }),
      ...(this.cycleId === undefined ? {} : { cycleId: this.cycleId }),
      ...(this.userMessageId === null ? {} : { userMessageId: this.userMessageId }),
      ...(this.requestId === undefined ? {} : { requestId: this.requestId }),
      ...payload,
    }, ignorable)
  }

  runStart(timestamp?: unknown): void {
    const first = this.cycleId === undefined
    this.cycleId = randomUUID()
    this.cycleEnded = false
    if (first) {
      this.turnId = this.options.codingTurnId?.()
      this.userMessageId = null
      this.requestId = undefined
      this.logicalStepId = undefined
    }
    this.turnIndex = 0
    this.stepIndex = 0
    this.attemptInStep = 0
    this.current = undefined
    this.lastStatus = 'completed'
    this.lastAttemptId = undefined
    this.lastLogicalStepId = undefined
    this.lastStepIndex = 0
    this.lastTurnIndex = this.turnIndex
    this.toolRuns.clear()
    if (first) {
      const startedAt = typeof timestamp === 'number' && Number.isFinite(timestamp) ? isoAt(timestamp) : isoAt(Date.now())
      this.write('turn.started', { runId: this.options.runId, turnIndex: this.turnIndex, startedAt })
    }
  }

  agentEnd(): void {
    this.cycleEnded = true
  }

  runEnd(aborted: boolean): void {
    if (this.cycleId === undefined) return
    if (this.current !== undefined) this.finishAttempt(aborted ? 'cancelled' : 'failed', aborted ? 'aborted' : 'unfinished')
    this.write('turn.completed', {
      runId: this.options.runId,
      turnIndex: this.turnIndex,
      status: aborted ? 'cancelled' : this.lastStatus,
      endedAt: isoAt(Date.now()),
    })
    this.cycleId = undefined
    this.retryPending = false
    this.toolRuns.clear()
  }

  providerRequest(request?: ReturnType<ReturnType<typeof createRequestEvidence>['request']>): void {
    if (this.cycleId === undefined || this.cycleEnded) this.runStart()
    if (this.current !== undefined) this.finishAttempt('failed', 'unfinished')
    if (!this.retryPending) {
      this.stepIndex += 1
      this.attemptInStep = 0
      this.logicalStepId = undefined
    }
    if (this.stepIndex === 0) this.stepIndex = 1
    this.retryPending = false
    this.attemptInStep += 1
    const now = Date.now()
    this.logicalStepId ??= `${this.cycleId}:${this.turnIndex}:${this.stepIndex}`
    const attemptId = `${this.cycleId}:${this.turnIndex}:${this.stepIndex}:${this.attemptInStep}`
    this.current = {
      attemptId,
      logicalStepId: this.logicalStepId,
      turnIndex: this.turnIndex,
      stepIndex: this.stepIndex,
      attempt: this.attemptInStep,
      requestStartedAt: isoAt(now),
      requestStartedAtMono: performance.now(),
    }
    this.write('model.attempt.started', {
      runId: this.options.runId,
      attemptId,
      logicalStepId: this.logicalStepId,
      turnIndex: this.turnIndex,
      stepIndex: this.stepIndex,
      attempt: this.attemptInStep,
      requestStartedAt: this.current.requestStartedAt,
      ...(request === undefined ? {} : { request }),
    })
  }

  providerResponse(status: unknown): void {
    if (this.current === undefined) return
    this.current.responseReceivedAt = isoAt(Date.now())
    this.current.responseReceivedAtMono = performance.now()
    this.write('model.attempt.response', {
      runId: this.options.runId,
      attemptId: this.current.attemptId,
      logicalStepId: this.current.logicalStepId,
      turnIndex: this.current.turnIndex,
      stepIndex: this.current.stepIndex,
      attempt: this.current.attempt,
      responseReceivedAt: this.current.responseReceivedAt,
      ...(typeof status === 'number' && Number.isFinite(status) ? { httpStatus: status } : {}),
    })
  }

  messageStart(message: unknown): void {
    if (typeof message !== 'object' || message === null) return
    const role = (message as { role?: unknown }).role
    if (role === 'user') {
      this.requestId = submissionIdentity(message)?.requestId
      if (this.cycleId === undefined) this.runStart()
      if (this.stepIndex > 0) {
        this.turnIndex += 1
        this.stepIndex = 0
      }
      this.userMessageId = messageId(message)
      return
    }
    if (this.current === undefined || role !== 'assistant') return
    const id = messageId(message)
    if (id !== null) this.current.messageId = id
  }

  messageUpdate(event: { assistantMessageEvent?: unknown }): void {
    if (this.current === undefined || this.current.firstContentAt !== undefined) return
    const content = contentDelta(event)
    if (content === undefined) return
    this.current.firstContentAt = isoAt(Date.now())
    this.current.firstContentAtMono = performance.now()
    this.current.firstContentKind = content.kind
    this.write('model.attempt.first-content', {
      runId: this.options.runId,
      attemptId: this.current.attemptId,
      logicalStepId: this.current.logicalStepId,
      turnIndex: this.current.turnIndex,
      stepIndex: this.current.stepIndex,
      attempt: this.current.attempt,
      firstContentAt: this.current.firstContentAt,
      kind: content.kind,
    })
  }

  messageEnd(message: unknown): void {
    if (typeof message !== 'object' || message === null) return
    const role = (message as { role?: unknown }).role
    if (role === 'user') {
      this.requestId = submissionIdentity(message)?.requestId
      return
    }
    if (role === 'toolResult') {
      this.toolResultMessage(message)
      return
    }
    if (role !== 'assistant' || this.current === undefined) return
    const stopReason = (message as { stopReason?: unknown }).stopReason
    this.finishAttempt(attemptStatus(stopReason), typeof stopReason === 'string' ? stopReason : undefined, message)
  }

  retryStart(): void {
    if (this.current !== undefined) this.finishAttempt('failed', 'retry')
    this.retryPending = true
  }

  retryEnd(success: unknown): void {
    if (success === true) this.retryPending = false
  }

  settle(aborted: boolean): void {
    if (this.current !== undefined) this.finishAttempt(aborted ? 'cancelled' : 'failed', aborted ? 'aborted' : 'unfinished')
    this.retryPending = false
  }

  toolStart(event: { toolCallId?: unknown; toolName?: unknown; args?: unknown }): void {
    if (this.options.mode !== 'coding') return
    const toolCallId = typeof event.toolCallId === 'string' ? event.toolCallId : undefined
    const toolName = typeof event.toolName === 'string' ? event.toolName : undefined
    if (toolCallId === undefined || toolName === undefined) return
    const startedAt = isoAt(Date.now())
    const state: ToolState = {
      toolCallId,
      toolName,
      argsHash: ApprovalLedger.hash(event.args ?? {}),
      turnIndex: this.lastTurnIndex,
      stepIndex: this.lastStepIndex,
      ...(this.lastAttemptId === undefined ? {} : { attemptId: this.lastAttemptId }),
      ...(this.lastLogicalStepId === undefined ? {} : { logicalStepId: this.lastLogicalStepId }),
      startedAt,
      startedAtMono: performance.now(),
    }
    this.toolRuns.set(toolCallId, state)
    this.write('tool.call', {
      runId: this.options.runId,
      toolCallId,
      toolName,
      argsHash: state.argsHash,
      turnIndex: state.turnIndex,
      stepIndex: state.stepIndex,
      ...(state.attemptId === undefined ? {} : { attemptId: state.attemptId }),
      ...(state.logicalStepId === undefined ? {} : { logicalStepId: state.logicalStepId }),
      startedAt,
    })
  }

  toolEnd(event: { toolCallId?: unknown; toolName?: unknown; result?: unknown; isError?: unknown }): void {
    if (this.options.mode !== 'coding') return
    const toolCallId = typeof event.toolCallId === 'string' ? event.toolCallId : undefined
    const state = toolCallId === undefined ? undefined : this.toolRuns.get(toolCallId)
    if (state === undefined) return
    const details = resultDetails(event.result)
    const subagent = subagentEventDetails(details)
    const exitCode = details === undefined ? undefined : numberField(details['exitCode'])
    const aborted = details?.['aborted'] === true
    const status: 'completed' | 'failed' | 'cancelled' = aborted ? 'cancelled' : event.isError === true ? 'failed' : 'completed'
    const resultBytes = Buffer.byteLength(JSON.stringify(event.result ?? null), 'utf8')
    state.ended = {
      endedAt: isoAt(Date.now()),
      durationMs: Math.max(0, Math.round(performance.now() - state.startedAtMono)),
      status,
      isError: event.isError === true,
      ...(exitCode === undefined ? {} : { exitCode }),
      resultBytes,
      ...(subagent === undefined ? {} : { subagent }),
    }
    this.emitToolResult(state)
  }

  toolResultMessage(message: unknown): void {
    if (this.options.mode !== 'coding' || typeof message !== 'object' || message === null) return
    const toolCallId = (message as { toolCallId?: unknown }).toolCallId
    if (typeof toolCallId !== 'string') return
    const state = this.toolRuns.get(toolCallId)
    if (state === undefined) return
    state.messageSeen = true
    this.emitToolResult(state)
  }

  private emitToolResult(state: ToolState): void {
    if (state.ended === undefined || state.messageSeen !== true) return
    this.write('tool.result', {
      runId: this.options.runId,
      toolCallId: state.toolCallId,
      toolName: state.toolName,
      argsHash: state.argsHash,
      turnIndex: state.turnIndex,
      stepIndex: state.stepIndex,
      ...(state.attemptId === undefined ? {} : { attemptId: state.attemptId }),
      ...(state.logicalStepId === undefined ? {} : { logicalStepId: state.logicalStepId }),
      status: state.ended.status,
      isError: state.ended.isError,
      ...(state.ended.exitCode === undefined ? {} : { exitCode: state.ended.exitCode }),
      resultBytes: state.ended.resultBytes,
      durationMs: state.ended.durationMs,
      endedAt: state.ended.endedAt,
      ...(state.ended.subagent === undefined ? {} : { subagent: state.ended.subagent }),
    })
    this.toolRuns.delete(state.toolCallId)
  }

  private finishAttempt(status: AttemptStatus, stopReason: string | undefined, message?: unknown): void {
    const attempt = this.current
    if (attempt === undefined) return
    this.current = undefined
    this.lastStatus = status
    const endedAt = isoAt(Date.now())
    const endedAtMono = performance.now()
    this.lastAttemptId = attempt.attemptId
    this.lastLogicalStepId = attempt.logicalStepId
    this.lastStepIndex = attempt.stepIndex
    this.lastTurnIndex = attempt.turnIndex
    const usage = usageOfMessage(message)
    const assistant = message as { provider?: unknown; api?: unknown; model?: unknown; providerThinkingLevel?: unknown } | undefined
    const observedRoute = requestRoute(assistant?.provider, assistant?.api, assistant?.model, assistant?.providerThinkingLevel)
    this.write('model.attempt.ended', {
      runId: this.options.runId,
      attemptId: attempt.attemptId,
      logicalStepId: attempt.logicalStepId,
      turnIndex: attempt.turnIndex,
      stepIndex: attempt.stepIndex,
      attempt: attempt.attempt,
      ...(attempt.messageId === undefined ? {} : { messageId: attempt.messageId }),
      status,
      // 无 assistant 消息的尝试（runEnd / settle / retry 边界）只补结果分类，不新增一次尝试。
      ...(message === undefined ? { outcome: 'no-assistant-message' } : {}),
      ...(stopReason === undefined ? {} : { stopReason }),
      requestStartedAt: attempt.requestStartedAt,
      ...(attempt.responseReceivedAt === undefined ? {} : { responseReceivedAt: attempt.responseReceivedAt }),
      ...(attempt.firstContentAt === undefined ? {} : { firstContentAt: attempt.firstContentAt }),
      endedAt,
      durationMs: Math.max(0, Math.round(endedAtMono - attempt.requestStartedAtMono)),
      ...(attempt.responseReceivedAtMono === undefined ? {} : { responseMs: Math.max(0, Math.round(attempt.responseReceivedAtMono - attempt.requestStartedAtMono)) }),
      ...(attempt.firstContentAtMono === undefined ? {} : { ttftMs: Math.max(0, Math.round(attempt.firstContentAtMono - attempt.requestStartedAtMono)) }),
      ...(usage === undefined ? {} : { usage }),
      ...(observedRoute === undefined ? {} : { observedRoute }),
    }, ['outcome'])
  }
}

function identifier(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : null
}

function roleOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null
  const role = (value as { role?: unknown }).role
  return typeof role === 'string' ? role : null
}

/** Pi AgentMessage 没有 id 字段；优先用显式 id（测试桩），否则用真实 role:timestamp。 */
function messageId(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null
  const message = value as { id?: unknown; role?: unknown; timestamp?: unknown }
  const explicit = identifier(message.id)
  if (explicit !== null) return explicit
  if (typeof message.role === 'string' && typeof message.timestamp === 'number') {
    return `${message.role}:${message.timestamp}`
  }
  return null
}

export type CompactionNoop = 'already-compacted' | 'session-too-small'

/**
 * Pi reports deterministic no-op compaction with the same `compaction_end`
 * shape as failures. Match only its exact messages; a provider failure that
 * merely mentions "session too small" must remain a real failure.
 */
export function compactionNoopOf(message: unknown): CompactionNoop | undefined {
  if (typeof message !== 'string') return undefined
  const text = message.startsWith('Compaction failed: ')
    ? message.slice('Compaction failed: '.length)
    : message
  if (text === 'Already compacted') return 'already-compacted'
  if (text === 'Nothing to compact (session too small)') return 'session-too-small'
  return undefined
}

/**
 * Pi 运行事实 → Host 语义事件（基线 §4.9 映射表）。
 *
 * 关键不变量：`run.state_changed` 只由 L0 状态机（AgentHost.move）产生。逐轮/排队/重试边界
 * 不是状态迁移，不能由桥接伪造 `running -> running`，否则 Trace Replay 与启动孤儿扫描会失真。
 * 这些事件按基线「允许 ignored，但必须登记理由」在 IGNORED_REASONS 中登记。
 */
export const IGNORED_REASONS: Readonly<Record<string, string>> = {
  agent_end: 'agent_end ≠ 完成；自然停下由 agent_settled 的 hooks 经 L0 收敛 awaiting_user',
  agent_settled: '仅通知空闲；收敛由 hooks 交给 L0 状态机，桥接不写状态事件',
  turn_start: '逐轮边界由 turnIndex 与 model.requested 体现，不产生状态迁移',
  turn_end: '逐轮边界由 turnIndex 与 model.responded 体现，不产生状态迁移',
  queue_update: '排队消息不产生状态迁移',
  entry_appended: 'boundary 追加的修复条件不产生状态迁移',
  compaction_start: '由 compaction_end 统一记 context.compacted',
  auto_retry_end: '与 auto_retry_start 的 error 事件成对，不单独记状态迁移',
  message_start_non_assistant: '只有 role=assistant 是模型请求；system/user/toolResult 不进模型审计',
  message_end_non_assistant: '只有 role=assistant 是权威完成消息；toolResult 由 tool.completed 覆盖',
  tool_execution_start: '由 ApprovalService 在真正派发后写 tool.dispatched',
  tool_execution_end: '由 ApprovalService 在最终化调用后写 tool.completed',
  tool_result: '由 ApprovalService 在最终化调用后写 tool.completed',
  propose_edit: '由 ApprovalService.propose 写 tool.proposed',
  message_update: 'delta 只进实时流与 deltas.jsonl，不进主事件流',
  session_info_changed: '仅 UI 状态',
  thinking_level_changed: '仅 UI 状态',
  bash_execution_update: '观测流',
  summarization_retry_scheduled: '归入 auto_retry 的 error 事件',
  summarization_retry_attempt_start: '归入 auto_retry 的 error 事件',
  summarization_retry_finished: '归入 auto_retry 的 error 事件',
}

export function mapSessionEvent(
  event: AgentSessionEvent,
  runId: string,
  options: {
    mode?: HostMode
    started?: boolean
    sessionFile?: string
    revisionRef?: string
    /** Pi 会话文件中压缩条目的 id；由 entry_appended 事件捕获，不能用 firstKeptEntryId 代替。 */
    compactionEntryId?: string
  } = {},
): { type: SemanticEventType; payload: HostToolResult } | undefined {
  const raw = event as unknown as Record<string, unknown>
  switch (event.type) {
    case 'agent_start':
      // continuation 会再次触发 agent_start；Run 启动事件每次 Run 只写一次。
      return options.started === true
        ? undefined
        : {
            type: 'run.started',
            payload: {
              runId,
              mode: options.mode ?? 'task',
              ...(options.revisionRef === undefined ? {} : { revisionRef: options.revisionRef }),
            },
          }
    case 'message_start':
      // Pi 对 system / user / assistant / toolResult 都会触发；模型审计只认 assistant。
      if (roleOf(raw.message) !== 'assistant') return undefined
      return { type: 'model.requested', payload: { runId, messageId: messageId(raw.message) } }
    case 'message_end':
      if (roleOf(raw.message) !== 'assistant') return undefined
      return { type: 'model.responded', payload: { runId, messageId: messageId(raw.message) } }
    case 'auto_retry_start':
      return {
        type: 'error',
        payload: {
          runId,
          code: 'auto-retry-start',
          attempt: typeof raw.attempt === 'number' ? raw.attempt : 0,
          maxAttempts: typeof raw.maxAttempts === 'number' ? raw.maxAttempts : 0,
          ...(typeof raw.delayMs === 'number' ? { delayMs: raw.delayMs } : {}),
        },
      }
    case 'compaction_end': {
      const result = raw.result as Record<string, unknown> | undefined
      const trigger = raw.reason === 'manual' || raw.reason === 'threshold' || raw.reason === 'overflow' ? raw.reason : 'unknown'
      // 中止或没有结果时绝不发 context.compacted（审核阻断 5）。
      if (!result || raw.aborted === true) {
        // Pi 的确定性无操作不是压缩失败，Host 会返回 typed no-op。
        if (raw.aborted !== true && compactionNoopOf(raw.errorMessage) !== undefined) return undefined
        return { type: 'error', payload: { runId, code: raw.aborted !== true && typeof raw.errorMessage === 'string' ? 'compaction-failed' : 'compaction-aborted', reason: trigger } }
      }
      const firstKept = identifier(result.firstKeptEntryId)
      const summary = typeof result.summary === 'string' ? result.summary : ''
      return {
        type: 'context.compacted',
        payload: {
          runId,
          firstKeptEntryId: firstKept,
          // summaryRef 指向 Pi 会话文件中的压缩条目本身；无条目/无会话文件时为 null，不伪造引用。
          summaryRef: options.compactionEntryId === undefined || !options.sessionFile
            ? null
            : `${options.sessionFile}#${options.compactionEntryId}`,
          summaryHash: summary.length === 0 ? null : ApprovalLedger.hash({ summary }),
          reason: trigger,
          trigger,
          ...(numberField(result.tokensBefore) === undefined ? {} : { beforeTokens: result.tokensBefore }),
          ...(numberField(result.estimatedTokensAfter) === undefined ? {} : { estimatedAfterTokens: result.estimatedTokensAfter }),
        },
      }
    }
    default:
      return undefined
  }
}

export function createEventBridge(ctx: BridgeContext): (event: AgentSessionEvent) => void {
  let started = false
  let compactionEntryId: string | undefined
  let finalStopReason: unknown
  return (event: AgentSessionEvent) => {
    // 每次压缩都可能有新的条目：开始时清掉上一次的缓存，避免 summaryRef 指向旧压缩。
    if (event.type === 'compaction_start') compactionEntryId = undefined
    // 压缩条目 id 优先取 entry_appended；真实 SDK 路径不发该事件时，回退到会话文件尾部。
    if (event.type === 'entry_appended') {
      const entry = (event as unknown as { entry?: { id?: unknown; type?: unknown } }).entry
      if (entry?.type === 'compaction' && typeof entry.id === 'string' && entry.id.length > 0) {
        compactionEntryId = entry.id
      }
    }
    if (event.type === 'compaction_end' && compactionEntryId === undefined && ctx.sessionFile !== undefined) {
      compactionEntryId = findLastCompactionEntryId(ctx.sessionFile)
    }
    if (event.type === 'agent_start') ctx.timing?.runStart()
    if (event.type === 'turn_start') {
      ctx.hooks?.onChatTurn?.()
    }
    if (event.type === 'auto_retry_start') ctx.timing?.retryStart()
    if (event.type === 'auto_retry_end') ctx.timing?.retryEnd(event.success)
    if (event.type === 'message_start') ctx.timing?.messageStart(event.message)
    if (event.type === 'message_end') ctx.timing?.messageEnd(event.message)
    if (event.type === 'agent_end' && ctx.mode === 'coding') {
      ctx.timing?.agentEnd()
      finalStopReason = undefined
      for (let index = event.messages.length - 1; index >= 0; index -= 1) {
        const message = event.messages[index]
        if (message?.role !== 'assistant') continue
        finalStopReason = message.stopReason
        break
      }
    }
    if (event.type === 'agent_settled') {
      const aborted = event.aborted === true
      ctx.timing?.runEnd(aborted)
      if (ctx.mode === 'coding') {
        const result = codingSettlement(aborted, finalStopReason)
        finalStopReason = undefined
        ctx.codingSettled?.(result)
      }
      ctx.hooks?.onChatSettled?.(aborted)
      // task 模式自然停下必须收敛，不能停在 running 被启动扫描误判（基线 §4.2a / §4.10）。
      if (ctx.mode !== 'chat') ctx.hooks?.onModelStoppedWithoutCompletion?.(aborted)
    }
    const mapped = mapSessionEvent(event, ctx.runId, {
      ...(ctx.mode === undefined ? {} : { mode: ctx.mode }),
      ...(ctx.sessionFile === undefined ? {} : { sessionFile: ctx.sessionFile }),
      ...(ctx.revisionRef === undefined ? {} : { revisionRef: ctx.revisionRef }),
      ...(compactionEntryId === undefined ? {} : { compactionEntryId }),
      started,
    })
    if (event.type === 'agent_start') started = true
    if (mapped === undefined) return
    emit(ctx.sink, ctx.sessionId, mapped.type, mapped.payload)
  }
}

/** 审批超时 = 拒绝；断线/抛错 = unavailable 并以拒绝关闭（基线 §4.10.5）。 */
async function decide(
  ctx: BridgeContext,
  request: Parameters<ApprovalGate['request']>[0],
): Promise<ApprovalDecision> {
  const timeoutMs = ctx.approvalTimeoutMs ?? 60_000
  const stop = new AbortController()
  const signal = ctx.signal === undefined ? stop.signal : AbortSignal.any([ctx.signal, stop.signal])
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<ApprovalDecision>((done) => {
    timer = setTimeout(() => done({ status: 'timeout', reason: `approval timed out after ${timeoutMs}ms` }), timeoutMs)
  })
  try {
    // 同步抛错也必须走 fail-closed：把调用包进 async 函数体，再 catch。
    const pending = (async () => ctx.approval.request(request, signal))()
    return await Promise.race([
      pending.catch(() => ({ status: 'unavailable' as const, reason: 'channel-error' })),
      timeout,
    ])
  } finally {
    if (timer) clearTimeout(timer)
    stop.abort()
  }
}

interface MessageView {
  readonly role: string
  readonly content?: unknown
}

function assistantText(message: MessageView): string {
  if (message.role !== 'assistant' || !Array.isArray(message.content)) return ''
  return message.content.flatMap(block => {
    if (typeof block !== 'object' || block === null) return []
    const value = block as { type?: unknown; text?: unknown }
    return value.type === 'text' && typeof value.text === 'string' ? [value.text] : []
  }).join('\n').trim()
}

function lastAssistantText(messages: readonly MessageView[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const text = assistantText(messages[index]!)
    if (text !== '') return text
  }
  return ''
}

/** tool_call 挂审批（带真实内容 + 超时 + 状态收敛）；agent_before_settle 挂 Verifier。 */
export function createHostExtension(ctx: BridgeContext): InlineExtension {
  const maxAttempts = ctx.maxAttempts ?? 3
  let attempt = 0
  let decided = false
  let budgetTripped = false
  const evidence = ctx.timing === undefined ? undefined : createRequestEvidence({
    ...(ctx.evidenceKeyDir === undefined ? {} : { keyDir: ctx.evidenceKeyDir }),
    enabled: ctx.requestEvidenceV2 !== false,
  })
  const prepared = (messages: ContextWithSystemEvent['messages']) => {
    evidence?.prepare(messages)
    ctx.contextPrepared?.(messages)
  }

  return (pi) => {
    // 每次模型请求前重建系统提示词：同一次 prompt 内工具执行后的状态变化必须进入下一轮请求。
    pi.on('context_with_system', (event) => {
      if (ctx.context === undefined && ctx.contextSuffix === undefined) { prepared(event.messages); return undefined }
      const head = event.messages[0]
      if (head === undefined || head.role !== 'system') { prepared(event.messages); return undefined }
      const base = ctx.context === undefined ? head.content : composeContextPrompt(ctx.context, ctx.extraSuffix ?? [])
      const suffix = ctx.contextSuffix?.().filter(block => block.trim() !== '').join('\n\n') ?? ''
      const prompt = suffix === '' ? base : `${base}\n\n${suffix}`
      const messages = head.content === prompt ? event.messages : [{ ...head, content: prompt }, ...event.messages.slice(1)]
      prepared(messages)
      if (head.content === prompt) return undefined
      // 显式登记本次请求前的上下文改写；不依赖两个视角的摘要比较。
      evidence?.noteRewrite('system-prompt-recomposed', ['contextSuffix'])
      // 只替换提示词正文，保留 Pi 写入的工具声明与时间戳。
      return { messages }
    })

    // 公开 provider 回调：请求起点与响应到达由适配器真实采样，不用 message_start 反推。
    pi.on('before_provider_request', (event, extensionCtx) => {
      if (evidence === undefined) return
      const model = extensionCtx?.model
      const manager = extensionCtx?.sessionManager
      const branch = manager?.getBranch() ?? []
      let compactionEntry: string | undefined
      for (let index = branch.length - 1; index >= 0; index -= 1) {
        const entry = branch[index]
        if (entry?.type === 'compaction') { compactionEntry = entry.id; break }
      }
      ctx.timing?.providerRequest(evidence.request(event.payload,
        requestRoute(model?.provider, model?.api, model?.id, extensionCtx?.thinkingLevel), manager?.getLeafId(), compactionEntry))
    })
    pi.on('agent_settled', () => { evidence?.clear() })

    pi.on('after_provider_response', (event) => {
      ctx.timing?.providerResponse(event.status)
    })

    pi.on('message_update', (event) => {
      ctx.timing?.messageUpdate(event)
    })

    pi.on('tool_execution_start', (event) => {
      ctx.timing?.toolStart(event)
    })

    pi.on('tool_execution_end', (event) => {
      ctx.timing?.toolEnd(event)
    })

    pi.on('message_end', (event, extensionCtx) => {
      const usage = usageDelta(event.message)
      if (usage !== undefined) ctx.hooks?.onModelUsage?.(usage)
      if (!budgetTripped && ctx.hooks?.isBudgetExhausted?.() === true) {
        // 预算耗尽在模型运行中就要停：先安全暂停，再中断当前流，不能等模型自报完成。
        budgetTripped = true
        ctx.hooks.onBudgetExhausted?.()
        extensionCtx.abort()
      }
      return undefined
    })

    pi.on('tool_result', (event) => {
      if (!isUntrustedToolResult(event.toolName)) return undefined
      const content = event.content.map((block) => {
        if (block.type !== 'text') return block
        const text = event.toolName === 'exec_command'
          ? wrapExecCommandResult(block.text)
          : event.toolName === 'read_output'
            ? wrapReadOutputResult(block.text)
            : event.toolName === 'job_output'
              ? wrapJobOutputResult(block.text)
              : event.toolName.startsWith('mcp__')
                ? wrapMcpToolResult(block.text)
                : wrapUntrusted(`tool:${event.toolName}`, block.text)
        return { ...block, text }
      })
      return { content }
    })

    pi.on('tool_call', async (event: ToolCallEvent) => {
      const name = event.toolName
      if (ctx.codingToolAllowed?.(name) === false) return { block: true, reason: 'Tool is not available in the current permission mode' }
      const toolCallId = event.toolCallId
      const input = (event as unknown as { input?: unknown }).input ?? {}
      const toolGuard = ctx.codingToolGuard?.(name, input)
      if (toolGuard !== undefined) return { block: true, reason: toolGuard }
      const inputHash = ApprovalLedger.hash(input)

      // propose_* 零副作用，不审批；tool.proposed 由 ApprovalService.propose 唯一写入。
      // 外部工具只能追加审批要求，不能把内置 apply/exec 从审批里摘出去。
      const needsApproval = requiresApproval(name) || ctx.additionalApprovalRequired?.(name) === true
      if (!needsApproval) return undefined

      let request: Parameters<ApprovalGate['request']>[0]
      try {
        if (ctx.descriptor === undefined) throw new Error('approval descriptor missing')
        request = ctx.descriptor.describe(input, name, toolCallId)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        emit(ctx.sink, ctx.sessionId, 'error', { runId: ctx.runId, toolCallId, code: 'approval-describe-failed', reason })
        ctx.hooks?.onApprovalDecided?.(toolCallId, { status: 'unavailable', reason })
        return { block: true, reason: `approval descriptor unavailable: ${reason}` }
      }

      // 生命周期事件由 ApprovalService 唯一写入；这里只做审批决策与状态收敛。
      ctx.hooks?.onApprovalRequested?.(toolCallId)
      const decision = await decide(ctx, request)
      ctx.hooks?.onApprovalDecided?.(toolCallId, decision)

      if (decision.status !== 'approved') {
        return { block: true, reason: `approval ${decision.status}` }
      }
      ctx.ledger.approve(toolCallId, inputHash)
      return undefined
    })

    pi.on('agent_before_settle', async (event: AgentBeforeSettleEvent) => {
      if (ctx.mode === 'coding') {
        const finalText = event.outcome === 'completed' ? lastAssistantText(event.context.contextMessages) : ''
        const claimCorrection = finalText === '' ? undefined : ctx.codingClaimGuard?.(finalText)
        if (claimCorrection !== undefined) return { entries: [...event.entries, {
          type: 'custom_message' as const, customType: 'coding-claim-guard', content: claimCorrection, display: false,
        }], continue: true }
        const continuation = event.outcome === 'completed' ? ctx.codingContinuation?.() : undefined
        return continuation === undefined ? undefined : { entries: [...event.entries, {
          type: 'custom_message' as const, customType: 'coding-goal-continuation', content: continuation, display: false,
        }], continue: true }
      }
      if (
        decided ||
        ctx.verifier === undefined ||
        ctx.mode === 'chat' ||
        ctx.hooks?.isRunSettled?.() === true
      ) return undefined
      // 基线 §4.2a：未上报完成的自然停下不验证、不判成功；
      // Verifier 只在 awaiting_verification（report_completion 已发生）时唯一执行。
      const shouldVerify = ctx.hooks?.shouldRunVerifier
      if (shouldVerify !== undefined && shouldVerify() !== true) return undefined
      attempt += 1
      const verdict = await ctx.verifier.verify({ runId: ctx.runId, attempt })
      // Verifier 结论回灌 Host（不再只设置局部 decided）；完成状态仍只由 L0 迁移。
      ctx.hooks?.onVerifierVerdict?.(verdict, attempt)
      emit(ctx.sink, ctx.sessionId, 'verifier.completed', {
        runId: ctx.runId,
        attempt,
        verdict: verdict.verdict,
        unmetCount: verdict.repairConditions.length,
      })
      if (verdict.verdict === 'passed') {
        decided = true
        return undefined
      }
      if (!verdict.retryable || attempt >= maxAttempts) {
        decided = true
        return undefined
      }
      emit(ctx.sink, ctx.sessionId, 'verifier.retried', { runId: ctx.runId, attempt })
      const repair: SessionBoundaryDraft = {
        type: 'custom_message',
        customType: 'repair-conditions',
        content: verdict.repairConditions.join('\n'),
        display: false,
      }
      return { entries: [...event.entries, repair], continue: true }
    })
  }
}
