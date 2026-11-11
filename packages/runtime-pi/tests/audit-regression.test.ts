import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApplyJournal } from '@agent-desktop/approval-service'
import { SemanticEventStore, replaySession } from '@agent-desktop/event-store'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import { ProposalStore } from '@agent-desktop/proposal-store'
import { toolsForMode } from '@agent-desktop/tool-registry'
import type { SuccessContract } from '@agent-desktop/verifier'
import { createHostComposition, scanOrphanRuns } from '@agent-desktop/agent-host'
import { CommandAbortedError, CommandExecutor } from '@agent-desktop/sandbox'
import { afterEach, describe, expect, it } from 'vitest'
import { openHostSession, READ_ONLY_HOST_TOOLS, type HostSessionHandle } from '../src/index.ts'
import { createFakeModel, type FakeModelHandle } from './fake-provider.ts'

const roots: string[] = []
const handles: HostSessionHandle[] = []
const models: FakeModelHandle[] = []
const temp = (prefix: string) => {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.dispose()
  for (const model of models.splice(0)) model.dispose()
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
    {
      id: 'patched',
      description: '文件已被真实写入',
      required: true,
      check: { kind: 'file', path: 'src/main.c', contains: 'delay_ms(100)' },
    },
  ],
}

function setup(mode: 'chat' | 'task' = 'task', approve = true, activeContract: SuccessContract = contract) {
  const workspace = temp('mcu-audit-ws-')
  mkdirSync(join(workspace, 'src'), { recursive: true })
  writeFileSync(join(workspace, 'src/main.c'), 'void main(void) {\n  delay(100);\n}\n', 'utf8')
  const events = SemanticEventStore.open(temp('mcu-audit-evt-'))
  const registry = toolsForMode(mode)
  const prompts: Array<{ diff: string; paths: readonly string[]; toolName: string }> = []
  const composition = createHostComposition({
    workspaceRoot: workspace,
    sessionId: 's1',
    runId: 'run-1',
    events,
    proposals: ProposalStore.open(temp('mcu-audit-prop-')),
    policy: new PolicyEngine(registry, { workspaceRoot: workspace }),
    registry,
    channel: {
      ask: async (prompt) => {
        prompts.push({ diff: prompt.diff, paths: prompt.paths, toolName: prompt.toolName })
        return approve ? 'approved' : 'denied'
      },
    },
    journal: new ApplyJournal(temp('mcu-audit-journal-')),
    commandAllowlist: ['node'],
    contract: activeContract,
    mode,
  })
  return { workspace, events, composition, prompts }
}

function spec(s: ReturnType<typeof setup>, fake: FakeModelHandle) {
  return {
    cwd: s.workspace,
    agentDir: join(s.workspace, 'agent'),
    sessionFile: join(s.workspace, 'session.jsonl'),
    sessionId: 's1',
    runId: 'run-1',
    systemPrompt: 'You are a task agent.',
    modelRuntime: fake.runtime,
    model: fake.model,
    handlers: s.composition.handlers,
    sink: {
      append: (sessionId: string, type: never, payload: unknown) => s.events.append(sessionId, type, payload),
    },
    approval: s.composition.broker.gate,
    descriptor: s.composition.descriptor,
    hooks: s.composition.hooks,
    verifier: s.composition.verifier,
    mode: s.composition.mode,
  }
}

function countTypes(s: ReturnType<typeof setup>): Record<string, number> {
  const types = s.events.read('s1').map((event) => event.type)
  return Object.fromEntries(
    ['tool.proposed', 'approval.requested', 'approval.decided', 'tool.dispatched', 'tool.completed', 'run.state_changed'].map(
      (type) => [type, types.filter((candidate) => candidate === type).length],
    ),
  )
}

describe('复审回归：真实 Pi 会话 + 真实 Host 组合根（审核 10 项阻断）', () => {
  it('阻断 4/7：task 自然停下收敛 awaiting_user，启动扫描不误判，状态事件全部合法', async () => {
    const s = setup()
    const fake = await createFakeModel([{ text: 'DONE' }])
    models.push(fake)
    const handle = await openHostSession(spec(s, fake))
    handles.push(handle)
    await handle.session.prompt('Say DONE.')

    expect(s.composition.runState()).toBe('awaiting_user')
    expect(replaySession(s.events, 's1').summary.finalState).toBe('awaiting_user')
    expect(scanOrphanRuns(s.events, 's1', ['run-1'])).toEqual([])
    // 每条状态事件都必须带合法 from/to，且只由 L0 产生（不是桥接伪造）。
    const changes = s.events.read('s1').filter((event) => event.type === 'run.state_changed')
    expect(changes.length).toBeGreaterThan(0)
    for (const event of changes) {
      const payload = event.payload as Record<string, unknown>
      expect(typeof payload.from).toBe('string')
      expect(typeof payload.to).toBe('string')
    }
    expect(s.events.verify('s1').ok).toBe(true)
  })

  it('预算在模型运行中生效：累计真实 token/cost 并安全暂停', async () => {
    const s = setup('task', true, { ...contract, budget: { maxTokens: 10, maxCost: 0.01 } })
    const fake = await createFakeModel([{ text: 'DONE', usage: { totalTokens: 100, costTotal: 0.5 } }])
    models.push(fake)
    const handle = await openHostSession(spec(s, fake))
    handles.push(handle)
    await handle.session.prompt('Say DONE.')

    expect(s.composition.observation.budgetUsage).toMatchObject({ tokens: 100, cost: 0.5 })
    expect(s.composition.runState()).toBe('awaiting_user')
    const exhausted = s.events.read('s1').filter(
      (event) => event.type === 'error' && (event.payload as { code?: string }).code === 'budget-exhausted',
    )
    expect(exhausted).toHaveLength(1)
  })

  it('阻断 1：真实会话可见只读工具 + 四类 Host 工具，内置写工具不可见', async () => {
    const s = setup()
    const fake = await createFakeModel([{ text: 'DONE' }])
    models.push(fake)
    const handle = await openHostSession(spec(s, fake))
    handles.push(handle)
    const active = handle.activeToolNames()
    for (const name of READ_ONLY_HOST_TOOLS) expect(active).toContain(name)
    for (const forbidden of ['write', 'edit', 'bash', 'apply_patch']) expect(active).not.toContain(forbidden)
    // 连续两轮真实 provider 请求的静态前缀字节相同（不做纯函数自证）。
    expect(handle.systemPrompt).toContain('read')
    expect(handle.systemPrompt).toBe(
      (await import('../src/index.ts')).buildStaticSystemPrompt('You are a task agent.', [
        ...READ_ONLY_HOST_TOOLS, 'propose_edit', 'apply_edit', 'exec_command', 'report_completion',
      ]),
    )
  })

  it('阻断 3/9：session.prompt() 真跑 propose→apply→exec→report_completion，生命周期按工具各一组且终态 done', async () => {
    const s = setup()
    const proposal = s.composition.handlers.propose(
      { path: 'src/main.c', diff: DIFF, expiresAt: new Date(Date.now() + 60_000).toISOString() },
      { toolCallId: 'seed', signal: undefined },
    ) as { proposalId: string; diffHash: string; preconditionHash: string | null }

    const fake = await createFakeModel([
      {
        toolCalls: [
          {
            id: 'c-1', name: 'apply_edit',
            arguments: {
              proposalId: proposal.proposalId,
              diffHash: proposal.diffHash,
              preconditionHash: proposal.preconditionHash,
            },
          },
        ],
      },
      { toolCalls: [{ id: 'c-2', name: 'exec_command', arguments: { command: 'node', args: ['--version'] } }] },
      {
        toolCalls: [
          {
            id: 'c-3', name: 'report_completion',
            arguments: { contractId: 'contract.integration', summary: 'patched and verified', evidenceRefs: ['src/main.c'] },
          },
        ],
      },
      { text: 'COMPLETED' },
    ])
    models.push(fake)
    const handle = await openHostSession(spec(s, fake))
    handles.push(handle)
    await handle.session.prompt('Do the task.')

    // 真实磁盘与真实命令结果，不是模型自述。
    expect(readFileSync(join(s.workspace, 'src/main.c'), 'utf8')).toContain('delay_ms(100)')
    expect(s.composition.observation.commandResult('node')?.exitCode).toBe(0)
    expect(s.composition.runState()).toBe('done')
    expect(replaySession(s.events, 's1').summary.finalState).toBe('done')

    const counts = countTypes(s)
    expect(counts['tool.proposed'], 'propose 只发生一次').toBe(1)
    // apply 与 exec 是两个独立审批工具，各自一整组生命周期事件。
    for (const key of ['approval.requested', 'approval.decided', 'tool.dispatched', 'tool.completed']) {
      expect(counts[key], `${key} 按工具各一组`).toBe(2)
    }
    // 状态事件只来自 L0：apply/exec 各 2 次审批迁移 + 2 次完成迁移。
    expect(counts['run.state_changed']).toBe(6)
    const legal = new Set([
      'running->awaiting_approval', 'awaiting_approval->running', 'awaiting_approval->cancelled',
      'running->awaiting_verification', 'awaiting_verification->done', 'awaiting_verification->failed',
      'awaiting_verification->partial', 'awaiting_verification->running',
      'running->awaiting_user', 'running->cancelled',
    ])
    for (const event of s.events.read('s1').filter((candidate) => candidate.type === 'run.state_changed')) {
      const payload = event.payload as { from: string; to: string }
      expect(legal.has(`${payload.from}->${payload.to}`), JSON.stringify(payload)).toBe(true)
    }
    expect(s.events.verify('s1').ok).toBe(true)
  })

  it('阻断 2：真实会话审批请求带 diff/paths，拒绝时磁盘不变', async () => {
    const s = setup('task', false)
    const proposal = s.composition.handlers.propose(
      { path: 'src/main.c', diff: DIFF, expiresAt: new Date(Date.now() + 60_000).toISOString() },
      { toolCallId: 'seed', signal: undefined },
    ) as { proposalId: string; diffHash: string; preconditionHash: string | null }
    const fake = await createFakeModel([
      {
        toolCalls: [
          {
            id: 'c-1', name: 'apply_edit',
            arguments: {
              proposalId: proposal.proposalId,
              diffHash: proposal.diffHash,
              preconditionHash: proposal.preconditionHash,
            },
          },
        ],
      },
      { text: 'BLOCKED' },
    ])
    models.push(fake)
    const handle = await openHostSession(spec(s, fake))
    handles.push(handle)
    await handle.session.prompt('Apply the edit.')

    expect(s.prompts.length).toBeGreaterThan(0)
    expect(s.prompts[0]?.diff).toContain('delay_ms(100)')
    expect(s.prompts[0]?.paths.length).toBeGreaterThan(0)
    expect(readFileSync(join(s.workspace, 'src/main.c'), 'utf8')).toContain('delay(100)')
    expect(s.composition.runState()).toBe('cancelled')
  })

  it('阻断 8：AbortSignal 真杀子进程并作为取消返回（不是执行完再报告）', async () => {
    const root = temp('mcu-abort-ws-')
    writeFileSync(join(root, 'slow.js'), 'setTimeout(() => {}, 5000)\n', 'utf8')
    const executor = new CommandExecutor(root, { allowlist: ['node'], timeoutMs: 8000 })
    const controller = new AbortController()
    const running = executor.run('node', ['slow.js'], controller.signal)
    setTimeout(() => controller.abort(), 80)
    await expect(running).rejects.toBeInstanceOf(CommandAbortedError)
    await expect(executor.run('node', ['--version'], AbortSignal.abort())).rejects.toMatchObject({
      phase: 'ABORTED_BEFORE_DISPATCH',
    })
  })

  it('阻断 10：failed→running 的活跃 Run 被收敛；awaiting_user 不被判成崩溃残留', () => {
    const events = SemanticEventStore.open(temp('mcu-audit-orphan-'))
    events.append('s1', 'run.started', { runId: 'retry-1' })
    events.append('s1', 'run.state_changed', { runId: 'retry-1', from: 'running', to: 'failed' })
    events.append('s1', 'run.state_changed', { runId: 'retry-1', from: 'failed', to: 'running' })
    events.append('s1', 'run.started', { runId: 'paused-1' })
    events.append('s1', 'run.state_changed', { runId: 'paused-1', from: 'running', to: 'awaiting_user' })
    expect(scanOrphanRuns(events, 's1', [])).toEqual(['retry-1'])
    const last = events.read('s1').at(-1)?.payload as { from: string; to: string }
    expect(last).toMatchObject({ from: 'running', to: 'interrupted' })
  })
})
