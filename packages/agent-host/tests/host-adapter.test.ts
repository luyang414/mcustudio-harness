import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApplyJournal } from '@agent-desktop/approval-service'
import { SemanticEventStore, replaySession } from '@agent-desktop/event-store'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import { ProposalStore } from '@agent-desktop/proposal-store'
import { toolsForMode, chatToolRegistry, READ_ONLY_TOOL_NAMES } from '@agent-desktop/tool-registry'
import type { SuccessContract } from '@agent-desktop/verifier'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createHostComposition,
  createRunBudget,
  scanOrphanRuns,
  WorkspaceObservation,
  type HostComposition,
} from '../src/index.ts'

const CTX = { toolCallId: 'call-test', signal: undefined as AbortSignal | undefined }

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

const contract: SuccessContract = {
  id: 'contract.integration',
  version: 1,
  items: [
    { id: 'patched', description: '文件已被真实写入', required: true, check: { kind: 'file', path: 'src/main.c', contains: 'delay_ms(100)' } },
    { id: 'world-changed', description: '工作区确有改动', required: true, check: { kind: 'workspace-change', minChangedFiles: 1 } },
  ],
}

function setup(options: { mode?: 'chat' | 'task'; approve?: boolean } = {}) {
  const workspace = temp('mcu-ws-')
  mkdirSync(join(workspace, 'src'), { recursive: true })
  writeFileSync(join(workspace, 'src/main.c'), 'void main(void) {\n  delay(100);\n}\n', 'utf8')
  const events = SemanticEventStore.open(temp('mcu-evt-'))
  const registry = toolsForMode(options.mode ?? 'task')
  const prompts: Array<{ diff: string; paths: readonly string[] }> = []
  const composition: HostComposition = createHostComposition({
    workspaceRoot: workspace,
    sessionId: 's1',
    runId: 'run-1',
    events,
    proposals: ProposalStore.open(temp('mcu-prop-')),
    policy: new PolicyEngine(registry, { workspaceRoot: workspace }),
    registry,
    channel: {
      ask: async (prompt) => {
        prompts.push({ diff: prompt.diff, paths: prompt.paths })
        return options.approve === false ? 'denied' : 'approved'
      },
    },
    journal: new ApplyJournal(temp('mcu-journal-')),
    commandAllowlist: ['node'],
    contract,
    ...(options.mode === undefined ? {} : { mode: options.mode }),
  })
  return { workspace, events, composition, prompts }
}

function propose(s: ReturnType<typeof setup>) {
  return s.composition.handlers.propose(
    { path: 'src/main.c', diff: DIFF, expiresAt: new Date(Date.now() + 60_000).toISOString() },
    CTX,
  ) as { proposalId: string; diffHash: string; preconditionHash: string | null }
}

function describeApply(s: ReturnType<typeof setup>, p: ReturnType<typeof propose>) {
  return s.composition.descriptor.describe(
    { proposalId: p.proposalId, diffHash: p.diffHash, preconditionHash: p.preconditionHash },
    'apply_edit',
    CTX.toolCallId,
  )
}

describe('chat/task 分层（阻断 6）', () => {
  it('chat 白名单只有只读工具，不含任何写/执行/完成工具', () => {
    const names = chatToolRegistry().list().map((tool) => tool.name)
    expect(names).toEqual([...READ_ONLY_TOOL_NAMES])
    for (const forbidden of ['apply_edit', 'propose_edit', 'exec_command', 'report_completion']) {
      expect(names).not.toContain(forbidden)
    }
  })

  it('chat 模式下 propose/apply/exec/report 全部拒绝执行', async () => {
    const s = setup({ mode: 'chat' })
    expect(() => propose(s)).toThrow(/chat mode/)
    await expect(s.composition.handlers.apply({ proposalId: 'x', diffHash: 'y', preconditionHash: null }, CTX)).rejects.toThrow(/chat mode/)
    await expect(s.composition.handlers.exec({ command: 'node', args: ['--version'] }, CTX)).rejects.toThrow(/chat mode/)
    expect(() =>
      s.composition.handlers.reportCompletion({ contractId: 'contract.integration', summary: 'x', evidenceRefs: [] }, CTX),
    ).toThrow(/chat mode/)
    expect(readFileSync(join(s.workspace, 'src/main.c'), 'utf8')).toContain('delay(100)')
  })
})

describe('审批内容真实（阻断 2）', () => {
  it('审批请求带真实 diff 与 paths，不是空 diff 盲批', async () => {
    const s = setup()
    const p = propose(s)
    const request = describeApply(s, p)
    expect(request.diff).toContain('delay_ms(100)')
    expect(request.paths.length).toBeGreaterThan(0)
    expect(request.diffHash).toBe(p.diffHash)
    await s.composition.broker.gate.request(request)
    expect(s.prompts[0]?.diff).toContain('delay_ms(100)')
    expect(s.prompts[0]?.paths.length).toBeGreaterThan(0)
  })

  it('exec_command 审批请求带真实 command/args', () => {
    const s = setup()
    expect(s.composition.descriptor.describe({ command: 'pnpm', args: ['test'] }, 'exec_command', CTX.toolCallId))
      .toMatchObject({ command: 'pnpm', args: ['test'], toolName: 'exec_command' })
  })

  it('proposalId 不存在时描述符抛错（fail-closed）', () => {
    const s = setup()
    expect(() => s.composition.descriptor.describe({ proposalId: 'missing' }, 'apply_edit', CTX.toolCallId)).toThrow(/proposal not found/)
  })
})

describe('真实执行端与观测适配器', () => {
  it('S1 退出判据：提案 → 审批 → 真实写盘 → allowlist 命令 → Verifier passed', async () => {
    const s = setup()
    const p = propose(s)
    expect((await s.composition.broker.gate.request(describeApply(s, p))).status).toBe('approved')
    const applied = await s.composition.handlers.apply(
      { proposalId: p.proposalId, diffHash: p.diffHash, preconditionHash: p.preconditionHash }, CTX,
    )
    expect(applied).toMatchObject({ status: 'applied' })
    expect(readFileSync(join(s.workspace, 'src/main.c'), 'utf8')).toContain('delay_ms(100)')

    expect(await s.composition.handlers.exec({ command: 'node', args: ['-e', 'process.stdout.write("X")'] }, CTX))
      .toMatchObject({ denied: true })
    expect(await s.composition.handlers.exec({ command: 'node', args: ['--version'] }, CTX))
      .toMatchObject({ denied: false, exitCode: 0 })

    const verified = s.composition.handlers.reportCompletion(
      { contractId: 'contract.integration', summary: 'done', evidenceRefs: ['src/main.c'] }, CTX,
    )
    // report_completion 只置 awaiting_verification；Verifier 由 agent_before_settle 唯一执行。
    expect(verified).toMatchObject({ state: 'awaiting_verification', verdict: 'pending' })
    const verdict = await s.composition.verifier.verify({ runId: 'run-1', attempt: 1 })
    s.composition.hooks.onVerifierVerdict?.(verdict, 1)
    expect(s.composition.runState()).toBe('done')
    expect(s.composition.observation.commandResult('node')?.exitCode).toBe(0)
    expect(s.composition.observation.changedFiles).toContain('src/main.c')
    expect(s.events.verify('s1').ok).toBe(true)
  })

  it('负向：越权命令被拒绝且不产生观测', async () => {
    const s = setup()
    expect(await s.composition.handlers.exec({ command: 'cmd', args: ['/c', 'echo hi'] }, CTX)).toMatchObject({ denied: true })
    expect(s.composition.observation.commandResult('cmd')).toBeUndefined()
  })

  it('负向：审批拒绝时不登记凭证，apply 被拒且不写盘', async () => {
    const s = setup({ approve: false })
    const p = propose(s)
    expect((await s.composition.broker.gate.request(describeApply(s, p))).status).toBe('denied')
    const applied = await s.composition.handlers.apply(
      { proposalId: p.proposalId, diffHash: p.diffHash, preconditionHash: p.preconditionHash }, CTX,
    )
    expect(applied).toMatchObject({ status: 'denied' })
    expect(readFileSync(join(s.workspace, 'src/main.c'), 'utf8')).toContain('delay(100)')
  })

  it('负向：diff 目标与声明路径不一致时拒绝（审 A 执行 B）', () => {
    const s = setup()
    expect(() => s.composition.handlers.propose(
      { path: 'src/other.c', diff: DIFF, expiresAt: new Date(Date.now() + 60_000).toISOString() }, CTX,
    )).toThrow(/does not match/)
  })

  it('观测不采信模型自述：未写盘时 workspace-change 判失败', () => {
    const s = setup()
    const { verification, state } = s.composition.host.complete(
      { id: 'c', version: 1, items: [{ id: 'changed', description: 'x', required: true, check: { kind: 'workspace-change' } }] },
      s.composition.observation,
    )
    expect(verification.verdict).toBe('failed')
    expect(state).toBe('running')
  })
})

describe('contractId 与 attempt 预算（阻断 7）', () => {
  it('错误契约 ID 被拒绝，不能完成', () => {
    const s = setup()
    expect(() => s.composition.handlers.reportCompletion(
      { contractId: 'contract.NOT_CONFIGURED', summary: 'done', evidenceRefs: [] }, CTX,
    )).toThrow(/contract mismatch/)
  })

  it('report_completion 不扣 attempt 预算，Verifier 是唯一计数层', async () => {
    const s = setup()
    expect(s.composition.attemptCount('run-1')).toBe(0)
    s.composition.handlers.reportCompletion(
      { contractId: 'contract.integration', summary: 'x', evidenceRefs: [] }, CTX,
    )
    // attempt 的唯一计数层是 verifier.verify，report_completion 只读不扣。
    expect(s.composition.attemptCount('run-1')).toBe(0)
    const verdict = await s.composition.verifier.verify({ runId: 'run-1', attempt: 1 })
    expect(verdict.verdict).toBe('failed')
    expect(s.composition.attemptCount('run-1')).toBe(1)
  })
})

describe('Verifier 预算与孤儿 Run（阻断 10）', () => {
  it('attempt 按 Run 累计且预算耗尽后不再重试', () => {
    const budget = createRunBudget(2)
    expect(budget.take('run-1')).toMatchObject({ attempt: 1, budgetLeft: true })
    expect(budget.take('run-1')).toMatchObject({ attempt: 2, budgetLeft: false })
    expect(budget.take('run-2')).toMatchObject({ attempt: 1, budgetLeft: true })
  })

  it('failed → running 的活跃 Run 会被收敛为 interrupted，且 from 用真实状态', () => {
    const events = SemanticEventStore.open(temp('mcu-retry-'))
    events.append('s1', 'run.started', { runId: 'retry-1' })
    events.append('s1', 'run.state_changed', { runId: 'retry-1', from: 'running', to: 'failed' })
    events.append('s1', 'run.state_changed', { runId: 'retry-1', from: 'failed', to: 'running' })
    expect(scanOrphanRuns(events, 's1', [])).toContain('retry-1')
    const last = events.read('s1').at(-1)?.payload as { from: string; to: string }
    expect(last).toMatchObject({ from: 'running', to: 'interrupted' })
  })

  it('真实终态 Run 不被收敛', () => {
    const events = SemanticEventStore.open(temp('mcu-done-'))
    events.append('s1', 'run.started', { runId: 'done-1' })
    events.append('s1', 'run.state_changed', { runId: 'done-1', from: 'running', to: 'done' })
    expect(scanOrphanRuns(events, 's1', [])).not.toContain('done-1')
  })

  it('正常结束的 Run 不会被启动扫描误判（阻断 4）', () => {
    const events = SemanticEventStore.open(temp('mcu-settled-'))
    events.append('s1', 'run.started', { runId: 'run-1' })
    events.append('s1', 'run.state_changed', { runId: 'run-1', from: 'awaiting_verification', to: 'done' })
    expect(scanOrphanRuns(events, 's1', [], ['run-1'])).toEqual([])
    expect(replaySession(events, 's1').summary.finalState).toBe('done')
  })

  it('startup() 排除当前 Run，只收敛历史孤儿', () => {
    const s = setup()
    expect(s.composition.startup()).not.toContain('run-1')
  })
})

describe('WorkspaceObservation 边界', () => {
  it('readFile 拒绝路径逃逸；hasChanged/changedFiles 由真实磁盘派生', () => {
    const root = temp('mcu-obs-')
    writeFileSync(join(root, 'a.txt'), 'before', 'utf8')
    const observation = new WorkspaceObservation(root)
    expect(observation.readFile('a.txt')).toBe('before')
    expect(observation.readFile('../outside.txt')).toBeUndefined()
    expect(observation.changedFiles).toEqual([])
    writeFileSync(join(root, 'a.txt'), 'after', 'utf8')
    expect(observation.hasChanged('a.txt')).toBe(true)
    expect(observation.changedFiles).toContain('a.txt')
  })

  it('删除文件计入变更；dist / lib 构建产物不伪造「工作区已改动」', () => {
    const root = temp('mcu-obs-del-')
    writeFileSync(join(root, 'keep.txt'), 'same', 'utf8')
    writeFileSync(join(root, 'remove.txt'), 'gone', 'utf8')
    const observation = new WorkspaceObservation(root)
    mkdirSync(join(root, 'dist'), { recursive: true })
    writeFileSync(join(root, 'dist', 'bundle.js'), 'build output', 'utf8')
    rmSync(join(root, 'remove.txt'))
    expect(observation.changedFiles).toEqual(['remove.txt'])
    expect(observation.hasChanged('remove.txt')).toBe(true)
    expect(observation.hasChanged('keep.txt')).toBe(false)
  })
})
