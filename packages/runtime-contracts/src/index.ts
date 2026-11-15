import type { SemanticEventType } from '@agent-desktop/event-store'

export type HostMode = 'chat' | 'task' | 'coding'

/** MCP 等外部工具的真实调用目标；人类审批看到的就是这个目标，不是模型自述。 */
export interface ExternalApprovalTarget {
  kind: 'mcp'
  server: string
  tool: string
  /** 参数预览（截断）；执行一致性由 inputHash 保证。 */
  arguments: string
}

/** 真实审批内容：全部由 Host 侧从 ProposalStore / 工具参数解析，不允许空 diff 盲批。 */
export interface ApprovalRequest {
  toolCallId: string
  toolName: string
  inputHash: string
  proposalId: string | null
  diff: string
  diffHash: string
  paths: readonly string[]
  command: string | null
  args: readonly string[]
  /** 审批时解析的可信可执行文件绝对路径；执行端必须使用同一路径。 */
  executable: string | null
  /** 命令工作目录（工作区内）；审批展示与执行使用同一路径。 */
  cwd?: string | null
  /** Explicit per-command access request; absent on legacy task approvals. */
  sandboxMode?: 'workspace-write' | 'danger-full-access'
  justification?: string
  /** Execution time limit, separate from the approval expiry. */
  timeoutMs?: number
  /** True when the command continues after the tool returns. */
  background?: boolean
  expiresAt: string | null
  evidenceRef: string | null
  /** 外部工具（MCP）的调用目标；内置工具为 null。 */
  external?: ExternalApprovalTarget | null
}

export interface ApprovalDecision {
  status: 'approved' | 'denied' | 'timeout' | 'aborted' | 'unavailable'
  reason?: string
}

export interface ApprovalGate {
  request(request: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision> | ApprovalDecision
}

/** 由 Host 侧解析真实审批内容；解析失败必须抛错，不得退化成空请求。 */
export interface ApprovalDescriptor {
  /** toolCallId 由 Pi 事件显式传入，不从 input 里猜（event.input 不含该字段）。 */
  describe(input: unknown, toolName: string, toolCallId: string): ApprovalRequest
}

export interface ToolCallContext {
  toolCallId: string
  signal: AbortSignal | undefined
}

export interface ProposeToolInput {
  path: string
  diff: string
  expiresAt: string
}

export interface ApplyToolInput {
  proposalId: string
  diffHash: string
  preconditionHash: string | null
}

export interface ExecToolInput {
  command: string
  args: readonly string[]
}

export interface CompletionToolInput {
  contractId: string
  summary: string
  evidenceRefs: readonly string[]
}

export type HostToolResult = Record<string, unknown>

/** 所有副作用端点都必须接收 AbortSignal；exec 负责真正取消子进程。 */
export interface HostToolHandlers {
  propose(input: ProposeToolInput, ctx: ToolCallContext): Promise<HostToolResult> | HostToolResult
  apply(input: ApplyToolInput, ctx: ToolCallContext): Promise<HostToolResult> | HostToolResult
  exec(input: ExecToolInput, ctx: ToolCallContext): Promise<HostToolResult> | HostToolResult
  reportCompletion(input: CompletionToolInput, ctx: ToolCallContext): Promise<HostToolResult> | HostToolResult
}

/**
 * 会话上下文提供者：静态前缀固定，动态后缀只在缓存边界之后。
 * 由 context-engine 实现；runtime-pi 不依赖上下文实现，只消费这个面。
 */
export interface HostContextProvider {
  /** 缓存边界之前的完整静态前缀（含工具白名单与 Skills 索引）。 */
  staticPrefix: string
  /** 打开会话时的动态后缀；最后一项通常是代码维护的状态栏。 */
  dynamicSuffix(): readonly string[]
  /** 静态前缀的哈希，供日志/UI 比对缓存命中。 */
  prefixHash?: string
  revisionRef?: string
  /** 每轮完整系统提示词（静态前缀 + 实时动态段）；缺省由 runtime-pi 拼接。 */
  systemPrompt?(): string
}

export interface SemanticEventSink {
  /** ignorable 是写入事件时携带的元数据，列出旧读者可忽略的扩展 payload 字段名。 */
  append(sessionId: string, type: SemanticEventType, payload: HostToolResult, options?: { ignorable?: readonly string[] }): void
}

export interface VerifierVerdict {
  verdict: 'passed' | 'partial' | 'failed'
  retryable: boolean
  repairConditions: readonly string[]
}

export interface VerifierGate {
  verify(context: { runId: string; attempt: number }): Promise<VerifierVerdict> | VerifierVerdict
}

/** Pi 会话把审批/验证/完成事件交回 Host 收敛状态机，避免 Run 永远停在 running。 */
export interface HostStateHooks {
  onApprovalRequested?(toolCallId: string): void
  onApprovalDecided?(toolCallId: string, decision: ApprovalDecision): void
  onVerifierVerdict?(verdict: VerifierVerdict, attempt: number): void
  onChatTurn?(): void
  onChatSettled?(aborted: boolean): void
  /** 每次 assistant 消息结束：累计 token / cost，供预算在运行中判定。 */
  onModelUsage?(usage: { tokens: number; cost: number }): void
  /** 预算是否已耗尽（由 Host 用真实累计用量 + 契约预算判定）。 */
  isBudgetExhausted?(): boolean
  /** 预算耗尽：安全暂停（不是 done），并中断当前模型流。 */
  onBudgetExhausted?(): void
  /** 模型自然停下且未上报完成：task 模式收敛到 awaiting_user；aborted 收敛到 cancelled。 */
  onModelStoppedWithoutCompletion?(aborted: boolean): void
  /** Host 已完成/终止：agent_before_settle 不得再请求 continuation。 */
  isRunSettled?(): boolean
  /** 只有 report_completion 已把 Run 置为 awaiting_verification 时才允许跑 Verifier。 */
  shouldRunVerifier?(): boolean
}

export interface CompactionSettings {
  enabled: boolean
  reserveTokens: number
  keepRecentTokens: number
}

/** Coding 轨迹的模型尝试时间；缺采样字段保持 undefined，不推测。 */
export interface ModelAttemptTiming {
  runId: string
  attemptId: string
  turnIndex: number
  stepIndex: number
  attempt: number
  messageId?: string
  requestStartedAt: string
  responseReceivedAt?: string
  firstContentAt?: string
  endedAt?: string
  status?: 'completed' | 'failed' | 'cancelled'
  stopReason?: string
  durationMs?: number
  responseMs?: number
  ttftMs?: number
  usage?: {
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
    totalTokens: number
    costTotal?: number
  }
}

/** Coding 轨迹的工具调用时间；只记录摘要，不复制参数或结果正文。 */
export interface ToolCallTiming {
  runId: string
  toolCallId: string
  toolName: string
  argsHash: string
  turnIndex: number
  stepIndex: number
  attemptId?: string
  status?: 'completed' | 'failed' | 'cancelled'
  isError?: boolean
  exitCode?: number
  resultBytes?: number
  startedAt?: string
  endedAt?: string
  durationMs?: number
}
