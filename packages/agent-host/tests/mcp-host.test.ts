import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import { ProposalStore } from '@agent-desktop/proposal-store'
import { toolsForMode } from '@agent-desktop/tool-registry'
import type { SuccessContract } from '@agent-desktop/verifier'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createHostComposition,
  type HostComposition,
  type McpCallOutcome,
  type McpToolSource,
} from '../src/index.ts'

const CTX = { toolCallId: 'call-mcp-1', signal: undefined as AbortSignal | undefined }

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

const contract: SuccessContract = {
  id: 'contract.mcp',
  version: 1,
  items: [{ id: 'noop', description: '无副作用占位', required: false, check: { kind: 'workspace-change', minChangedFiles: 1 } }],
}

interface FakeSource extends McpToolSource {
  calls: Array<{ name: string; args: Record<string, unknown> }>
  behaviour: 'ok' | 'tool-error' | 'transport-failure' | 'abort'
}

function fakeSource(): FakeSource {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const source: FakeSource = {
    calls,
    behaviour: 'ok',
    tools: [{
      name: 'mcp__fixture__echo',
      serverId: 'fixture',
      tool: 'echo',
      description: '回显文本',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
        additionalProperties: false,
      },
    }],
    async call(name: string, args: Record<string, unknown>): Promise<McpCallOutcome> {
      calls.push({ name, args })
      if (source.behaviour === 'transport-failure') {
        throw Object.assign(new Error('mcp server connection closed'), { code: 'transport-closed' })
      }
      if (source.behaviour === 'abort') {
        throw Object.assign(new Error('mcp call aborted'), { code: 'aborted' })
      }
      return {
        serverId: 'fixture',
        tool: 'echo',
        isError: source.behaviour === 'tool-error',
        content: [String(args.text ?? '')],
        durationMs: 3,
      }
    },
    health: () => [{ id: 'fixture', status: 'connected', toolCount: 1, serverName: 'fake' }],
    revision: () => [{ name: 'fixture', configVersion: 'mcp-0123456789abcdef' }],
  }
  return source
}

interface SetupOptions {
  mcp?: McpToolSource | undefined
  approve?: boolean
  channel?: 'auto' | 'deny'
  mode?: 'task' | 'chat'
}

function setup(options: SetupOptions = {}): {
  composition: HostComposition
  events: SemanticEventStore
  policy: PolicyEngine
  registry: ReturnType<typeof toolsForMode>
  prompts: Array<{ toolName: string; external?: { server: string; tool: string; arguments: string } | null }>
  workspace: string
  source: McpToolSource
} {
  const workspace = temp('mcu-mcp-host-ws-')
  mkdirSync(join(workspace, 'src'), { recursive: true })
  writeFileSync(join(workspace, 'src/main.c'), 'void main(void) {}\n', 'utf8')
  const events = SemanticEventStore.open(join(workspace, '.events'))
  const proposals = ProposalStore.open(join(workspace, '.proposals'))
  const registry = toolsForMode(options.mode ?? 'task')
  const policy = new PolicyEngine(registry, { workspaceRoot: workspace })
  const prompts: Array<{ toolName: string; external?: { server: string; tool: string; arguments: string } | null }> = []
  const source = options.mcp === undefined ? fakeSource() : options.mcp
  const composition = createHostComposition({
    workspaceRoot: workspace,
    sessionId: 's-mcp',
    runId: 'run-mcp',
    events,
    proposals,
    policy,
    registry,
    channel: {
      async ask(prompt) {
        prompts.push({
          toolName: prompt.toolName,
          external: prompt.external ?? null,
        })
        return options.channel === 'deny' ? 'denied' : 'approved'
      },
    },
    commandAllowlist: [],
    contract,
    ...(options.mode === undefined ? {} : { mode: options.mode }),
    ...(source === undefined ? {} : { mcp: source }),
  })
  return { composition, events, policy, registry, prompts, workspace, source }
}

function eventsOf(events: SemanticEventStore, type: string): Array<Record<string, unknown>> {
  return events
    .read('s-mcp')
    .filter((event) => event.type === type)
    .map((event) => event.payload as Record<string, unknown>)
}

describe('MCP 接入组合根：策略、审批与事件链', () => {
  it('MCP 工具注册为 exec 类：策略层要求审批，而不是 unknown-tool', () => {
    const { composition, policy, registry } = setup({})
    expect(composition.approvalRequiredTools).toEqual(['mcp__fixture__echo'])
    expect(composition.externalTools.map((tool) => tool.name)).toEqual(['mcp__fixture__echo'])
    expect(composition.externalTools[0]?.parameters).toMatchObject({ required: ['text'] })
    // 与 PolicyEngine 共用同一个注册表实例：策略层看到的是 exec 类，不是未知工具。
    expect(registry.kindOf('mcp__fixture__echo')).toBe('exec')
    expect(policy.decide({ toolName: 'mcp__fixture__echo' })).toMatchObject({
      action: 'require_approval',
      rule: 'approval-required:exec',
    })
    expect(policy.decide({ toolName: 'mcp__fixture__missing' })).toMatchObject({ action: 'deny', rule: 'unknown-tool' })
  })

  it('chat 模式拒绝挂载 MCP；缺少共享注册表也拒绝（否则策略静默失效）', () => {
    expect(() => setup({ mode: 'chat' })).toThrow('chat mode does not support mcp tools')
    const workspace = temp('mcu-mcp-reg-')
    expect(() => createHostComposition({
      workspaceRoot: workspace,
      sessionId: 's',
      runId: 'r',
      events: SemanticEventStore.open(join(workspace, '.events')),
      proposals: ProposalStore.open(join(workspace, '.proposals')),
      policy: new PolicyEngine(toolsForMode('task'), { workspaceRoot: workspace }),
      channel: { ask: async () => 'approved' },
      commandAllowlist: [],
      contract,
      mcp: fakeSource(),
    })).toThrow('mcp requires the shared tool registry used by PolicyEngine')
  })

  it('审批通过后调用真实源，写 tool.dispatched 与 tool.completed，并对拒绝路径不派发', async () => {
    const { composition, events, prompts, source } = setup({})
    const result = await composition.externalTools[0]?.execute({ text: 'hello' }, CTX)
    expect(result).toMatchObject({ server: 'fixture', tool: 'echo', isError: false, content: ['hello'] })
    expect((source as FakeSource).calls).toEqual([{ name: 'mcp__fixture__echo', args: { text: 'hello' } }])

    const dispatched = eventsOf(events, 'tool.dispatched')
    expect(dispatched).toHaveLength(1)
    expect(dispatched[0]).toMatchObject({ toolName: 'mcp__fixture__echo', server: 'fixture', mcpTool: 'echo', mode: 'mcp' })
    const completed = eventsOf(events, 'tool.completed')
    expect(completed[0]).toMatchObject({ status: 'ok', server: 'fixture' })

    // 审批展示的是真实目标与参数，不是空 diff。
    expect(prompts[0]?.external).toEqual({
      server: 'fixture',
      tool: 'echo',
      arguments: '{"text":"hello"}',
    })
  })

  it('审批被拒绝：不派遣、不调用源，记录 denied 终态', async () => {
    const { composition, events, source } = setup({ channel: 'deny' })
    const result = await composition.externalTools[0]?.execute({ text: 'nope' }, CTX)
    expect(result).toMatchObject({ denied: true })
    expect((source as FakeSource).calls).toEqual([])
    expect(eventsOf(events, 'tool.dispatched')).toEqual([])
    expect(eventsOf(events, 'tool.completed')[0]).toMatchObject({ status: 'denied' })
  })

  it('工具级错误按已完成记录，不当作结果未知', async () => {
    const { composition, events, source } = setup({})
    ;(source as FakeSource).behaviour = 'tool-error'
    const result = await composition.externalTools[0]?.execute({ text: 'x' }, CTX)
    expect(result).toMatchObject({ isError: true })
    expect(eventsOf(events, 'tool.completed')[0]).toMatchObject({ status: 'tool-error' })
    expect(composition.recover().unknownExecutions).toEqual([])
  })

  it('连接失败：不写终态、登记未知，且同一 toolCallId 不再自动重试', async () => {
    const { composition, events, source } = setup({})
    ;(source as FakeSource).behaviour = 'transport-failure'
    const result = await composition.externalTools[0]?.execute({ text: 'x' }, CTX)
    expect(result).toMatchObject({ denied: true })
    const errors = eventsOf(events, 'error')
    expect(errors[0]).toMatchObject({ code: 'mcp-call-failed', failure: 'transport-closed' })
    expect(eventsOf(events, 'tool.completed')).toEqual([])
    expect(composition.recover().unknownExecutions).toEqual(['call-mcp-1'])

    const before = (source as FakeSource).calls.length
    const retry = await composition.externalTools[0]?.execute({ text: 'x' }, CTX)
    expect(retry).toMatchObject({ denied: true })
    expect((source as FakeSource).calls).toHaveLength(before)
  })

  it('取消：按 unknown 收敛，返回 aborted 且不写 completed', async () => {
    const { composition, events, source } = setup({})
    ;(source as FakeSource).behaviour = 'abort'
    const result = await composition.externalTools[0]?.execute({ text: 'x' }, CTX)
    expect(result).toMatchObject({ aborted: true })
    expect(eventsOf(events, 'error')[0]).toMatchObject({ code: 'mcp-call-aborted' })
    expect(eventsOf(events, 'tool.completed')).toEqual([])
  })

  it('同一 toolCallId 幂等：重复调用只打一次源，换 payload 直接拒绝', async () => {
    const { composition, source } = setup({})
    const first = await composition.externalTools[0]?.execute({ text: 'hello' }, CTX)
    const second = await composition.externalTools[0]?.execute({ text: 'hello' }, CTX)
    expect(second).toEqual(first)
    expect((source as FakeSource).calls).toHaveLength(1)
    const reused = await composition.externalTools[0]?.execute({ text: 'other' }, CTX)
    expect(reused).toMatchObject({ denied: true, reason: 'toolCallId reused with a different payload' })
  })

  it('健康状态与配置版本透出给 UI/审计', () => {
    const { composition } = setup({})
    expect(composition.mcpHealth()).toEqual([{ id: 'fixture', status: 'connected', toolCount: 1, serverName: 'fake' }])
    expect(composition.mcpRevision()).toEqual([{ name: 'fixture', configVersion: 'mcp-0123456789abcdef' }])
  })

  it('未配置 MCP 时健康状态为空，组合根行为不变', () => {
    const workspace = temp('mcu-no-mcp-')
    const registry = toolsForMode('task')
    const composition = createHostComposition({
      workspaceRoot: workspace,
      sessionId: 's',
      runId: 'r',
      events: SemanticEventStore.open(join(workspace, '.events')),
      proposals: ProposalStore.open(join(workspace, '.proposals')),
      policy: new PolicyEngine(registry, { workspaceRoot: workspace }),
      registry,
      channel: { ask: async () => 'approved' },
      commandAllowlist: [],
      contract,
    })
    expect(composition.mcpHealth()).toEqual([])
    expect(composition.externalTools).toEqual([])
    expect(composition.approvalRequiredTools).toEqual([])
  })
})
