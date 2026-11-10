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
  onApply?: (proposal: Proposal) => void | Promise<void>
  timeoutMs?: number
  humanGate?: boolean
}


/** S1 Host：组合审批、执行、Verifier 与完成状态机；只暴露最小面。 */
export class AgentHost {
  private state: RunState = 'running'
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
      ...(options.onApply === undefined ? {} : { onApply: options.onApply }),
    })
  }

  get currentState(): RunState {
    return this.state
  }

  propose(input: ProposeInput): ReturnType<ApprovalService['propose']> {
    return this.service.propose(input)
  }

  apply(proposalId: string, input: { diffHash: string; preconditionHash: string | null }): Promise<ApplyOutcome> {
    return this.service.apply(proposalId, input)
  }

  private move(event: Parameters<typeof transition>[1]): void {
    const next = transition(this.state, event)
    const from = this.state
    this.state = next
    recordRunState(this.options.events, this.options.sessionId, { runId: this.options.runId, from, to: next })
  }

  /** 上报完成 -> Verifier -> 状态机；report_completion 永不直接 done。 */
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
