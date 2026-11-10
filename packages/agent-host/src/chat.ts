import { recordRunState, type SemanticEventStore } from '@agent-desktop/event-store'
import { READ_ONLY_TOOL_NAMES, type SessionMode } from '@agent-desktop/tool-registry'

/**
 * chat 模式轻量完成判据（基线 §4.2a）：仅为 Session 配置字段，不新增模块/服务。
 * successContract 为空、不进 Verifier、不强制 report_completion、不下发 awaiting_user。
 */
export interface ChatCompletionPolicy {
  maxTurns: number
  idleTimeoutMs: number
  /** 只读工具白名单；出现 apply_* / exec_command 等写工具即拒绝创建。 */
  toolAllowlist: readonly string[]
}

const READ_ONLY: ReadonlySet<string> = new Set<string>(READ_ONLY_TOOL_NAMES)

export const DEFAULT_CHAT_POLICY: ChatCompletionPolicy = {
  maxTurns: 20,
  idleTimeoutMs: 300_000,
  toolAllowlist: READ_ONLY_TOOL_NAMES,
}

export type ChatSettleReason = 'model-finished' | 'max-turns' | 'idle-timeout' | 'cancelled'
export type ChatTerminalState = 'done' | 'cancelled' | 'failed'

export class ChatPolicyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ChatPolicyError'
  }
}

export interface ChatRunOptions {
  sessionId: string
  runId: string
  events: SemanticEventStore
  policy?: ChatCompletionPolicy
  now?: () => number
}

/**
 * chat Run 控制器：轮次/空闲预算、只读工具守卫、轻量完成（正常结束即 done）。
 * 不产生 verifier.* 事件，模式在创建时固定，运行中不可由模型切换。
 */
export class ChatRunController {
  readonly mode: SessionMode = 'chat'
  readonly policy: ChatCompletionPolicy
  private readonly clock: () => number
  private readonly events: SemanticEventStore
  private readonly sessionId: string
  private readonly runId: string
  private turnsUsed = 0
  private lastActivity: number
  private outcome: ChatTerminalState | undefined

  constructor(options: ChatRunOptions) {
    const policy = options.policy ?? DEFAULT_CHAT_POLICY
    if (!Number.isInteger(policy.maxTurns) || policy.maxTurns <= 0) {
      throw new ChatPolicyError('maxTurns must be a positive integer')
    }
    if (!Number.isFinite(policy.idleTimeoutMs) || policy.idleTimeoutMs <= 0) {
      throw new ChatPolicyError('idleTimeoutMs must be a positive finite number')
    }
    if (policy.toolAllowlist.length === 0) throw new ChatPolicyError('toolAllowlist must not be empty')
    for (const name of policy.toolAllowlist) {
      if (!READ_ONLY.has(name)) throw new ChatPolicyError(`chat toolAllowlist contains non-read-only tool: ${name}`)
    }
    this.policy = Object.freeze({ ...policy, toolAllowlist: Object.freeze([...policy.toolAllowlist]) })
    this.clock = options.now ?? Date.now
    this.events = options.events
    this.sessionId = options.sessionId
    this.runId = options.runId
    this.lastActivity = this.clock()
    // run.started 只由真实 Pi 会话的 agent_start 桥接写入，避免 chat 出现两条启动事件。
  }

  get turns(): number {
    return this.turnsUsed
  }

  get state(): 'running' | ChatTerminalState {
    return this.outcome ?? 'running'
  }

  /** 模型切换模式一律拒绝；模式由创建 Session 时确定。 */
  assertMode(requested: SessionMode): void {
    if (requested !== this.mode) {
      throw new ChatPolicyError(`session mode is immutable: ${this.mode} cannot become ${requested}`)
    }
  }

  assertToolAllowed(toolName: string): void {
    if (!this.policy.toolAllowlist.includes(toolName)) {
      throw new ChatPolicyError(`chat mode forbids tool ${toolName}`)
    }
  }

  /** 每轮模型响应记一次；预算耗尽时拒绝继续，不下发 awaiting_user。 */
  recordTurn(): void {
    if (this.outcome !== undefined) throw new ChatPolicyError('chat run already settled')
    if (this.turnsUsed >= this.policy.maxTurns) {
      throw new ChatPolicyError(`maxTurns exhausted: ${this.policy.maxTurns}`)
    }
    if (this.isIdleExpired()) throw new ChatPolicyError('idle timeout exceeded')
    this.turnsUsed += 1
    this.lastActivity = this.clock()
  }

  isIdleExpired(): boolean {
    return this.clock() - this.lastActivity >= this.policy.idleTimeoutMs
  }

  /** 轻量完成：模型正常结束即 done，不进 Verifier；取消/预算耗尽不得记成成功。 */
  settle(reason: ChatSettleReason = 'model-finished'): ChatTerminalState {
    if (this.outcome !== undefined) throw new ChatPolicyError('chat run already settled')
    const to: ChatTerminalState =
      reason === 'model-finished' ? 'done' : reason === 'cancelled' ? 'cancelled' : 'failed'
    this.outcome = to
    recordRunState(this.events, this.sessionId, {
      runId: this.runId,
      from: 'running',
      to,
      ...(reason === 'model-finished' ? {} : { reason }),
    })
    return to
  }
}
