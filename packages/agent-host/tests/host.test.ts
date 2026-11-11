import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ApplyJournal } from '@agent-desktop/approval-service'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import { filePrecondition, ProposalStore } from '@agent-desktop/proposal-store'
import { defaultToolRegistry } from '@agent-desktop/tool-registry'
import { FileExecutor } from '@agent-desktop/sandbox'
import type { VerificationContext } from '@agent-desktop/verifier'
import { AgentHost } from '../src/index.ts'

const roots: string[] = []
const temp = (prefix: string) => {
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

function setup() {
  const workspace = temp('mcu-ws-')
  mkdirSync(join(workspace, 'src'), { recursive: true })
  writeFileSync(join(workspace, 'src/main.c'), 'void main(void) {\n  delay(100);\n}\n', 'utf8')
  const journal = new ApplyJournal(temp('mcu-journal-'))
  const host = new AgentHost({
    workspaceRoot: workspace,
    sessionId: 's1',
    runId: 'run-1',
    events: SemanticEventStore.open(temp('mcu-evt-')),
    proposals: ProposalStore.open(temp('mcu-prop-')),
    policy: new PolicyEngine(defaultToolRegistry(), { workspaceRoot: workspace }),
    registry: defaultToolRegistry(),
    channel: { ask: async () => 'approved' },
    journal,
    onApply: (proposal) => {
      new FileExecutor(workspace).execute(proposal)
    },
  })
  const proposal = host.propose({
    toolName: 'apply_edit',
    diff: DIFF,
    precondition: filePrecondition(workspace, [join(workspace, 'src/main.c')]),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  })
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
  return { host, workspace, proposal, journal, ctx }
}

const contract = {
  id: 'contract.host',
  version: 1,
  items: [
    { id: 'patched', description: '已替换', required: true, check: { kind: 'file' as const, path: 'src/main.c', contains: 'delay_ms(100)' } },
    { id: 'changed', description: '确有改动', required: true, check: { kind: 'workspace-change' as const } },
  ],
}

describe('AgentHost: S1 闭环', () => {
  it('propose -> apply -> verify -> done，恢复无残留', async () => {
    const { host, workspace, proposal, ctx } = setup()
    const outcome = await host.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(outcome.status).toBe('applied')
    expect(readFileSync(join(workspace, 'src/main.c'), 'utf8')).toContain('delay_ms(100)')

    const { verification, state } = host.complete(contract, ctx)
    expect(verification.verdict).toBe('passed')
    expect(state).toBe('done')
    expect(host.currentState).toBe('done')
    expect(host.recover().pending).toEqual([])
  })

  it('负向：未 apply 直接 complete -> Verifier 失败，可重试回到 running', () => {
    const { host, ctx } = setup()
    const { verification, state } = host.complete(contract, { ...ctx, changedFiles: [], hasChanged: () => false })
    expect(verification.verdict).toBe('failed')
    expect(verification.retryable).toBe(true)
    expect(state).toBe('running')
  })

  it('负向：崩溃残留 intent -> recover 上报，禁止自动重试', () => {
    const { host, journal, proposal } = setup()
    journal.record('s1', proposal.proposalId, 'intent')
    expect(host.recover().pending).toEqual([proposal.proposalId])
  })

  it('契约 humanGate=true 时，Host 未配置也必须进人工门禁', async () => {
    const { host, workspace, proposal, ctx } = setup()
    await host.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    const gated = host.complete({ ...contract, humanGate: true }, ctx)
    expect(gated.verification.verdict).toBe('passed')
    expect(gated.state).toBe('awaiting_human_verification')
    expect(host.human('approved')).toBe('done')
    expect(readFileSync(join(workspace, 'src/main.c'), 'utf8')).toContain('delay_ms(100)')
  })

  it('人工拒绝 -> failed', async () => {
    const { host, proposal, ctx } = setup()
    await host.apply(proposal.proposalId, { diffHash: proposal.diffHash, preconditionHash: proposal.preconditionHash })
    host.complete({ ...contract, humanGate: true }, ctx)
    expect(host.human('rejected', '不达标')).toBe('failed')
  })

  it('运行中取消 -> cancelled，且不能 complete', () => {
    const { host, ctx } = setup()
    expect(host.cancel()).toBe('cancelled')
    expect(() => host.complete(contract, ctx)).toThrow()
  })

  it('负向：终态不可再 complete', async () => {
    const { host, proposal, ctx } = setup()
    await host.apply(proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    expect(host.complete(contract, ctx).verification.verdict).toBe('passed')
    expect(() => host.complete(contract, ctx)).toThrow()
  })

  it('主要目标未达成 -> partial 回到 running，可在预算内继续修复', () => {
    const { host, ctx } = setup()
    const result = host.complete(contract, ctx)
    expect(result.verification).toMatchObject({ verdict: 'partial', retryable: true })
    expect(result.state).toBe('running')
  })
})
