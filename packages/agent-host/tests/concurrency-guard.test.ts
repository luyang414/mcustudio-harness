/** 并发重入与审批期间取消：两条路径都不能产生第二次副作用。 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import { ProposalStore } from '@agent-desktop/proposal-store'
import { toolsForMode } from '@agent-desktop/tool-registry'
import type { SuccessContract } from '@agent-desktop/verifier'
import { afterEach, describe, expect, it } from 'vitest'
import { createHostComposition, type HostComposition, type McpToolSource } from '../src/index.ts'

const CTX = { toolCallId: 'call-1', signal: undefined as AbortSignal | undefined }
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
      // 宿主删除保护可能拦截
    }
  }
})

const contract: SuccessContract = {
  id: 'contract.guard',
  version: 1,
  items: [{ id: 'noop', description: '占位', required: false, check: { kind: 'workspace-change', minChangedFiles: 1 } }],
}

interface SetupOptions {
  approve?: () => Promise<'approved' | 'denied'>
  withMcp?: boolean
}

function setup(options: SetupOptions = {}) {
  const workspace = temp('mcu-guard-ws-')
  mkdirSync(join(workspace, 'src'), { recursive: true })
  writeFileSync(join(workspace, 'src/main.c'), 'void main(void) {}\n', 'utf8')
  const events = SemanticEventStore.open(join(workspace, '.events'))
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const source: McpToolSource = {
    tools: [{
      name: 'mcp__guard__echo',
      serverId: 'guard',
      tool: 'echo',
      description: '回显',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    }],
    async call(name, args) {
      calls.push({ name, args })
      return { serverId: 'guard', tool: 'echo', isError: false, content: ['ok'], durationMs: 1 }
    },
    health: () => [{ id: 'guard', status: 'connected', toolCount: 1 }],
    revision: () => [{ name: 'guard', configVersion: 'mcp-0123456789abcdef' }],
  }
  const approvals: string[] = []
  const registry = toolsForMode('task')
  const composition: HostComposition = createHostComposition({
    workspaceRoot: workspace,
    sessionId: 's1',
    runId: 'run-1',
    events,
    proposals: ProposalStore.open(join(workspace, '.proposals')),
    policy: new PolicyEngine(registry, { workspaceRoot: workspace }),
    registry,
    channel: {
      async ask(prompt) {
        approvals.push(prompt.toolName)
        return options.approve === undefined ? 'approved' : options.approve()
      },
    },
    commandAllowlist: ['node'],
    contract,
    ...(options.withMcp === true ? { mcp: source } : {}),
  })
  const dispatched = (toolName: string) =>
    events.read('s1')
      .filter((event) => event.type === 'tool.dispatched')
      .map((event) => event.payload as Record<string, unknown>)
      .filter((payload) => payload.toolName === toolName)
  return { workspace, composition, calls, approvals, dispatched }
}

describe('执行去重：并发重入只能产生一次副作用', () => {
  it('exec：同一 toolCallId 并发进入，只有一个真正执行', async () => {
    const s = setup({ approve: async () => {
      await new Promise((done) => setTimeout(done, 40))
      return 'approved'
    } })
    const [first, second] = await Promise.all([
      s.composition.handlers.exec({ command: 'node', args: ['--version'] }, CTX) as Promise<Record<string, unknown>>,
      s.composition.handlers.exec({ command: 'node', args: ['--version'] }, CTX) as Promise<Record<string, unknown>>,
    ])
    const results = [first, second]
    expect(results.filter((result) => result.exitCode === 0)).toHaveLength(1)
    expect(results.filter((result) => String(result.reason ?? '').includes('already in progress'))).toHaveLength(1)
    expect(s.dispatched('exec_command')).toHaveLength(1)
  })

  it('MCP：同一 toolCallId 并发进入，源只被调用一次', async () => {
    const s = setup({ withMcp: true, approve: async () => {
      await new Promise((done) => setTimeout(done, 40))
      return 'approved'
    } })
    const tool = s.composition.externalTools[0]
    if (tool === undefined) throw new Error('mcp tool missing')
    const [first, second] = await Promise.all([
      tool.execute({ text: 'a' }, CTX) as Promise<Record<string, unknown>>,
      tool.execute({ text: 'a' }, CTX) as Promise<Record<string, unknown>>,
    ])
    expect(s.calls).toHaveLength(1)
    expect([first, second].filter((result) => String(result.reason ?? '').includes('already in progress'))).toHaveLength(1)
    expect(s.dispatched('mcp__guard__echo')).toHaveLength(1)
  })
})

describe('审批等待期间取消：批准后不得再派发', () => {
  it('MCP：Run 取消后即使审批被批准也不调用外部源', async () => {
    let release: ((decision: 'approved') => void) | undefined
    const gate = new Promise<'approved'>((resolve) => {
      release = resolve
    })
    const s = setup({ withMcp: true, approve: () => gate })
    const tool = s.composition.externalTools[0]
    if (tool === undefined) throw new Error('mcp tool missing')

    const pending = tool.execute({ text: 'x' }, CTX) as Promise<Record<string, unknown>>
    for (let index = 0; index < 100 && s.approvals.length === 0; index += 1) {
      await new Promise((done) => setTimeout(done, 5))
    }
    expect(s.approvals).toEqual(['mcp__guard__echo'])

    s.composition.host.cancel()
    release?.('approved')
    const result = await pending
    expect(result).toMatchObject({ denied: true })
    expect(s.calls).toEqual([])
    expect(s.dispatched('mcp__guard__echo')).toEqual([])
  })
})
