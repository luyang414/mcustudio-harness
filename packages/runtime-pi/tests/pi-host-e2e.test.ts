import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SemanticEventStore, replaySession } from '@agent-desktop/event-store'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ApprovalLedger,
  createHostTools,
  openHostSession,
  type HostSessionHandle,
  type HostToolHandlers,
} from '../src/index.ts'
import { createFakeModel, type FakeModelHandle } from './fake-provider.ts'
import { descriptor } from './helpers.ts'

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

function setup(allowed = true) {
  const workspace = temp('mcu-real-e2e-ws-')
  mkdirSync(join(workspace, 'src'), { recursive: true })
  writeFileSync(join(workspace, 'src/main.c'), 'void main(void) {\n  delay(100);\n}\n', 'utf8')
  const events = SemanticEventStore.open(temp('mcu-real-e2e-evt-'))
  const calls: string[] = []
  const ledger = new ApprovalLedger()
  const approvals: Array<{ toolName: string; diff: string }> = []
  const handlers: HostToolHandlers = {
    propose: () => { calls.push('propose'); return { proposalId: 'p-1' } },
    apply: () => {
      calls.push('apply')
      writeFileSync(join(workspace, 'src/main.c'), 'void main(void) {\n  delay_ms(100);\n}\n', 'utf8')
      return { status: 'applied' }
    },
    exec: () => { calls.push('exec'); return { exitCode: 0 } },
    reportCompletion: () => { calls.push('report'); return { state: 'awaiting_verification' } },
  }
  const tools = createHostTools({ handlers, ledger })
  return {
    workspace, events, calls, ledger, approvals, tools,
    gate: {
      request: (request: { toolName: string; diff: string }) => {
        approvals.push({ toolName: request.toolName, diff: request.diff })
        return allowed ? { status: 'approved' as const } : { status: 'denied' as const }
      },
    },
  }
}

function baseSpec(s: ReturnType<typeof setup>, fake: FakeModelHandle, handlers: HostToolHandlers) {
  return {
    cwd: s.workspace,
    agentDir: join(s.workspace, 'agent'),
    sessionFile: join(s.workspace, 'session.jsonl'),
    sessionId: 's1',
    runId: 'run-1',
    systemPrompt: 'You are a task agent.',
    modelRuntime: fake.runtime,
    model: fake.model,
    handlers,
    sink: { append: (sessionId: string, type: never, payload: unknown) => s.events.append(sessionId, type, payload) },
    approval: s.gate,
    descriptor: descriptor(),
  }
}

const inertHandlers: HostToolHandlers = {
  propose: () => ({}), apply: () => ({}), exec: () => ({}), reportCompletion: () => ({}),
}

describe('真实 Pi 会话 E2E：session.prompt() 驱动完整事件链（阻断 9）', () => {
  it('模型直接回答 → 真实 turn_start/message_end/agent_settled，桥接写出合法语义事件', async () => {
    const fake = await createFakeModel([{ text: 'DONE' }])
    models.push(fake)
    const s = setup()
    const handle = await openHostSession({ ...baseSpec(s, fake, inertHandlers), mode: 'chat' })
    handles.push(handle)
    await handle.session.prompt('Say DONE.')
    const timeline = replaySession(s.events, 's1').timeline
    expect(timeline.some((entry) => entry.type === 'run.started')).toBe(true)
    expect(timeline.some((entry) => entry.type === 'model.responded')).toBe(true)
    // 正常 settle 不得写非法状态
    const bad = s.events.read('s1').filter(
      (event) => event.type === 'run.state_changed' && typeof (event.payload as Record<string, unknown>).from !== 'string',
    )
    expect(bad).toEqual([])
    expect(s.events.verify('s1').ok).toBe(true)
  })

  it('模型调用 propose_edit → 真实 tool_call 钩子放行，且 propose 零副作用不审批', async () => {
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'c-1', name: 'propose_edit', arguments: { path: 'src/main.c', diff: DIFF, expiresAt: new Date(Date.now() + 60_000).toISOString() } }] },
      { text: 'DONE' },
    ])
    models.push(fake)
    const s = setup()
    const handle = await openHostSession(baseSpec(s, fake, inertHandlers))
    handles.push(handle)
    await handle.session.prompt('Propose the edit.')
    expect(s.approvals).toHaveLength(0) // propose 不审批
    expect(s.events.verify('s1').ok).toBe(true)
  })

  it('审批拒绝 → 工具被 block，磁盘不变，审批内容含真实 diff', async () => {
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'c-1', name: 'apply_edit', arguments: { proposalId: 'p-1', diffHash: 'h', preconditionHash: null } }] },
      { text: 'BLOCKED' },
    ])
    models.push(fake)
    const s = setup(false)
    const handle = await openHostSession({
      ...baseSpec(s, fake, { ...inertHandlers, apply: () => { s.calls.push('apply'); return {} } }),
    })
    handles.push(handle)
    await handle.session.prompt('Apply the edit.')
    expect(s.calls).not.toContain('apply')
    expect(readFileSync(join(s.workspace, 'src/main.c'), 'utf8')).toContain('delay(100)')
    expect(s.approvals).toHaveLength(1)
    expect(s.approvals[0]?.diff).toContain('--- a/src/main.c')
    expect(s.events.verify('s1').ok).toBe(true)
  })

  it('chat 真实会话不暴露写工具、不产生 verifier.*（阻断 6）', async () => {
    const fake = await createFakeModel([{ text: 'DONE' }])
    models.push(fake)
    const s = setup()
    const handle = await openHostSession({ ...baseSpec(s, fake, inertHandlers), mode: 'chat' })
    handles.push(handle)
    await handle.session.prompt('Say DONE.')

    const active = [...handle.activeToolNames()].sort()
    expect(active).toEqual(['find', 'grep', 'ls', 'read'])
    for (const forbidden of ['propose_edit', 'apply_edit', 'exec_command', 'report_completion']) {
      expect(active).not.toContain(forbidden)
    }
    const types = s.events.read('s1').map((event) => event.type)
    expect(types).not.toContain('verifier.completed')
    expect(types).not.toContain('verifier.retried')
    expect(types).toContain('model.responded')
  })

  it('直接调用工具 execute 时 AbortSignal 真传到 handler（阻断 8）', async () => {
    const s = setup()
    const controller = new AbortController()
    let seenSignal: AbortSignal | undefined
    const tools = createHostTools({
      handlers: { ...inertHandlers, exec: (_input, ctx) => { seenSignal = ctx.signal; return { exitCode: 0 } } },
      ledger: s.ledger,
    })
    const params = { command: 'node', args: ['--version'] }
    s.ledger.approve('c-9', ApprovalLedger.hash(params))
    await tools.find((candidate) => candidate.name === 'exec_command')!.execute(
      'c-9', params, controller.signal, undefined, {} as never,
    )
    expect(seenSignal).toBe(controller.signal)
  })
})
