import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { defaultToolRegistry } from '@agent-desktop/tool-registry'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import { nonePrecondition, ProposalStore } from '@agent-desktop/proposal-store'
import { ApplyJournal, ApprovalService, type ApprovalChannel } from '../src/index.ts'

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

const approve: ApprovalChannel = { ask: async () => 'approved' }

function setup(onApply?: () => void) {
  const workspace = temp('mcu-ws-')
  const journal = new ApplyJournal(temp('mcu-journal-'))
  const service = new ApprovalService({
    sessionId: 's1',
    runId: 'run-1',
    proposals: ProposalStore.open(temp('mcu-prop-')),
    policy: new PolicyEngine(defaultToolRegistry(), { workspaceRoot: workspace }),
    events: SemanticEventStore.open(temp('mcu-evt-')),
    channel: approve,
    registry: defaultToolRegistry(),
    timeoutMs: 1000,
    journal,
    ...(onApply ? { onApply } : {}),
  })
  const proposal = service.propose({
    toolName: 'apply_edit',
    diff: '+x',
    precondition: nonePrecondition(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  })
  return { service, journal, proposal }
}

describe('执行补偿日志', () => {
  it.each(['..', '.'])('%s sessionId 被拒绝且不在 root 之外落盘', (sessionId) => {
    const parent = temp('mcu-journal-parent-')
    const journal = new ApplyJournal(join(parent, 'journal'))
    expect(() => journal.record(sessionId, 'p1', 'intent')).toThrow(/invalid sessionId/)
    expect(existsSync(join(parent, 'apply-journal.jsonl'))).toBe(false)
  })

  it('路径穿越 sessionId 在 mkdir 之前被拒，不在根外创建目录', () => {
    const parent = temp('mcu-journal-parent-')
    const journal = new ApplyJournal(join(parent, 'journal'))
    const escaped = join(dirname(parent), 'mcu-journal-escaped-dir')
    expect(() => journal.record('../mcu-journal-escaped-dir', 'p1', 'intent')).toThrow(/invalid sessionId/)
    expect(existsSync(escaped)).toBe(false)
  })

  it('junction 会话目录拒绝写入，不把日志落到根外', () => {
    const root = temp('mcu-journal-')
    const outside = temp('mcu-journal-out-')
    symlinkSync(outside, join(root, 's1'), 'junction')
    const journal = new ApplyJournal(root)
    expect(() => journal.record('s1', 'p1', 'intent')).toThrow(/escapes journal root/)
    expect(existsSync(join(outside, 'apply-journal.jsonl'))).toBe(false)
  })

  it('intent 未收尾即为 pending（崩溃残留，禁止自动重试）', () => {
    const journal = new ApplyJournal(temp('mcu-journal-'))
    journal.record('s1', 'p1', 'intent')
    expect(journal.pending('s1')).toEqual(['p1'])
    journal.record('s1', 'p1', 'committed')
    expect(journal.pending('s1')).toEqual([])
  })

  it('执行失败写 aborted，幂等收尾', () => {
    const journal = new ApplyJournal(temp('mcu-journal-'))
    journal.record('s1', 'p1', 'intent')
    journal.record('s1', 'p1', 'aborted', 'stale')
    expect(journal.pending('s1')).toEqual([])
    expect(journal.entries('s1')).toHaveLength(2)
  })

  it('成功链路：intent -> committed，无残留', async () => {
    const { service, journal, proposal } = setup(() => {})
    await service.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(journal.entries('s1').map((entry) => entry.phase)).toEqual(['intent', 'committed'])
    expect(journal.pending('s1')).toEqual([])
  })

  it('执行抛错：intent -> aborted，无残留', async () => {
    const { service, journal, proposal } = setup(() => {
      throw new Error('boom')
    })
    const outcome = await service.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome).toMatchObject({ status: 'rejected', code: 'apply-failed' })
    expect(journal.entries('s1').map((entry) => entry.phase)).toEqual(['intent', 'aborted'])
    expect(journal.pending('s1')).toEqual([])
  })
})
