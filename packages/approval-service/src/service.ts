import { ProposalError } from '@agent-desktop/proposal-store'
import type { Proposal } from '@agent-desktop/proposal-store'
import type { ApprovalServiceOptions, ApplyOutcome, ProposeInput } from './types.js'

async function withTimeout(
  task: Promise<'approved' | 'denied'>,
  timeoutMs: number,
): Promise<'approved' | 'denied' | 'timeout'> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<'timeout'>((done) => {
    timer = setTimeout(() => done('timeout'), timeoutMs)
  })
  try {
    return await Promise.race([task, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * propose -> policy -> approval -> apply -> 事件 的唯一入口。
 * 审批只发生在真正执行前；审批通过后 payload 变化由 ProposalStore 哈希重校验拦截。
 */
export class ApprovalService {
  private readonly sessionId: string
  private readonly runId: string
  private readonly timeoutMs: number

  constructor(private readonly options: ApprovalServiceOptions) {
    if (!options.sessionId.trim()) throw new Error('sessionId is required')
    if (!options.runId.trim()) throw new Error('runId is required')
    this.sessionId = options.sessionId
    this.runId = options.runId
    this.timeoutMs = options.timeoutMs ?? 60_000
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) throw new Error('timeoutMs must be positive')
  }

  private pathsOf(proposal: Proposal): readonly string[] {
    return proposal.precondition.kind === 'files' ? proposal.precondition.files.map((file) => file.path) : []
  }

  private recordError(proposalId: string | null, code: string, message: string): void {
    this.options.events.append(this.sessionId, 'error', {
      runId: this.runId,
      proposalId,
      code,
      message,
    })
  }

  /** propose_* 零副作用：不审批，只落 Proposal 与 tool.proposed。 */
  propose(input: ProposeInput): Proposal {
    const decision = this.options.policy.decide({ toolName: input.toolName })
    if (decision.action === 'deny') {
      this.recordError(null, 'policy-denied', decision.reason)
      throw new Error(`propose denied by policy: ${decision.reason}`)
    }
    const proposal = this.options.proposals.create({
      sessionId: this.sessionId,
      toolName: input.toolName,
      diff: input.diff,
      precondition: input.precondition,
      expiresAt: input.expiresAt,
    })
    this.options.events.append(this.sessionId, 'tool.proposed', {
      runId: this.runId,
      proposalId: proposal.proposalId,
      toolName: proposal.toolName,
      diffHash: proposal.diffHash,
    })
    return proposal
  }

  async apply(
    proposalId: string,
    input: { diffHash: string; preconditionHash: string | null },
  ): Promise<ApplyOutcome> {
    const proposal = this.options.proposals.get(this.sessionId, proposalId)
    if (!proposal) {
      this.recordError(proposalId, 'proposal-not-found', 'proposal does not exist')
      return { status: 'rejected', code: 'proposal-not-found', reason: 'proposal does not exist' }
    }

    try {
      this.options.proposals.prepare(this.sessionId, proposalId, input)
    } catch (error) {
      if (error instanceof ProposalError) {
        this.options.proposals.reject(this.sessionId, proposalId, input, error.message)
        this.recordError(proposalId, error.code, error.message)
        return { status: 'rejected', code: error.code, reason: error.message }
      }
      throw error
    }

    const kind = this.options.registry.kindOf(proposal.toolName)
    if (kind !== 'apply' && kind !== 'exec') {
      this.recordError(proposalId, 'tool-kind-denied', `tool kind ${kind} cannot execute side effects`)
      return { status: 'rejected', code: 'tool-kind-denied', reason: `tool kind ${kind} cannot execute side effects` }
    }

    const decision = this.options.policy.decide({ toolName: proposal.toolName, paths: this.pathsOf(proposal) })
    if (decision.action === 'deny') {
      this.recordError(proposalId, decision.rule, decision.reason)
      return { status: 'rejected', code: decision.rule, reason: decision.reason }
    }

    if (decision.action === 'require_approval') {
      this.options.events.append(this.sessionId, 'approval.requested', {
        runId: this.runId,
        proposalId,
        timeoutMs: this.timeoutMs,
      })
      let outcome: 'approved' | 'denied' | 'timeout' | 'channel-error'
      try {
        outcome = await withTimeout(
          this.options.channel.ask({
            proposalId,
            toolName: proposal.toolName,
            diff: proposal.diff,
            diffHash: proposal.diffHash,
            paths: this.pathsOf(proposal),
            expiresAt: proposal.expiresAt,
          }),
          this.timeoutMs,
        )
      } catch {
        outcome = 'channel-error'
      }
      this.options.events.append(this.sessionId, 'approval.decided', {
        runId: this.runId,
        proposalId,
        decision: outcome,
      })
      if (outcome !== 'approved') {
        const reason = outcome === 'timeout' ? 'timeout' : outcome === 'denied' ? 'denied' : 'channel-error'
        this.recordError(proposalId, `approval-${reason}`, `approval ${reason}`)
        return { status: 'denied', reason }
      }
    }

    // 审批期间状态可能变化：执行前必须按最新哈希/过期时间重校验一次。
    try {
      this.options.proposals.prepare(this.sessionId, proposalId, input)
    } catch (error) {
      if (error instanceof ProposalError) {
        this.options.journal?.record(this.sessionId, proposalId, 'aborted', error.message)
        this.options.proposals.reject(this.sessionId, proposalId, input, error.message)
        this.recordError(proposalId, 'apply-record-failed', error.message)
        return { status: 'rejected', code: 'apply-record-failed', reason: error.message }
      }
      throw error
    }

    // 两阶段：先执行真实副作用，再记账；执行失败时 Proposal 保持 pending，可重试。
    if (this.options.onApply) {
      this.options.journal?.record(this.sessionId, proposalId, 'intent')
      try {
        await this.options.onApply(proposal)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.options.journal?.record(this.sessionId, proposalId, 'aborted', message)
        this.recordError(proposalId, 'apply-failed', message)
        return { status: 'rejected', code: 'apply-failed', reason: message }
      }
    }

    try {
      const applied = this.options.proposals.apply(this.sessionId, proposalId, input)
      if (this.options.onApply) this.options.journal?.record(this.sessionId, proposalId, 'committed')
      this.options.events.append(this.sessionId, 'tool.dispatched', {
        runId: this.runId,
        proposalId,
        toolName: proposal.toolName,
      })
      this.options.events.append(this.sessionId, 'tool.completed', {
        runId: this.runId,
        proposalId,
        status: applied.decision,
      })
      return { status: 'applied', decisionAt: applied.at }
    } catch (error) {
      if (error instanceof ProposalError) {
        this.options.journal?.record(this.sessionId, proposalId, 'aborted', error.message)
        this.recordError(proposalId, error.code, error.message)
        return { status: 'rejected', code: 'apply-record-failed', reason: error.message }
      }
      throw error
    }
  }
}
