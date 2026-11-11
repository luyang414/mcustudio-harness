import { closeSync, mkdirSync, openSync, unlinkSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { ProposalError } from '@agent-desktop/proposal-store'
import type { Proposal } from '@agent-desktop/proposal-store'
import type { ApprovalServiceOptions, ApplyControls, ApplyOptions, ApplyOutcome, ProposeInput } from './types.js'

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

  private policyMismatch(proposal: Proposal): string | null {
    if (proposal.policyVersionStale) return 'legacy proposal has no verifiable policyVersion; regenerate it'
    const current = this.options.policy.policyVersion
    if (proposal.policyVersion === current) return null
    return `policyVersion changed: proposal=${proposal.policyVersion}, current=${current}`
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
      policyVersion: this.options.policy.policyVersion,
    })
    this.options.events.append(this.sessionId, 'tool.proposed', {
      runId: this.runId,
      proposalId: proposal.proposalId,
      toolName: proposal.toolName,
      diffHash: proposal.diffHash,
    })
    return proposal
  }

  /** 取消判定：信号已中止或 Host 状态不再是 running 都视为取消。 */
  private cancelledReason(options: ApplyOptions): string | null {
    if (options.signal?.aborted === true) return 'run cancelled'
    try {
      options.beforeCommit?.()
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  /** 跨进程 apply 锁：`wx` 原子创建；崩溃残留由 journal.pending() 上报，不自动清理。 */
  private tryLock(proposalId: string): string | null {
    const dir = join(this.options.proposals.root, this.sessionId)
    mkdirSync(dir, { recursive: true })
    const lockPath = join(dir, `apply-${proposalId}.lock`)
    try {
      const fd = openSync(lockPath, 'wx')
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }))
      } finally {
        closeSync(fd)
      }
      return lockPath
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return null
      throw error
    }
  }

  async apply(
    proposalId: string,
    input: { diffHash: string; preconditionHash: string | null },
    options: ApplyOptions = {},
  ): Promise<ApplyOutcome> {
    const lock = this.tryLock(proposalId)
    if (lock === null) {
      const reason = 'another apply is in progress for this proposal'
      this.recordError(proposalId, 'apply-in-progress', reason)
      return { status: 'rejected', code: 'apply-in-progress', reason }
    }
    try {
      return await this.applyLocked(proposalId, input, options)
    } finally {
      try {
        unlinkSync(lock)
      } catch {
        // 锁清理失败不掩盖 apply 结果；残留锁需要人工处置
      }
    }
  }

  private async applyLocked(
    proposalId: string,
    input: { diffHash: string; preconditionHash: string | null },
    options: ApplyOptions = {},
  ): Promise<ApplyOutcome> {
    const proposal = this.options.proposals.get(this.sessionId, proposalId)
    if (!proposal) {
      this.recordError(proposalId, 'proposal-not-found', 'proposal does not exist')
      return { status: 'rejected', code: 'proposal-not-found', reason: 'proposal does not exist' }
    }

    const mismatchAtStart = this.policyMismatch(proposal)
    if (mismatchAtStart !== null) {
      this.options.proposals.reject(this.sessionId, proposalId, input, mismatchAtStart)
      this.recordError(proposalId, 'policy-version-mismatch', mismatchAtStart)
      return { status: 'rejected', code: 'policy-version-mismatch', reason: mismatchAtStart }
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
      // Pi 钩子已完成审批时由真实审批入口记账，这里不再重复写 approval.*。
      const external = this.options.hasExternalApproval?.(proposalId) === true
      if (!external) {
        this.options.events.append(this.sessionId, 'approval.requested', {
          runId: this.runId,
          proposalId,
          timeoutMs: this.timeoutMs,
        })
      }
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
      if (!external) {
        this.options.events.append(this.sessionId, 'approval.decided', {
          runId: this.runId,
          proposalId,
          decision: outcome,
        })
      }
      if (outcome !== 'approved') this.options.channel.cancel?.(proposalId)
      if (outcome !== 'approved') {
        const reason = outcome === 'timeout' ? 'timeout' : outcome === 'denied' ? 'denied' : 'channel-error'
        this.recordError(proposalId, `approval-${reason}`, `approval ${reason}`)
        return { status: 'denied', reason }
      }
    }

    // 审批期间状态与策略都可能变化：先校验版本，再按最新哈希/过期时间重校验。
    const mismatchAfterApproval = this.policyMismatch(proposal)
    if (mismatchAfterApproval !== null) {
      this.options.proposals.reject(this.sessionId, proposalId, input, mismatchAfterApproval)
      this.recordError(proposalId, 'policy-version-mismatch', mismatchAfterApproval)
      return { status: 'rejected', code: 'policy-version-mismatch', reason: mismatchAfterApproval }
    }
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

    // 审批期间可能已被取消：进入副作用前最后复查一次。
    const cancelledBeforeApply = this.cancelledReason(options)
    if (cancelledBeforeApply !== null) {
      this.options.proposals.reject(this.sessionId, proposalId, input, cancelledBeforeApply)
      this.recordError(proposalId, 'apply-cancelled', cancelledBeforeApply)
      return { status: 'rejected', code: 'cancelled', reason: cancelledBeforeApply }
    }

    // 两阶段：先执行真实副作用，再记账；执行失败时 Proposal 保持 pending，可重试。
    let rollback: (() => void) | undefined
    if (this.options.onApply) {
      this.options.journal?.record(this.sessionId, proposalId, 'intent')
      const guard = (): void => {
        if (options.signal?.aborted === true) throw new Error('run cancelled before commit')
        options.beforeCommit?.()
      }
      const controls: ApplyControls = {
        beforeCommit: guard,
        setRollback: (fn) => { rollback = fn },
      }
      try {
        await this.options.onApply(proposal, controls)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const cancelled = (error as { code?: unknown } | undefined)?.code === 'cancelled'
        this.options.journal?.record(this.sessionId, proposalId, 'aborted', message)
        if (cancelled) {
          this.options.proposals.reject(this.sessionId, proposalId, input, message)
          this.recordError(proposalId, 'apply-cancelled', message)
          return { status: 'rejected', code: 'cancelled', reason: message }
        }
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
        // 副作用已落地但记账失败：先回滚，避免“文件已改、Proposal 未生效”的半状态。
        if (rollback !== undefined) {
          try {
            rollback()
            this.options.journal?.record(this.sessionId, proposalId, 'aborted', `rolled back: ${error.message}`)
            this.recordError(proposalId, 'apply-rolled-back', error.message)
            return { status: 'rejected', code: 'apply-rolled-back', reason: error.message }
          } catch (rollbackError) {
            const reason = rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
            this.options.journal?.record(this.sessionId, proposalId, 'aborted', `rollback failed: ${reason}`)
            this.recordError(proposalId, 'rollback-failed', reason)
            return { status: 'rejected', code: 'rollback-failed', reason }
          }
        }
        this.options.journal?.record(this.sessionId, proposalId, 'aborted', error.message)
        this.recordError(proposalId, error.code, error.message)
        return { status: 'rejected', code: 'apply-record-failed', reason: error.message }
      }
      throw error
    }
  }
}
