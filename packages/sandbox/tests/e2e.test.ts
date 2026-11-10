import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ApprovalService } from '@agent-desktop/approval-service'
import { recordRunState, replaySession, SemanticEventStore } from '@agent-desktop/event-store'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import { filePrecondition, ProposalStore } from '@agent-desktop/proposal-store'
import { defaultToolRegistry } from '@agent-desktop/tool-registry'
import { transition, verifyContract, type RunState, type VerificationContext } from '@agent-desktop/verifier'
import { FileExecutor } from '../src/index.ts'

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

const DIFF = '--- a/src/main.c\n+++ b/src/main.c\n@@ -1,3 +1,3 @@\n void main(void) {\n-  delay(100);\n+  delay_ms(100);\n }\n'

function setup(decision: 'approved' | 'denied' = 'approved') {
  const workspace = temp('mcu-ws-')
  mkdirSync(join(workspace, 'src'), { recursive: true })
  writeFileSync(join(workspace, 'src/main.c'), 'void main(void) {\n  delay(100);\n}\n', 'utf8')
  const proposals = ProposalStore.open(temp('mcu-prop-'))
  const events = SemanticEventStore.open(temp('mcu-evt-'))
  const executor = new FileExecutor(workspace)
  const service = new ApprovalService({
    sessionId: 's1',
    runId: 'run-1',
    proposals,
    policy: new PolicyEngine(defaultToolRegistry(), { workspaceRoot: workspace }),
    events,
    channel: { ask: async () => decision },
    registry: defaultToolRegistry(),
    timeoutMs: 1000,
    onApply: (proposal) => {
      executor.execute(proposal)
    },
  })
  const propose = () =>
    service.propose({
      toolName: 'apply_edit',
      diff: DIFF,
      precondition: filePrecondition(workspace, [join(workspace, 'src/main.c')]),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
  return { workspace, proposals, events, service, propose }
}

describe('端到端：批准 -> 写盘 -> Verifier -> done', () => {
  it('真实写盘后 Verifier 通过，状态机进入 done', async () => {
    const { workspace, events, service, propose } = setup()
    const proposal = propose()
    const outcome = await service.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome.status).toBe('applied')
    expect(readFileSync(join(workspace, 'src/main.c'), 'utf8')).toContain('delay_ms(100)')

    const contract = {
      id: 'contract.e2e',
      version: 1,
      items: [
        { id: 'patched', description: '延迟函数已改名', required: true, check: { kind: 'file' as const, path: 'src/main.c', contains: 'delay_ms(100)' } },
        { id: 'changed', description: '工作区确有改动', required: true, check: { kind: 'workspace-change' as const } },
      ],
    }
    const ctx: VerificationContext = {
      readFile: (path) => {
        try {
          return readFileSync(join(workspace, path), 'utf8')
        } catch {
          return undefined
        }
      },
      hasChanged: (path) => path === 'src/main.c',
      changedFiles: ['src/main.c'],
      commandResult: () => undefined,
      budgetUsage: {},
      now: () => Date.now(),
    }
    const verification = verifyContract(contract, ctx)
    expect(verification.verdict).toBe('passed')

    let state: RunState = 'running'
    const reported = transition(state, { type: 'completion_reported' })
    recordRunState(events, 's1', { runId: 'run-1', from: state, to: reported })
    state = reported
    expect(state).toBe('awaiting_verification')
    events.append('s1', 'verifier.completed', { runId: 'run-1', verdict: verification.verdict })
    const settled = transition(state, { type: 'verification_completed', result: verification })
    recordRunState(events, 's1', { runId: 'run-1', from: state, to: settled })
    state = settled
    expect(state).toBe('done')

    const replay = replaySession(events, 's1')
    expect(replay.summary.finalState).toBe('done')
    expect(replay.summary.verdict).toBe('passed')
    expect(replay.summary.proposals).toBe(1)
    expect(replay.summary.approvals).toMatchObject({ requested: 1, approved: 1 })
    expect(replay.summary.tools).toEqual({ dispatched: 1, completed: 1 })
    expect(replay.timeline.filter((entry) => entry.type === 'run.state_changed')).toHaveLength(2)

    const types = events.read('s1').map((event) => event.type)
    expect(types).toEqual([
      'tool.proposed',
      'approval.requested',
      'approval.decided',
      'tool.dispatched',
      'tool.completed',
      'run.state_changed',
      'verifier.completed',
      'run.state_changed',
    ])
    expect(events.verify('s1').ok).toBe(true)
  })

  it('负向：批准后文件被替换 -> apply-failed，磁盘保持被替换后的内容', async () => {
    const { workspace, events, service, propose } = setup()
    const proposal = propose()
    writeFileSync(join(workspace, 'src/main.c'), 'void main(void) {\n  delay(999);\n}\n', 'utf8')
    const outcome = await service.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome).toMatchObject({ status: 'rejected', code: 'apply-failed' })
    expect(readFileSync(join(workspace, 'src/main.c'), 'utf8')).toContain('delay(999)')
    expect(events.read('s1').map((event) => event.type)).not.toContain('tool.completed')
  })

  it('负向：审批拒绝 -> 不写盘', async () => {
    const { workspace, service, propose } = setup('denied')
    const proposal = propose()
    const outcome = await service.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome).toEqual({ status: 'denied', reason: 'denied' })
    expect(readFileSync(join(workspace, 'src/main.c'), 'utf8')).toContain('delay(100)')
  })
})
