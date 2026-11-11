import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { defaultToolRegistry } from '@agent-desktop/tool-registry'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import { filePrecondition, nonePrecondition, ProposalError, ProposalStore } from '@agent-desktop/proposal-store'
import { ApprovalService, type ApprovalChannel } from '../src/index.ts'

const roots: string[] = []

function temp(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主沙箱可能拦截删除
    }
  }
})

function harness(channel: ApprovalChannel, timeoutMs = 5000, onApply?: (proposal: import('@agent-desktop/proposal-store').Proposal) => void) {
  const workspace = temp('mcu-ws-')
  const proposals = ProposalStore.open(temp('mcu-prop-'))
  const events = SemanticEventStore.open(temp('mcu-evt-'))
  const policy = new PolicyEngine(defaultToolRegistry(), { workspaceRoot: workspace })
  const service = new ApprovalService({
    sessionId: 's1',
    runId: 'run-1',
    proposals,
    policy,
    events,
    channel,
    registry: defaultToolRegistry(),
    timeoutMs,
    ...(onApply ? { onApply } : {}),
  })
  return { workspace, proposals, events, service }
}

const autoApprove: ApprovalChannel = { ask: async () => 'approved' }
const autoDeny: ApprovalChannel = { ask: async () => 'denied' }

describe('ApprovalService: propose 不审批', () => {
  it('propose 只落 Proposal 与 tool.proposed，不产生 approval 事件', () => {
    const { service, events } = harness(autoDeny)
    const proposal = service.propose({
      toolName: 'propose_edit',
      diff: '+x',
      precondition: nonePrecondition(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    const types = events.read('s1').map((event) => event.type)
    expect(types).toEqual(['tool.proposed'])
    expect(proposal.proposalId).toHaveLength(32)
    expect(events.verify('s1').ok).toBe(true)
  })
})

describe('ApprovalService: 审批闭环', () => {
  it('批准 -> apply 成功并落完整事件链', async () => {
    const { service, events, proposals } = harness(autoApprove)
    const proposal = service.propose({
      toolName: 'apply_edit',
      diff: '+x',
      precondition: nonePrecondition(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    const outcome = await service.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome.status).toBe('applied')
    expect(proposals.isApplied('s1', proposal.proposalId)).toBe(true)
    expect(events.read('s1').map((event) => event.type)).toEqual([
      'tool.proposed',
      'approval.requested',
      'approval.decided',
      'tool.dispatched',
      'tool.completed',
    ])
    expect(events.read('s1').find((event) => event.type === 'approval.decided')?.payload).toMatchObject({
      decision: 'approved',
    })
    expect(events.verify('s1').ok).toBe(true)
  })

  it('拒绝 -> 不执行，留 approval.decided 与 error', async () => {
    const { service, events, proposals } = harness(autoDeny)
    const proposal = service.propose({
      toolName: 'apply_edit',
      diff: '+x',
      precondition: nonePrecondition(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    const outcome = await service.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome).toEqual({ status: 'denied', reason: 'denied' })
    expect(proposals.isApplied('s1', proposal.proposalId)).toBe(false)
    expect(events.read('s1').map((event) => event.type)).toContain('error')
  })

  it('超时 -> 拒绝（fail-closed）', async () => {
    const { service, events } = harness({ ask: () => new Promise<'approved'>(() => {}) }, 30)
    const proposal = service.propose({
      toolName: 'apply_edit',
      diff: '+x',
      precondition: nonePrecondition(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    const outcome = await service.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome).toEqual({ status: 'denied', reason: 'timeout' })
    expect(events.read('s1').find((event) => event.type === 'approval.decided')?.payload).toMatchObject({
      decision: 'timeout',
    })
  })

  it('审批通道抛错 -> channel-error', async () => {
    const { service } = harness({
      ask: async () => {
        throw new Error('UI closed')
      },
    })
    const proposal = service.propose({
      toolName: 'apply_edit',
      diff: '+x',
      precondition: nonePrecondition(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    const outcome = await service.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome).toEqual({ status: 'denied', reason: 'channel-error' })
  })
})

describe('ApprovalService: 审批后篡改与策略', () => {
  it('审批前传入错误 diffHash -> prepare 拒绝，不落 tool.completed', async () => {
    const { service, events, proposals } = harness(autoApprove)
    const proposal = service.propose({
      toolName: 'apply_edit',
      diff: '+x',
      precondition: nonePrecondition(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    const outcome = await service.apply(proposal.proposalId, {
      diffHash: 'tampered',
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome).toMatchObject({ status: 'rejected', code: 'diff-mismatch' })
    expect(proposals.isApplied('s1', proposal.proposalId)).toBe(false)
    expect(events.read('s1').map((event) => event.type)).not.toContain('tool.completed')
  })

  it('敏感路径提案在执行前被策略拒绝，不进入审批', async () => {
    const { service, events, workspace } = harness(autoApprove)
    writeFileSync(join(workspace, '.env'), 'KEY=1', 'utf8')
    const proposal = service.propose({
      toolName: 'apply_edit',
      diff: '+x',
      precondition: filePrecondition(workspace, [join(workspace, '.env')]),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    const outcome = await service.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome).toMatchObject({ status: 'rejected', code: 'denied-path' })
    expect(events.read('s1').map((event) => event.type)).not.toContain('approval.requested')
  })

  it('onApply 抛错 -> apply-failed，且不落 tool.completed', async () => {
    const { service, events } = harness(autoApprove, 5000, () => {
      throw new Error('disk full')
    })
    const proposal = service.propose({
      toolName: 'apply_edit',
      diff: '+x',
      precondition: nonePrecondition(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    const outcome = await service.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome).toMatchObject({ status: 'rejected', code: 'apply-failed' })
    expect(events.read('s1').map((event) => event.type)).not.toContain('tool.completed')
  })

  it('执行失败后 Proposal 仍 pending，可重试成功', async () => {
    let attempts = 0
    const { service, proposals, events } = harness(autoApprove, 5000, () => {
      attempts += 1
      if (attempts === 1) throw new Error('transient disk error')
    })
    const proposal = service.propose({
      toolName: 'apply_edit',
      diff: '+x',
      precondition: nonePrecondition(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    const input = { diffHash: proposal.diffHash, preconditionHash: proposal.preconditionHash }
    const first = await service.apply(proposal.proposalId, input)
    expect(first).toMatchObject({ status: 'rejected', code: 'apply-failed' })
    expect(proposals.isApplied('s1', proposal.proposalId)).toBe(false)

    const second = await service.apply(proposal.proposalId, input)
    expect(second.status).toBe('applied')
    expect(proposals.isApplied('s1', proposal.proposalId)).toBe(true)
    expect(events.read('s1').filter((event) => event.type === 'tool.completed')).toHaveLength(1)
  })

  it('B1：审批期间 mutate diffHash -> 执行前重校验拦截，onApply 不被调用', async () => {
    let applied = 0
    const input = { diffHash: '', preconditionHash: null as string | null }
    const channel: ApprovalChannel = {
      ask: async () => {
        input.diffHash = 'tampered-after-approval'
        return 'approved'
      },
    }
    const { service } = harness(channel, 5000, () => {
      applied += 1
    })
    const proposal = service.propose({
      toolName: 'apply_edit',
      diff: '+x',
      precondition: nonePrecondition(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    input.diffHash = proposal.diffHash
    input.preconditionHash = proposal.preconditionHash
    const outcome = await service.apply(proposal.proposalId, input)
    expect(outcome).toMatchObject({ status: 'rejected', code: 'apply-record-failed' })
    expect(applied).toBe(0)
  })

  it('B8：propose_edit 伪装后 apply -> tool-kind-denied，不审批不执行', async () => {
    let applied = 0
    const { service, events } = harness(autoApprove, 5000, () => {
      applied += 1
    })
    const proposal = service.propose({
      toolName: 'propose_edit',
      diff: '+x',
      precondition: nonePrecondition(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    const outcome = await service.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome).toMatchObject({ status: 'rejected', code: 'tool-kind-denied' })
    expect(applied).toBe(0)
    expect(events.read('s1').map((event) => event.type)).not.toContain('approval.requested')
  })

  it('不存在的提案 -> rejected', async () => {
    const { service } = harness(autoApprove)
    expect(await service.apply('missing', { diffHash: 'x', preconditionHash: null })).toMatchObject({
      status: 'rejected',
      code: 'proposal-not-found',
    })
  })
})

describe('ApprovalService: apply 并发保护', () => {
  it('同一 Proposal 并发 apply：只执行一次副作用，另一次返回 apply-in-progress', async () => {
    let release: ((value: 'approved') => void) | undefined
    const deferred: ApprovalChannel = {
      ask: () => new Promise((resolve) => { release = resolve }),
    }
    let applied = 0
    const { service } = harness(deferred, 5000, () => { applied += 1 })
    const proposal = service.propose({
      toolName: 'apply_edit',
      diff: '+x',
      precondition: nonePrecondition(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    const input = { diffHash: proposal.diffHash, preconditionHash: proposal.preconditionHash }
    const first = service.apply(proposal.proposalId, input)
    const second = await service.apply(proposal.proposalId, input)
    expect(second).toMatchObject({ status: 'rejected', code: 'apply-in-progress' })
    release?.('approved')
    expect((await first).status).toBe('applied')
    expect(applied).toBe(1)
  })
})

describe('ApprovalService: 记账失败回滚', () => {
  it('副作用已落地但 Proposal 记账失败：回滚原文件并返回 apply-rolled-back', async () => {
    const workspace = temp('mcu-ws-rollback-')
    const file = join(workspace, 'main.c')
    writeFileSync(file, 'before', 'utf8')
    const proposals = ProposalStore.open(temp('mcu-prop-rollback-'))
    const events = SemanticEventStore.open(temp('mcu-evt-rollback-'))
    const policy = new PolicyEngine(defaultToolRegistry(), { workspaceRoot: workspace })
    const service = new ApprovalService({
      sessionId: 's1',
      runId: 'run-1',
      proposals,
      policy,
      events,
      channel: autoApprove,
      registry: defaultToolRegistry(),
      timeoutMs: 5000,
      onApply: (_proposal, controls) => {
        writeFileSync(file, 'after', 'utf8')
        controls.setRollback(() => writeFileSync(file, 'before', 'utf8'))
      },
    })
    const proposal = service.propose({
      toolName: 'apply_edit',
      diff: '+x',
      precondition: filePrecondition(workspace, [file]),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    const applyMock = vi.spyOn(proposals, 'apply').mockImplementation(() => {
      throw new ProposalError('corrupt', 'simulated index failure')
    })
    try {
      const outcome = await service.apply(proposal.proposalId, {
        diffHash: proposal.diffHash,
        preconditionHash: proposal.preconditionHash,
      })
      expect(outcome).toMatchObject({ status: 'rejected', code: 'apply-rolled-back' })
      expect(readFileSync(file, 'utf8')).toBe('before')
    } finally {
      applyMock.mockRestore()
    }
  })
})
