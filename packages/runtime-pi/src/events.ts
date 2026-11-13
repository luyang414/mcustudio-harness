import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { SEMANTIC_EVENT_TYPES, type SemanticEventType } from '@agent-desktop/event-store'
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
])

/** 外部工具（MCP）的结果全部是外部数据，按前缀判定，避免逐个登记遗漏。 */
const UNTRUSTED_TOOL_PREFIXES: readonly string[] = ['mcp__']

export function isUntrustedToolResult(toolName: string): boolean {
  return UNTRUSTED_TOOL_RESULTS.has(toolName) || UNTRUSTED_TOOL_PREFIXES.some((prefix) => toolName.startsWith(prefix))
}

/**
 * `exec_command` 的结果由可信结构（退出码/隔离状态）与不可信外部输出组成。
 * 只包裹 stdout/stderr，保留 exitCode、enforcement 等由代码写入的字段。
 */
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
  /** 调用方静态追加段（`HostSessionSpec.dynamicSuffix`）；与 context 同时存在时不得丢失。 */
  extraSuffix?: readonly string[]
  /** 整个会话的取消信号；审批与工具执行都据此收敛。 */
  signal?: AbortSignal
  maxAttempts?: number
  approvalTimeoutMs?: number
}

/** 生命周期事件的唯一真源：Host 侧 ApprovalService；状态迁移的唯一真源：L0 AgentHost。 */
export const LIFECYCLE_OWNER = 'ApprovalService' as const
export const STATE_CHANGE_OWNER = 'AgentHost(L0 state machine)' as const

const EVENT_TYPES: ReadonlySet<string> = new Set<string>(SEMANTIC_EVENT_TYPES)

function emit(sink: SemanticEventSink, sessionId: string, type: SemanticEventType, payload: HostToolResult): void {
  if (!EVENT_TYPES.has(type)) throw new Error(`unknown semantic event type: ${type}`)
  sink.append(sessionId, type, payload)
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
      // 中止或没有结果时绝不发 context.compacted（审核阻断 5）。
      if (!result || raw.aborted === true) {
        return { type: 'error', payload: { runId, code: 'compaction-aborted', reason: String(raw.reason ?? '') } }
      }
      const firstKept = identifier(result.firstKeptEntryId)
      const summary = typeof result.summary === 'string' ? result.summary : ''
      const trigger = raw.reason === 'manual' ? 'manual' : 'threshold'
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
          reason: String(raw.reason ?? 'threshold'),
          trigger,
          ...(typeof result.beforeTokens === 'number' ? { beforeTokens: result.beforeTokens } : {}),
          ...(typeof result.afterTokens === 'number' ? { afterTokens: result.afterTokens } : {}),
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
    if (event.type === 'turn_start') ctx.hooks?.onChatTurn?.()
    if (event.type === 'agent_settled') {
      const aborted = event.aborted === true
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

/** tool_call 挂审批（带真实内容 + 超时 + 状态收敛）；agent_before_settle 挂 Verifier。 */
export function createHostExtension(ctx: BridgeContext): InlineExtension {
  const maxAttempts = ctx.maxAttempts ?? 3
  let attempt = 0
  let decided = false
  let budgetTripped = false

  return (pi) => {
    // 每次模型请求前重建系统提示词：同一次 prompt 内工具执行后的状态变化必须进入下一轮请求。
    pi.on('context_with_system', (event) => {
      if (ctx.context === undefined && ctx.contextSuffix === undefined) { ctx.contextPrepared?.(event.messages); return undefined }
      const head = event.messages[0]
      if (head === undefined || head.role !== 'system') { ctx.contextPrepared?.(event.messages); return undefined }
      const base = ctx.context === undefined ? head.content : composeContextPrompt(ctx.context, ctx.extraSuffix ?? [])
      const suffix = ctx.contextSuffix?.().filter(block => block.trim() !== '').join('\n\n') ?? ''
      const prompt = suffix === '' ? base : `${base}\n\n${suffix}`
      const messages = head.content === prompt ? event.messages : [{ ...head, content: prompt }, ...event.messages.slice(1)]
      ctx.contextPrepared?.(messages)
      if (head.content === prompt) return undefined
      // 只替换提示词正文，保留 Pi 写入的工具声明与时间戳。
      return { messages }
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
          : event.toolName.startsWith('mcp__')
            ? wrapMcpToolResult(block.text)
            : wrapUntrusted(`tool:${event.toolName}`, block.text)
        return { ...block, text }
      })
      return { content }
    })

    pi.on('tool_call', async (event: ToolCallEvent) => {
      const name = event.toolName
      const toolCallId = event.toolCallId
      const input = (event as unknown as { input?: unknown }).input ?? {}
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
