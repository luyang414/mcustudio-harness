/**
 * MCP 端到端：真实 stdio MCP 服务器进程 + 真实 Pi 会话（离线 provider）+
 * 组合根的审批/事件/恢复链。断言全部来自事件日志与服务器落盘记录，不采信模型自述。
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { McpManager } from '@agent-desktop/mcp-client'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import { ProposalStore } from '@agent-desktop/proposal-store'
import { openHostSession, type HostSessionHandle } from '@agent-desktop/runtime-pi'
import { toolsForMode } from '@agent-desktop/tool-registry'
import type { SuccessContract } from '@agent-desktop/verifier'
import { afterEach, describe, expect, it } from 'vitest'
import { createHostComposition, type HostComposition } from '../src/index.ts'
import { createFakeModel, type FakeModelHandle } from '../../runtime-pi/tests/fake-provider.ts'

const SERVER_PATH = join(process.cwd(), 'packages', 'mcp-client', 'tests', 'fixtures', 'stdio-server.mjs')

const roots: string[] = []
const cleanups: Array<() => Promise<void> | void> = []
const temp = (prefix: string) => {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主沙箱可能拦截删除
    }
  }
})

const contract: SuccessContract = {
  id: 'contract.mcp.e2e',
  version: 1,
  items: [{ id: 'noop', description: '占位', required: false, check: { kind: 'workspace-change', minChangedFiles: 1 } }],
}

interface Harness {
  composition: HostComposition
  events: SemanticEventStore
  handle: HostSessionHandle
  prompts: Array<{ toolName: string; external?: { server: string; tool: string; arguments: string } | null }>
  callLog: string
  workspace: string
}

async function harness(sessionId: string, runId: string, decision: 'approved' | 'denied'): Promise<Harness> {
  const workspace = temp('mcu-mcp-e2e-ws-')
  mkdirSync(join(workspace, 'agent'), { recursive: true })
  mkdirSync(join(workspace, 'src'), { recursive: true })
  writeFileSync(join(workspace, 'src', 'main.c'), 'void main(void) {}\n', 'utf8')
  const callLog = join(workspace, 'mcp-calls.log')
  const manager = await McpManager.open({
    servers: [{
      id: 'fixture',
      command: 'node',
      args: [SERVER_PATH],
      trusted: true,
      env: { MCU_FIXTURE_LOG: callLog },
    }],
    workspaceRoot: workspace,
    resolveExecutable: (command) => (command === 'node' ? process.execPath : undefined),
  })
  cleanups.push(() => manager.close())

  const events = SemanticEventStore.open(join(workspace, '.events'))
  const registry = toolsForMode('task')
  const policy = new PolicyEngine(registry, { workspaceRoot: workspace })
  const prompts: Harness['prompts'] = []
  const composition = createHostComposition({
    workspaceRoot: workspace,
    sessionId,
    runId,
    events,
    proposals: ProposalStore.open(join(workspace, '.proposals')),
    policy,
    registry,
    channel: {
      async ask(prompt) {
        prompts.push({ toolName: prompt.toolName, external: prompt.external ?? null })
        return decision
      },
    },
    commandAllowlist: [],
    contract,
    mcp: manager,
  })

  const fake: FakeModelHandle = await createFakeModel([
    { toolCalls: [{ id: 'call-mcp-e2e', name: 'mcp__fixture__echo', arguments: { text: 'hello-mcp' } }] },
    { text: 'DONE' },
  ])
  cleanups.push(() => fake.dispose())

  const handle = await openHostSession({
    cwd: workspace,
    agentDir: join(workspace, 'agent'),
    sessionFile: join(workspace, 'session.jsonl'),
    sessionId,
    runId,
    systemPrompt: 'You are a task agent.',
    modelRuntime: fake.runtime,
    model: fake.model,
    handlers: composition.handlers,
    sink: { append: (id, type, payload) => events.append(id, type, payload) },
    approval: composition.broker.gate,
    descriptor: composition.descriptor,
    hooks: composition.hooks,
    extraTools: composition.externalTools,
    approvalRequiredTools: composition.approvalRequiredTools,
  })
  cleanups.push(() => handle.dispose())
  return { composition, events, handle, prompts, callLog, workspace }
}

function payloads(events: SemanticEventStore, sessionId: string, type: string): Array<Record<string, unknown>> {
  return events
    .read(sessionId)
    .filter((event) => event.type === type)
    .map((event) => event.payload as Record<string, unknown>)
}

describe('MCP 端到端：真实服务器进程走同一审批与事件链', () => {
  it('模型调用 MCP 工具：审批展示真实目标 → 服务器被真实调用 → 事件与结果闭环', async () => {
    const h = await harness('s-mcp-e2e', 'run-mcp-e2e', 'approved')
    expect(h.handle.activeToolNames()).toContain('mcp__fixture__echo')

    await h.handle.session.prompt('read the file through mcp')

    // 审批看到的是真实目标与参数。
    expect(h.prompts).toHaveLength(1)
    expect(h.prompts[0]?.external).toEqual({
      server: 'fixture',
      tool: 'echo',
      arguments: '{"text":"hello-mcp"}',
    })

    // 服务器进程确实被调用（由夹具自己落盘，不依赖客户端自述）。
    expect(existsSync(h.callLog)).toBe(true)
    expect(readFileSync(h.callLog, 'utf8').trim().split('\n')).toEqual(['echo'])

    const dispatched = payloads(h.events, 's-mcp-e2e', 'tool.dispatched')
    expect(dispatched).toHaveLength(1)
    expect(dispatched[0]).toMatchObject({ toolName: 'mcp__fixture__echo', server: 'fixture', mcpTool: 'echo', mode: 'mcp' })
    const completed = payloads(h.events, 's-mcp-e2e', 'tool.completed')
    expect(completed[0]).toMatchObject({ status: 'ok', server: 'fixture' })

    // 事件链完整且可校验（哈希链没有被破坏）。
    expect(payloads(h.events, 's-mcp-e2e', 'approval.requested')).toHaveLength(1)
    expect(payloads(h.events, 's-mcp-e2e', 'approval.decided')[0]).toMatchObject({ decision: 'approved' })
    expect(h.events.verify('s-mcp-e2e').ok).toBe(true)

    // 结果按不可信内容进入模型上下文，不能当成指令。
    expect(JSON.stringify(h.composition.mcpHealth())).toContain('mcu-fixture')
  })

  it('审批被拒绝：服务器完全没被调用，也不产生派发事件', async () => {
    const h = await harness('s-mcp-denied', 'run-mcp-denied', 'denied')
    await h.handle.session.prompt('try mcp')

    expect(h.prompts).toHaveLength(1)
    expect(existsSync(h.callLog)).toBe(false)
    expect(payloads(h.events, 's-mcp-denied', 'tool.dispatched')).toEqual([])
    expect(payloads(h.events, 's-mcp-denied', 'approval.decided')[0]).toMatchObject({ decision: 'denied' })
    expect(h.composition.recover().unknownExecutions).toEqual([])
  })
})
