import { describe, expect, it } from 'vitest'
import { createEventBridge, createHostExtension, ApprovalLedger } from '../src/index.ts'
import type { ApprovalDecision, ApprovalRequest, HostStateHooks } from '../src/index.ts'
import { descriptor, fakeEvent } from './helpers.ts'

interface Captured {
  handlers: Map<string, (event: unknown) => unknown>
  events: Array<{ type: string; payload: Record<string, unknown> }>
  hooks: HostStateHooks
  seenRequests: ApprovalRequest[]
  approvalSignals: Array<AbortSignal | undefined>
  hookCalls: string[]
}

function capture(options: {
  decision?: ApprovalDecision
  noDescriptor?: boolean
  approvalTimeoutMs?: number
  delayMs?: number
  verifier?: { verdict: 'passed' | 'partial' | 'failed'; retryable: boolean; repairConditions: string[] }
  maxAttempts?: number
} = {}) {
  const state: Captured = {
    handlers: new Map(), events: [], seenRequests: [], approvalSignals: [], hookCalls: [],
    hooks: {
      onApprovalRequested: () => { state.hookCalls.push('requested') },
      onApprovalDecided: () => { state.hookCalls.push('decided') },
      onVerifierVerdict: () => { state.hookCalls.push('verifier') },
      onChatTurn: () => { state.hookCalls.push('chat-turn') },
      onChatSettled: () => { state.hookCalls.push('chat-settled') },
    },
  }
  const ledger = new ApprovalLedger()
  const pi = {
    on: (name: string, handler: (event: unknown) => unknown) => {
      state.handlers.set(name, handler)
      return () => {}
    },
  }
  const extension = createHostExtension({
    sessionId: 's1',
    runId: 'run-1',
    sink: {
      append: (_id: string, type: string, payload: Record<string, unknown>) => {
        state.events.push({ type, payload })
      },
    },
    ledger,
    ...(options.noDescriptor === true ? {} : { descriptor: descriptor() }),
    approval: {
      request: async (request: ApprovalRequest, signal?: AbortSignal) => {
        state.seenRequests.push(request)
        state.approvalSignals.push(signal)
        if (options.delayMs) await new Promise((done) => setTimeout(done, options.delayMs))
        return options.decision ?? { status: 'approved' }
      },
    },
    hooks: state.hooks,
    ...(options.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: options.approvalTimeoutMs }),
    ...(options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }),
    ...(options.verifier === undefined
      ? {}
      : { verifier: { verify: () => options.verifier! } }),
  })
  ;(extension as (api: typeof pi) => void)(pi)
  return { ...state, ledger }
}

const applyEvent = (proposalId = 'p-1') => ({
  type: 'tool_call', toolName: 'apply_edit', toolCallId: 'c-1',
  input: { proposalId, diffHash: 'h', preconditionHash: null },
})

describe('审批内容真实与 fail-closed（阻断 2）', () => {
  it('审批请求带真实 diff / paths / diffHash / proposalId，不是空请求', async () => {
    const state = capture()
    const result = await state.handlers.get('tool_call')!(applyEvent())
    expect(result).toBeUndefined()
    expect(state.seenRequests).toHaveLength(1)
    const request = state.seenRequests[0]!
    expect(request.toolName).toBe('apply_edit')
    expect(request.proposalId).toBe('p-1')
    expect(request.diff).toContain('--- a/src/main.c')
    expect(request.paths).toContain('src/main.c')
    expect(request.diffHash).toBeTruthy()
    expect(request.evidenceRef).toBeTruthy()
    expect(state.hookCalls).toEqual(['requested', 'decided'])
  })

  it('exec_command 的 command/args 进入审批请求', async () => {
    const state = capture()
    await state.handlers.get('tool_call')!({
      type: 'tool_call', toolName: 'exec_command', toolCallId: 'c-2',
      input: { command: 'pnpm', args: ['test'] },
    })
    expect(state.seenRequests[0]).toMatchObject({ command: 'pnpm', args: ['test'], toolName: 'exec_command' })
  })

  it('审批超时 = 拒绝，且不记账', async () => {
    const state = capture({ approvalTimeoutMs: 10, delayMs: 100 })
    const result = await state.handlers.get('tool_call')!(applyEvent())
    expect(result).toMatchObject({ block: true })
    expect(String((result as { reason: string }).reason)).toContain('timeout')
    expect(state.ledger.size).toBe(0)
    expect(state.approvalSignals[0]?.aborted).toBe(true)
    expect(state.events.some((entry) => entry.type === 'error')).toBe(false)
  })

  it('审批通道抛错 → 拒绝（fail-closed），且不记账', async () => {
    const state = capture()
    const extension = createHostExtension({
      sessionId: 's', runId: 'r', sink: { append: () => {} },
      ledger: state.ledger, descriptor: descriptor(),
      approval: { request: () => { throw new Error('channel down') } },
    })
    const handlers = new Map<string, (event: unknown) => unknown>()
    const pi = { on: (name: string, h: (event: unknown) => unknown) => { handlers.set(name, h); return () => {} } }
    ;(extension as (api: typeof pi) => void)(pi)
    const result = await handlers.get('tool_call')!(applyEvent())
    expect(result).toMatchObject({ block: true })
    expect(state.ledger.size).toBe(0)
  })

  it('缺少 descriptor 时拒绝执行并写 error，绝不盲批', async () => {
    const state = capture({ noDescriptor: true })
    const result = await state.handlers.get('tool_call')!(applyEvent())
    expect(result).toMatchObject({ block: true })
    expect(state.events.some((entry) => entry.type === 'error' && entry.payload.code === 'approval-describe-failed')).toBe(true)
    expect(state.seenRequests).toHaveLength(0)
    expect(state.hookCalls).toContain('decided')
  })

  it('denied 不记账且 hooks 收到决策', async () => {
    const state = capture({ decision: { status: 'denied' } })
    const result = await state.handlers.get('tool_call')!(applyEvent())
    expect(result).toMatchObject({ block: true })
    expect(state.ledger.size).toBe(0)
    expect(state.hookCalls).toEqual(['requested', 'decided'])
  })

  it('propose_edit 不审批、不写 tool.proposed（由 ApprovalService 唯一写入）', async () => {
    const state = capture()
    const result = await state.handlers.get('tool_call')!({
      type: 'tool_call', toolName: 'propose_edit', toolCallId: 'c-3', input: { path: 'a' },
    })
    expect(result).toBeUndefined()
    expect(state.seenRequests).toHaveLength(0)
    expect(state.events.filter((entry) => entry.type === 'tool.proposed')).toHaveLength(0)
    expect(state.events.filter((entry) => entry.type === 'approval.requested')).toHaveLength(0)
  })
})

describe('事件单一真源与验证钩子（阻断 3/7）', () => {
  it('tool_call 全程不写任何生命周期事件，消除双写', async () => {
    const state = capture()
    await state.handlers.get('tool_call')!(applyEvent())
    const lifecycle = state.events.filter((entry) =>
      ['tool.proposed', 'approval.requested', 'approval.decided', 'tool.dispatched', 'tool.completed'].includes(entry.type),
    )
    expect(lifecycle).toEqual([])
  })

  it('agent_before_settle 写 verifier.completed，失败且可重试时返回 continuation', async () => {
    const state = capture({ verifier: { verdict: 'failed', retryable: true, repairConditions: ['recompile must pass'] } })
    const result = await state.handlers.get('agent_before_settle')!({ type: 'agent_before_settle', entries: [] })
    expect(result).toMatchObject({ continue: true })
    expect(JSON.stringify(result)).toContain('recompile must pass')
    expect(state.events.map((entry) => entry.type)).toContain('verifier.completed')
    expect(state.events.map((entry) => entry.type)).toContain('verifier.retried')
    expect(state.hookCalls).toContain('verifier')
  })

  it('verifier passed 后不再重复验证或请求 continuation', async () => {
    const state = capture({ verifier: { verdict: 'passed', retryable: false, repairConditions: [] } })
    const handler = state.handlers.get('agent_before_settle')!
    expect(await handler({ entries: [] })).toBeUndefined()
    expect(await handler({ entries: [] })).toBeUndefined()
    expect(state.events.filter((entry) => entry.type === 'verifier.completed')).toHaveLength(1)
  })

  it('预算耗尽后不再请求 continuation', async () => {
    const state = capture({ verifier: { verdict: 'failed', retryable: true, repairConditions: ['x'] }, maxAttempts: 1 })
    expect(await state.handlers.get('agent_before_settle')!({ entries: [] })).toBeUndefined()
    expect(state.events.filter((entry) => entry.type === 'verifier.retried')).toHaveLength(0)
  })

  it('chat 模式不产生验证类事件', async () => {
    const state = capture({ verifier: { verdict: 'failed', retryable: true, repairConditions: ['x'] } })
    const extension = createHostExtension({
      sessionId: 's', runId: 'r', sink: { append: () => {} }, ledger: state.ledger,
      descriptor: descriptor(), approval: { request: () => ({ status: 'approved' }) },
      verifier: { verify: () => ({ verdict: 'failed', retryable: true, repairConditions: ['x'] }) }, mode: 'chat',
    })
    const handlers = new Map<string, (event: unknown) => unknown>()
    const pi = { on: (name: string, h: (event: unknown) => unknown) => { handlers.set(name, h); return () => {} } }
    ;(extension as (api: typeof pi) => void)(pi)
    expect(await handlers.get('agent_before_settle')!({ entries: [] })).toBeUndefined()
  })
})

describe('事件桥接与 chat 钩子（阻断 4/6）', () => {
  it('turn_start 触发 chat 轮次，agent_settled 触发 chat 收敛', () => {
    const state = capture()
    const bridge = createEventBridge({
      sessionId: 's', runId: 'r', sink: { append: () => {} }, ledger: state.ledger,
      approval: { request: () => ({ status: 'approved' }) }, descriptor: descriptor(), hooks: state.hooks,
    })
    bridge(fakeEvent('turn_start', { turnIndex: 0 }))
    bridge(fakeEvent('agent_settled', { aborted: true }))
    expect(state.hookCalls).toContain('chat-turn')
    expect(state.hookCalls).toContain('chat-settled')
  })

  it('正常 settle 不写非法 run.state_changed，启动扫描不误判', () => {
    const written: Array<{ type: string; payload: Record<string, unknown> }> = []
    const bridge = createEventBridge({
      sessionId: 's', runId: 'run-1', sink: { append: (_id, type, payload) => written.push({ type, payload }) },
      ledger: new ApprovalLedger(), approval: { request: () => ({ status: 'approved' }) }, descriptor: descriptor(),
    })
    bridge(fakeEvent('agent_start'))
    bridge(fakeEvent('agent_settled', { aborted: false }))
    const stateChanges = written.filter((entry) => entry.type === 'run.state_changed')
    expect(stateChanges).toEqual([])
  })
})
