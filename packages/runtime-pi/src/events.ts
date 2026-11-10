import { SEMANTIC_EVENT_TYPES, type SemanticEventType } from '@agent-desktop/event-store'
import type {
  AgentBeforeSettleEvent,
  AgentSessionEvent,
  InlineExtension,
  SessionBoundaryDraft,
  ToolCallEvent,
} from '@earendil-works/pi-coding-agent'
import type {
  ApprovalDecision,
  ApprovalDescriptor,
  ApprovalGate,
  HostMode,
  HostStateHooks,
  HostToolResult,
  SemanticEventSink,
  VerifierGate,
} from './contracts.js'
import { ApprovalLedger, requiresApproval } from './tools.js'

export interface BridgeContext {
  sessionId: string
  runId: string
  sink: SemanticEventSink
  ledger: ApprovalLedger
  approval: ApprovalGate
  /** 真实审批内容解析器；缺失时审批请求按 fail-closed 拒绝。 */
  descriptor?: ApprovalDescriptor
  verifier?: VerifierGate
  hooks?: HostStateHooks
  mode?: HostMode
  /** 真实 Pi 会话文件路径；summaryRef 指向其中的压缩条目。 */
  sessionFile?: string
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
  options: { mode?: HostMode; started?: boolean; sessionFile?: string } = {},
): { type: SemanticEventType; payload: HostToolResult } | undefined {
  const raw = event as unknown as Record<string, unknown>
  switch (event.type) {
    case 'agent_start':
      // continuation 会再次触发 agent_start；Run 启动事件每次 Run 只写一次。
      return options.started === true ? undefined : { type: 'run.started', payload: { runId, mode: options.mode ?? 'task' } }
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
          // summaryRef 指向 Pi 会话文件中的压缩条目；无会话文件或无条目时为 null，不伪造引用。
          summaryRef: firstKept === null || !options.sessionFile ? null : `${options.sessionFile}#${firstKept}`,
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
  return (event: AgentSessionEvent) => {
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
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<ApprovalDecision>((done) => {
    timer = setTimeout(() => done({ status: 'timeout', reason: `approval timed out after ${timeoutMs}ms` }), timeoutMs)
  })
  try {
    // 同步抛错也必须走 fail-closed：把调用包进 async 函数体，再 catch。
    const pending = (async () => ctx.approval.request(request, ctx.signal))()
    return await Promise.race([
      pending.catch(() => ({ status: 'unavailable' as const, reason: 'channel-error' })),
      timeout,
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** tool_call 挂审批（带真实内容 + 超时 + 状态收敛）；agent_before_settle 挂 Verifier。 */
export function createHostExtension(ctx: BridgeContext): InlineExtension {
  const maxAttempts = ctx.maxAttempts ?? 3
  let attempt = 0
  let decided = false

  return (pi) => {
    pi.on('tool_call', async (event: ToolCallEvent) => {
      const name = event.toolName
      const toolCallId = event.toolCallId
      const input = (event as unknown as { input?: unknown }).input ?? {}
      const inputHash = ApprovalLedger.hash(input)

      // propose_* 零副作用，不审批；tool.proposed 由 ApprovalService.propose 唯一写入。
      if (!requiresApproval(name)) return undefined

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
