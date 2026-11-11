import {
  ApprovalService,
  type ApplyJournal,
  type ApplyOutcome,
  type ApprovalChannel,
  type ProposeInput,
} from '@agent-desktop/approval-service'
import { recordRunState, SemanticEventStore } from '@agent-desktop/event-store'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import type { Proposal, ProposalStore } from '@agent-desktop/proposal-store'
import { ToolRegistry } from '@agent-desktop/tool-registry'
import {
  isTerminal,
  transition,
  verifyContract,
  type RunState,
  type SuccessContract,
  type VerificationContext,
  type VerificationResult,
} from '@agent-desktop/verifier'

export interface AgentHostOptions {
  workspaceRoot: string
  sessionId: string
  runId: string
  events: SemanticEventStore
  proposals: ProposalStore
  policy: PolicyEngine
  registry: ToolRegistry
  channel: ApprovalChannel
  journal?: ApplyJournal
  onApply?: (proposal: Proposal, controls: {
    beforeCommit: () => void
    setRollback: (rollback: (() => void) | undefined) => void
  }) => void | Promise<void>
  timeoutMs?: number
  humanGate?: boolean
  /** 已由 Pi 审批钩子记账的 Proposal；ApprovalService 不再重复写 approval.*。 */
  hasExternalApproval?: (proposalId: string) => boolean
}


export interface RecordedVerdict {
  verdict: 'passed' | 'partial' | 'failed'
  attempt: number
}

/** S1 Host：组合审批、执行、Verifier 与完成状态机；只暴露最小面。 */
export class AgentHost {
  private state: RunState = 'running'
  private lastVerdict: RecordedVerdict | undefined
  private readonly service: ApprovalService

  constructor(private readonly options: AgentHostOptions) {
    this.service = new ApprovalService({
      sessionId: options.sessionId,
      runId: options.runId,
      proposals: options.proposals,
      policy: options.policy,
      events: options.events,
      channel: options.channel,
      registry: options.registry,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.journal === undefined ? {} : { journal: options.journal }),
      ...(options.hasExternalApproval === undefined ? {} : { hasExternalApproval: options.hasExternalApproval }),
      ...(options.onApply === undefined ? {} : { onApply: options.onApply }),
    })
  }

  get currentState(): RunState {
    return this.state
  }

  propose(input: ProposeInput): ReturnType<ApprovalService['propose']> {
    return this.service.propose(input)
  }

  apply(
    proposalId: string,
    input: { diffHash: string; preconditionHash: string | null },
    options: { signal?: AbortSignal } = {},
  ): Promise<ApplyOutcome> {
    return this.service.apply(proposalId, input, {
      ...options,
      // 提交点再查一次 L0 状态：审批/排队期间 Run 可能已被取消或进入终态。
      beforeCommit: () => {
        if (this.state !== 'running') throw new Error(`run is not active: ${this.state}`)
      },
    })
  }

  private move(event: Parameters<typeof transition>[1]): void {
    const next = transition(this.state, event)
    const from = this.state
    this.state = next
    recordRunState(this.options.events, this.options.sessionId, { runId: this.options.runId, from, to: next })
  }

  /**
   * Pi 链路的 report_completion：只置 awaiting_verification，绝不直接 done。
   * Verifier 由 agent_before_settle 唯一执行，结论经 settleVerification 回灌 L0。
   */
  reportCompletion(): RunState {
    if (this.state !== 'running') throw new Error(`report_completion requires running, current: ${this.state}`)
    this.move({ type: 'completion_reported' })
    return this.state
  }

  /**
   * agent_before_settle 的 Verifier 结论回灌 L0：
   * passed / partial / failed / 预算耗尽全部经状态机迁移，不越权改完成态。
   * 只有 awaiting_verification（即已上报完成）才能进入这里。
   */
  settleVerification(
    verdict: { verdict: VerificationResult['verdict']; retryable: boolean; repairConditions?: readonly string[] },
    attempt: number,
  ): RunState {
    this.lastVerdict = { verdict: verdict.verdict, attempt }
    if (this.state !== 'awaiting_verification') return this.state
    const result: VerificationResult = {
      verdict: verdict.verdict,
      retryable: verdict.retryable,
      itemResults: [],
      unmetItems: [],
      unmetOptional: [],
      budgetExhausted: false,
      evaluatedAt: Date.now(),
    }
    const humanGate = this.options.humanGate === true
    this.move({ type: 'verification_completed', result, ...(humanGate ? { humanGate: true } : {}) })
    return this.state
  }

  /** S1 同步适配入口（非 Pi 会话链路）：一步完成上报 + 验证。组合根不使用。 */
  complete(contract: SuccessContract, ctx: VerificationContext): { verification: VerificationResult; state: RunState } {
    if (this.state !== 'running') throw new Error(`complete requires running, current: ${this.state}`)
    this.move({ type: 'completion_reported' })
    const verification = verifyContract(contract, ctx)
    const humanGate = contract.humanGate === true || this.options.humanGate === true
    this.options.events.append(this.options.sessionId, 'verifier.completed', {
      runId: this.options.runId,
      verdict: verification.verdict,
      unmetItems: verification.unmetItems,
      retryable: verification.retryable,
    })
    this.move({ type: 'verification_completed', result: verification, ...(humanGate ? { humanGate: true } : {}) })
    return { verification, state: this.state }
  }

  /** 最近一次 agent_before_settle 的 Verifier 结论（供审计；不越权改完成状态）。 */
  get verdict(): RecordedVerdict | undefined {
    return this.lastVerdict
  }

  /** 模型自然停下且未上报完成：running -> awaiting_user，不判成功也不被启动扫描误判。 */
  modelStopped(): RunState {
    if (this.state === 'running') this.move({ type: 'model_stopped' })
    return this.state
  }

  /** 审批挂起：running -> awaiting_approval；状态机拒绝非法迁移。 */
  approvalRequested(): RunState {
    this.move({ type: 'approval_requested' })
    return this.state
  }

  /** 审批决策：批准回 running，拒绝/超时收敛为 cancelled（保留现场，不静默继续）。 */
  approvalDecided(approved: boolean): RunState {
    this.move({ type: 'approval_decided', approved })
    return this.state
  }

  human(decision: 'approved' | 'rejected', reason?: string): RunState {
    this.move(decision === 'approved' ? { type: 'human_approved' } : { type: 'human_rejected', ...(reason ? { reason } : {}) })
    return this.state
  }

  cancel(): RunState {
    if (!isTerminal(this.state)) this.move({ type: 'cancelled' })
    return this.state
  }

  /** 崩溃残留：intent 未收尾的 Proposal，需人工处置（禁止自动重试）。 */
  recover(): { pending: string[] } {
    return { pending: this.options.journal?.pending(this.options.sessionId) ?? [] }
  }

  decisions(proposalId?: string): ReturnType<ProposalStore['decisions']> {
    return this.options.proposals.decisions(this.options.sessionId, proposalId)
  }
}
