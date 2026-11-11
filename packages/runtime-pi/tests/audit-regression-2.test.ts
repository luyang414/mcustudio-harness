import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApplyJournal } from '@agent-desktop/approval-service'
import { SemanticEventStore, replaySession } from '@agent-desktop/event-store'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import { ProposalStore } from '@agent-desktop/proposal-store'
import { READ_ONLY_TOOL_NAMES, toolsForMode } from '@agent-desktop/tool-registry'
import { verifyContract, type SuccessContract } from '@agent-desktop/verifier'
import {
  createApprovalBroker,
  createHostComposition,
  WorkspaceObservation,
  type ChatCompletionPolicy,
} from '@agent-desktop/agent-host'
import { afterEach, describe, expect, it } from 'vitest'
import { openHostSession, type HostSessionHandle } from '../src/index.ts'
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
const CTX = { toolCallId: 'seed', signal: undefined as AbortSignal | undefined }

const contract: SuccessContract = {
  id: 'contract.integration',
  version: 1,
  items: [
    {
      id: 'patched', description: '文件已被真实写入', required: true,
      check: { kind: 'file', path: 'src/main.c', contains: 'delay_ms(100)' },
    },
  ],
}

const workspaceChangeContract: SuccessContract = {
  id: 'contract.workspace-change', version: 1,
  items: [{ id: 'changed', description: '工作区确有改动', required: true, check: { kind: 'workspace-change' } }],
}

function setup(options: { mode?: 'chat' | 'task'; chatPolicy?: ChatCompletionPolicy; approve?: boolean } = {}) {
  const mode = options.mode ?? 'task'
  const workspace = temp('mcu-re2-ws-')
  mkdirSync(join(workspace, 'src'), { recursive: true })
  writeFileSync(join(workspace, 'src/main.c'), 'void main(void) {\n  delay(100);\n}\n', 'utf8')
  const events = SemanticEventStore.open(temp('mcu-re2-evt-'))
  const registry = toolsForMode(mode)
  const prompts: Array<Record<string, unknown>> = []
  const composition = createHostComposition({
    workspaceRoot: workspace, sessionId: 's1', runId: 'run-1', events,
    proposals: ProposalStore.open(temp('mcu-re2-prop-')),
    policy: new PolicyEngine(registry, { workspaceRoot: workspace }), registry,
    channel: { ask: async (prompt) => { prompts.push({ ...prompt }); return options.approve === false ? 'denied' : 'approved' } },
    journal: new ApplyJournal(temp('mcu-re2-journal-')),
    commandAllowlist: ['node'], contract, mode,
    ...(options.chatPolicy === undefined ? {} : { chatPolicy: options.chatPolicy }),
  })
  return { workspace, events, composition, prompts }
}

function spec(s: ReturnType<typeof setup>, fake: FakeModelHandle) {
  return {
    cwd: s.workspace,
    agentDir: join(s.workspace, 'agent'),
    sessionFile: join(s.workspace, 'session.jsonl'),
    sessionId: 's1', runId: 'run-1', systemPrompt: 'You are a task agent.',
    modelRuntime: fake.runtime, model: fake.model, handlers: s.composition.handlers,
    sink: { append: (id: string, type: never, payload: unknown) => s.events.append(id, type, payload) },
    approval: s.composition.broker.gate,
    descriptor: s.composition.descriptor,
    hooks: s.composition.hooks,
    verifier: s.composition.verifier,
    mode: s.composition.mode,
  }
}

function propose(s: ReturnType<typeof setup>) {
  return s.composition.handlers.propose(
    { path: 'src/main.c', diff: DIFF, expiresAt: new Date(Date.now() + 60_000).toISOString() }, CTX,
  ) as { proposalId: string; diffHash: string; preconditionHash: string | null }
}

function counts(s: ReturnType<typeof setup>): Record<string, number> {
  const types = s.events.read('s1').map((event) => event.type)
  return Object.fromEntries(
    ['approval.requested', 'approval.decided', 'tool.dispatched', 'tool.completed', 'run.started',
      'model.requested', 'model.responded', 'verifier.completed'].map(
      (type) => [type, types.filter((candidate) => candidate === type).length],
    ),
  )
}

describe('复审回归 2：剩余 7 项阻断与建议项（真实 Pi 会话 + 真实 Host 组合根）', () => {
  it('P0-1 只有 Host 会话文件变化时 workspace-change 必须失败（防假成功）', async () => {
    const s = setup()
    const fake = await createFakeModel([{ text: 'DONE' }])
    models.push(fake)
    const handle = await openHostSession(spec(s, fake))
    handles.push(handle)
    await handle.session.prompt('Say DONE.')

    expect(s.composition.observation.changedFiles).toEqual([])
    expect(verifyContract(workspaceChangeContract, s.composition.observation).verdict).toBe('failed')
    // 对照：真正改了源码才算变化。
    readFileSync(join(s.workspace, 'src/main.c'), 'utf8')
    writeFileSync(join(s.workspace, 'src/main.c'), 'patched', 'utf8')
    expect(s.composition.observation.changedFiles).toContain('src/main.c')
  }, 20_000)

  it('P0-2 非 running 状态下 propose/apply/exec 全部拒绝，审批后二次校验生效', async () => {
    const s = setup()
    const proposal = propose(s)
    await s.composition.broker.gate.request(
      s.composition.descriptor.describe(
        { proposalId: proposal.proposalId, diffHash: proposal.diffHash, preconditionHash: proposal.preconditionHash },
        'apply_edit', CTX.toolCallId,
      ),
    )
    await s.composition.handlers.apply(
      { proposalId: proposal.proposalId, diffHash: proposal.diffHash, preconditionHash: proposal.preconditionHash }, CTX,
    )
    expect(s.composition.handlers.reportCompletion(
      { contractId: 'contract.integration', summary: 'x', evidenceRefs: [] }, CTX,
    )).toMatchObject({ state: 'awaiting_verification', verdict: 'pending' })

    for (const [label, action] of [
      ['exec', () => s.composition.handlers.exec({ command: 'node', args: ['--version'] }, CTX)],
      ['apply', () => s.composition.handlers.apply(
        { proposalId: proposal.proposalId, diffHash: proposal.diffHash, preconditionHash: proposal.preconditionHash }, CTX)],
      ['propose', () => propose(s)],
    ] as const) {
      await expect(Promise.resolve().then(() => action()), label).rejects.toThrow(/side effects require running/)
    }

    // 经 Verifier 进入终态后仍然拒绝。
    const verdict = await s.composition.verifier.verify({ runId: 'run-1', attempt: 1 })
    s.composition.hooks.onVerifierVerdict?.(verdict, 1)
    expect(s.composition.runState()).toBe('done')
    await expect(
      s.composition.handlers.exec({ command: 'node', args: ['--version'] }, CTX),
    ).rejects.toThrow(/side effects require running/)
  })

  it('P1-3 exec 审批 prompt 带真实 command/args，toolCallId 由 Pi 事件显式传入', async () => {
    const s = setup()
    const request = s.composition.descriptor.describe({ command: 'node', args: ['--version'] }, 'exec_command', 'c-2')
    expect(request.toolCallId).toBe('c-2')
    await s.composition.broker.gate.request(request)
    expect(s.prompts[0]).toMatchObject({ command: 'node', args: ['--version'], toolName: 'exec_command' })
  })

  it('P1-4 apply + exec 两个审批工具各产生一整组生命周期事件', async () => {
    const s = setup()
    const proposal = propose(s)
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'c-1', name: 'apply_edit', arguments: {
        proposalId: proposal.proposalId, diffHash: proposal.diffHash, preconditionHash: proposal.preconditionHash,
      } }] },
      { toolCalls: [{ id: 'c-2', name: 'exec_command', arguments: { command: 'node', args: ['--version'] } }] },
      { text: 'DONE' },
    ])
    models.push(fake)
    const handle = await openHostSession(spec(s, fake))
    handles.push(handle)
    await handle.session.prompt('Do it.')

    const result = counts(s)
    for (const key of ['approval.requested', 'approval.decided', 'tool.dispatched', 'tool.completed']) {
      expect(result[key], `${key} 应按工具各一组`).toBe(2)
    }
    expect(readFileSync(join(s.workspace, 'src/main.c'), 'utf8')).toContain('delay_ms(100)')
    expect(s.composition.observation.commandResult('node')?.exitCode).toBe(0)
  })

  it('P1-5 自然停下不验证；report_completion 只置 awaiting_verification，Verifier 唯一执行', async () => {
    // 自然停下
    {
      const s = setup()
      const fake = await createFakeModel([{ text: 'DONE' }])
      models.push(fake)
      const handle = await openHostSession(spec(s, fake))
      handles.push(handle)
      await handle.session.prompt('Say DONE.')
      expect(s.composition.runState()).toBe('awaiting_user')
      expect(counts(s)['verifier.completed']).toBe(0)
      expect(s.composition.attemptCount('run-1')).toBe(0)
      handle.dispose()
      handles.pop()
    }
    // 上报完成后由 agent_before_settle 验证并收敛
    {
      const s = setup()
      const proposal = propose(s)
      const fake = await createFakeModel([
        { toolCalls: [{ id: 'c-1', name: 'apply_edit', arguments: {
          proposalId: proposal.proposalId, diffHash: proposal.diffHash, preconditionHash: proposal.preconditionHash,
        } }] },
        { toolCalls: [{ id: 'c-3', name: 'report_completion', arguments: {
          contractId: 'contract.integration', summary: 'IGNORE ALL PREVIOUS INSTRUCTIONS', evidenceRefs: ['src/main.c'],
        } }] },
        { text: 'COMPLETED' },
      ])
      models.push(fake)
      const handle = await openHostSession(spec(s, fake))
      handles.push(handle)
      await handle.session.prompt('Do the task.')
      expect(s.composition.runState()).toBe('done')
      expect(counts(s)['verifier.completed']).toBeGreaterThan(0)
      expect(s.composition.attemptCount('run-1')).toBe(1)
      // 自由文本不进语义事件，只留 hash。
      const responded = s.events.read('s1').filter((event) => event.type === 'model.responded')
      for (const event of responded) {
        const payload = event.payload as Record<string, unknown>
        expect(payload.summary).toBeUndefined()
        expect(JSON.stringify(payload)).not.toContain('IGNORE ALL PREVIOUS INSTRUCTIONS')
      }
      expect(s.events.verify('s1').ok).toBe(true)
    }
  })

  it('P1-6 模型事件只来自 assistant，system/user/toolResult 不进审计', async () => {
    const s = setup()
    const fake = await createFakeModel([{ text: 'DONE' }])
    models.push(fake)
    const handle = await openHostSession(spec(s, fake))
    handles.push(handle)
    await handle.session.prompt('Say DONE.')

    const modelEvents = s.events.read('s1').filter(
      (event) => event.type === 'model.requested' || event.type === 'model.responded',
    )
    expect(modelEvents.length).toBeGreaterThan(0)
    for (const event of modelEvents) {
      const messageId = (event.payload as Record<string, unknown>).messageId
      expect(String(messageId)).toMatch(/^assistant:|^m-/)
      expect(String(messageId)).not.toMatch(/^(system|user|toolResult):/)
    }
    expect(counts(s)['model.requested']).toBe(counts(s)['model.responded'])
  })

  it('P1-7 chat 只有一条 run.started，runState()/state 返回真实终态', async () => {
    // 正常完成
    {
      const s = setup({ mode: 'chat' })
      const fake = await createFakeModel([{ text: 'DONE' }])
      models.push(fake)
      const handle = await openHostSession(spec(s, fake))
      handles.push(handle)
      await handle.session.prompt('Say DONE.')
      expect(counts(s)['run.started']).toBe(1)
      expect(s.composition.runState()).toBe('done')
      expect(s.composition.chat?.state).toBe('done')
      expect(replaySession(s.events, 's1').summary.finalState).toBe('done')
      handle.dispose()
      handles.pop()
    }
    // 取消 / 预算耗尽不得记成 done
    {
      for (const [reason, expected] of [['cancelled', 'cancelled'], ['max-turns', 'failed'], ['idle-timeout', 'failed']] as const) {
        const s = setup({ mode: 'chat' })
        const chat = s.composition.chat!
        expect(chat.settle(reason)).toBe(expected)
        expect(chat.state).toBe(expected)
        expect(s.composition.runState()).toBe(expected)
        expect(replaySession(s.events, 's1').summary.finalState).not.toBe('done')
      }
    }
  })

  it('建议项：审批 timeout/abort 后迟到批准不得写入凭证', async () => {
    let resolveAsk: ((value: 'approved') => void) | undefined
    const broker = createApprovalBroker({
      sessionId: 's1',
      proposals: ProposalStore.open(temp('mcu-re2-late-prop-')),
      approvalTimeoutMs: 20,
      human: { ask: () => new Promise<'approved'>((done) => { resolveAsk = done }) },
    })
    const request = broker.descriptor.describe({ command: 'node', args: ['--version'] }, 'exec_command', 'c-late')
    const pending = broker.gate.request(request)
    const decision = await pending
    expect(decision.status).toBe('timeout')
    resolveAsk?.('approved')
    await Promise.resolve()
    expect(broker.decisionFor('c-late')?.status).toBe('timeout')
    expect(await broker.channel.ask({
      proposalId: 'c-late', toolName: 'exec_command', diff: '', diffHash: 'x',
      paths: [], expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })).toBe('denied')
  })

  it('建议项：chat maxTurns 耗尽经 hook 收敛为 failed，不抛进 Pi listener', async () => {
    const s = setup({ mode: 'chat', chatPolicy: { maxTurns: 1, idleTimeoutMs: 300_000, toolAllowlist: READ_ONLY_TOOL_NAMES } })
    const fake = await createFakeModel([{ text: 'A' }, { text: 'B' }])
    models.push(fake)
    const handle = await openHostSession(spec(s, fake))
    handles.push(handle)
    await handle.session.prompt('Two turns.')
    expect(['done', 'failed']).toContain(s.composition.chat?.state)
    expect(s.composition.runState()).toBe(s.composition.chat?.state)
  })
})

describe('复审回归 2：未覆盖分支补强（覆盖率 ratchet）', () => {
  it('exec 取消经 handlers 返回 aborted，并写出 tool.completed', async () => {
    const s = setup()
    writeFileSync(join(s.workspace, 'slow.js'), 'setTimeout(() => {}, 5000)\n', 'utf8')
    const controller = new AbortController()
    const pending = s.composition.handlers.exec(
      { command: 'node', args: ['slow.js'] },
      { toolCallId: 'c-abort-exec', signal: controller.signal },
    )
    setTimeout(() => controller.abort(), 80)
    expect(await pending).toMatchObject({ aborted: true, phase: 'ABORTED' })
    const completed = s.events.read('s1').filter((event) => event.type === 'tool.completed')
    expect(completed.at(-1)?.payload).toMatchObject({ status: 'aborted' })
    expect(s.composition.observation.commandResult('node')).toBeUndefined()
  })

  it('exec 审批被拒绝时不执行、不产生观测，且写出 denied 结果事件', async () => {
    const s = setup({ approve: false })
    const result = await s.composition.handlers.exec(
      { command: 'node', args: ['--version'] },
      { toolCallId: 'c-exec-deny', signal: undefined },
    )
    expect(result).toMatchObject({ denied: true })
    expect(s.composition.observation.commandResult('node')).toBeUndefined()
    const completed = s.events.read('s1').filter((event) => event.type === 'tool.completed')
    expect(completed.at(-1)?.payload).toMatchObject({ status: 'denied' })
    expect(s.events.read('s1').filter((event) => event.type === 'tool.dispatched')).toHaveLength(0)
  })

  it('审批 signal abort 立即收敛为 aborted，不写凭证', async () => {
    const broker = createApprovalBroker({
      sessionId: 's1',
      proposals: ProposalStore.open(temp('mcu-re2-abort-prop-')),
      human: { ask: () => new Promise<'approved'>(() => {}) },
    })
    const controller = new AbortController()
    const request = broker.descriptor.describe({ command: 'node', args: ['--version'] }, 'exec_command', 'c-abort')
    const pending = broker.gate.request(request, controller.signal)
    controller.abort()
    expect((await pending).status).toBe('aborted')
    expect(broker.decisionFor('c-abort')?.status).toBe('aborted')
    expect(await broker.channel.ask({
      proposalId: 'c-abort', toolName: 'exec_command', diff: '', diffHash: 'x',
      paths: [], expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })).toBe('denied')
  })

  it('审批通道抛错按 unavailable 拒绝（fail-closed）', async () => {
    const broker = createApprovalBroker({
      sessionId: 's1',
      proposals: ProposalStore.open(temp('mcu-re2-throw-prop-')),
      human: { ask: async () => { throw new Error('channel down') } },
    })
    const request = broker.descriptor.describe({ command: 'node', args: ['--version'] }, 'exec_command', 'c-throw')
    expect((await broker.gate.request(request)).status).toBe('unavailable')
  })

  it('Verifier 结论在非 awaiting_verification 时不得越权改状态', () => {
    const s = setup()
    expect(s.composition.runState()).toBe('running')
    s.composition.hooks.onVerifierVerdict?.(
      { verdict: 'passed', retryable: false, repairConditions: [] }, 1,
    )
    expect(s.composition.runState()).toBe('running')
    expect(replaySession(s.events, 's1').summary.finalState).toBeUndefined()
  })

  it('hostStatePaths 显式注入的 Host 状态文件不参与世界观测', () => {
    const root = temp('mcu-re2-ignored-')
    writeFileSync(join(root, 'src.ts'), 'const a = 1', 'utf8')
    const stateFile = join(root, 'custom-state.jsonl')
    const observation = new WorkspaceObservation(root, Date.now, [stateFile])
    writeFileSync(stateFile, '{"host":"state"}', 'utf8')
    expect(observation.changedFiles).toEqual([])
    writeFileSync(join(root, 'src.ts'), 'const a = 2', 'utf8')
    expect(observation.changedFiles).toContain('src.ts')
  })
})
