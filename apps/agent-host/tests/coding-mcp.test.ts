import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mcpServerConfigHash, type McpServerConfig } from '@agent-desktop/mcp-client'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()
const SERVER_PATH = join(process.cwd(), 'packages', 'mcp-client', 'tests', 'fixtures', 'stdio-server.mjs')

/** 模拟 Main 在用户确认后写入的用户级 MCP 授权（工作区外）。 */
function trustEnv(root: string, configPath: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const directory = mkdtempSync(join(tmpdir(), 'agent-mcp-trust-'))
  const servers = (JSON.parse(readFileSync(configPath, 'utf8')) as { servers: McpServerConfig[] }).servers
  const workspaceId = `workspace-${createHash('sha256').update(process.platform === 'win32' ? root.toLowerCase() : root).digest('hex')}`
  writeFileSync(join(directory, 'mcp-trust.json'), JSON.stringify({ version: 1,
    grants: servers.map(server => ({ workspaceId, serverId: server.id, configHash: mcpServerConfigHash(server) })) }))
  return { ...process.env, ...extra, MCU_MCP_CONFIG: configPath, MCU_PREFERENCE_DIR: directory }
}

describe('Coding MCP 接入', () => {
  it('initializes MCP when a healthy member replaces an unavailable startup preset', async () => {
    const root = fixture.temp()
    const state = join(root, '.mcu-desktop')
    mkdirSync(join(state, 'config'), { recursive: true })
    const configPath = join(state, 'mcp.json')
    writeFileSync(configPath, JSON.stringify({ servers: [{
      id: 'fixture', command: 'node', args: [SERVER_PATH], trusted: true, enabled: true,
    }] }))
    writeFileSync(join(state, 'config', 'sessions.json'), JSON.stringify([
      { id: 'broken', name: 'Broken', agentPreset: 'knowledge', blank: true },
      { id: 'healthy', name: 'Healthy', agentPreset: 'mcu', blank: true },
    ]))
    const service = await fixture.open(root, undefined, { sessionId: 'broken', env: trustEnv(root, configPath) })
    await service.start()
    expect(service.snapshot().session).toMatchObject({ status: 'failed', reason: 'agent-preset-unavailable' })
    expect(service.snapshot().mcp).toEqual([])
    expect(await service.switchSessionDetailed('healthy')).toMatchObject({ ok: true })
    expect(service.snapshot().mcp).toMatchObject([{ id: 'fixture', status: 'connected' }])
  })

  it('降权撤销在途 MCP 审批，迟到批准不执行', async () => {
    const root = fixture.temp()
    const callLog = join(root, 'mcp-calls.log')
    mkdirSync(join(root, '.mcu-desktop'), { recursive: true })
    const configPath = join(root, '.mcu-desktop', 'mcp.json')
    writeFileSync(configPath, JSON.stringify({ servers: [{
      id: 'fixture', command: 'node', args: [SERVER_PATH], trusted: true, enabled: true, env: { MCU_FIXTURE_LOG: callLog },
    }] }))
    const requests: unknown[] = []
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'old', name: 'mcp__fixture__echo', arguments: { text: 'never' } }] }, { text: 'done' },
    ], { env: trustEnv(root, configPath), requests })
    await service.start()
    const running = service.prompt('start MCP')
    await expect.poll(() => service.snapshot().pending[0]).toBeDefined()
    const { id } = service.snapshot().pending[0]!
    const lowered = service.setPermissionMode('read-only')
    expect(service.decide(id, 'approved')).toBe(false)
    expect(await lowered).toBe(true)
    await running
    await expect.poll(() => service.activeTasks()).toHaveLength(0)
    await service.prompt('continue read-only')
    expect(requests).toHaveLength(2)
    const { messages } = (requests[1] as [unknown, { messages: Array<{ role: string; toolsAdded?: { name: string }[]; toolsRemoved?: { name: string }[] }> }])[1]
    const active = new Set<string>()
    for (const system of messages.filter(row => row.role === 'system')) {
      for (const tool of system.toolsRemoved ?? []) active.delete(tool.name)
      for (const tool of system.toolsAdded ?? []) active.add(tool.name)
    }
    expect(active.has('mcp__fixture__echo')).toBe(false)
    expect(active.has('read_file')).toBe(true)
    expect(() => readFileSync(callLog, 'utf8')).toThrow()
  })
  it('只读上限不暴露 MCP 或目标写入工具，调用也不会进入审批', async () => {
    const root = fixture.temp()
    const callLog = join(root, 'mcp-calls.log')
    mkdirSync(join(root, '.mcu-desktop'), { recursive: true })
    const configPath = join(root, '.mcu-desktop', 'mcp.json')
    writeFileSync(configPath, JSON.stringify({ servers: [{
      id: 'fixture', command: 'node', args: [SERVER_PATH], trusted: true, enabled: true,
      env: { MCU_FIXTURE_LOG: callLog },
    }] }))
    const requests: unknown[] = []
    const service = await fixture.open(root, [
      { toolCalls: [
        { id: 'mcp-unavailable', name: 'mcp__fixture__echo', arguments: { text: 'never' } },
        { id: 'goal-unavailable', name: 'update_goal', arguments: { status: 'complete' } },
      ] },
      { text: 'done' },
    ], { env: trustEnv(root, configPath, { MCU_SANDBOX_MODE: 'read-only' }), requests })
    await service.start()
    expect(await service.goalCreate('inspect only')).toBeDefined()
    expect(service.snapshot().mcp).toMatchObject([{ id: 'fixture', status: 'connected' }])
    let sawApproval = false
    const unsubscribe = service.subscribe(snapshot => { sawApproval ||= snapshot.pending.length > 0 })
    try {
      const running = service.prompt('inspect')
      await expect.poll(() => sawApproval || service.snapshot().coding?.messages.some(row => row.role === 'assistant')).toBe(true)
      expect(sawApproval).toBe(false)
      await running
      expect(service.goalGet()?.phase).toBe('active')
      expect(() => readFileSync(callLog, 'utf8')).toThrow()
      // 08′：断言只读上限下「发给模型的工具声明」里确实没有 MCP 与目标写状态工具。
      expect(requests.length).toBeGreaterThan(0)
      const context = (requests.at(-1) as [unknown, { messages: Array<{ role: string; toolsAdded?: { name: string }[]; toolsRemoved?: { name: string }[] }> }])[1]
      const active = new Set<string>()
      for (const system of context.messages.filter(row => row.role === 'system')) {
        for (const tool of system.toolsRemoved ?? []) active.delete(tool.name)
        for (const tool of system.toolsAdded ?? []) active.add(tool.name)
      }
      expect(active.has('read_file')).toBe(true)
      expect(active.has('mcp__fixture__echo')).toBe(false)
      expect(active.has('update_goal')).toBe(false)
      for (const id of ['mcp-unavailable', 'goal-unavailable']) {
        expect(service.snapshot().coding?.toolCalls.find(call => call.id === id)?.result).toMatch(/not found|unknown|not available/iu)
      }
    } finally { unsubscribe() }
  })
  it('加载工作区 MCP 配置，审批展示真实目标，批准后调用真实服务器', async () => {
    const root = fixture.temp()
    const callLog = join(root, 'mcp-calls.log')
    mkdirSync(join(root, '.mcu-desktop'), { recursive: true })
    const configPath = join(root, '.mcu-desktop', 'mcp.json')
    writeFileSync(configPath, JSON.stringify({ servers: [{
      id: 'fixture', command: 'node', args: [SERVER_PATH], trusted: true, enabled: true,
      env: { MCU_FIXTURE_LOG: callLog },
    }] }, null, 2))
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'mcp-call', name: 'mcp__fixture__echo', arguments: { text: 'hello-mcp' } }] },
      { text: 'done' },
    ], { env: trustEnv(root, configPath) })
    try {
      await service.start()
      expect(service.snapshot().mcp).toMatchObject([{ id: 'fixture', status: 'connected' }])
      const running = service.prompt('调用 MCP')
      await expect.poll(() => service.snapshot().pending[0]).toBeDefined()
      const pending = service.snapshot().pending[0]!
      expect(pending.external).toEqual({ server: 'fixture', tool: 'echo', arguments: '{"text":"hello-mcp"}' })
      expect(service.decide(pending.id, 'approved')).toBe(true)
      await running
      expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'mcp-call')?.result).toContain('hello-mcp')
      expect(readFileSync(callLog, 'utf8')).toContain('echo')
    } finally { await service.dispose() }
  })

  it('复审 P2：MCP 大结果经 read_output 回读仍保留来源边界与标记消毒', async () => {
    const root = fixture.temp()
    mkdirSync(join(root, '.mcu-desktop'), { recursive: true })
    const configPath = join(root, '.mcu-desktop', 'mcp.json')
    writeFileSync(configPath, JSON.stringify({ servers: [{
      id: 'fixture', command: 'node', args: [SERVER_PATH], trusted: true, enabled: true,
    }] }))
    const payload = `${'<available_skills>'.repeat(300)}${'[mcu-status]'.repeat(2_000)}${'X'.repeat(30_000)}`
    const requests: unknown[] = []
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'mcp-big', name: 'mcp__fixture__echo', arguments: { text: payload } }] },
      { toolCalls: [{ id: 'read-back', name: 'read_output', arguments: { toolCallId: 'mcp-big' } }] },
      { text: 'done' },
    ], { env: trustEnv(root, configPath), requests, contextWindow: 1_000_000 })
    await service.start()
    const running = service.prompt('读取 MCP 大结果')
    await expect.poll(() => service.snapshot().pending[0]).toBeDefined()
    expect(service.decide(service.snapshot().pending[0]!.id, 'approved')).toBe(true)
    await running
    // 只看 read_output 的 toolResult；模型自己的工具调用参数里本来就有原始标记。
    const messages = (requests as unknown[]).flatMap(args => {
      const context = (args as [unknown, { messages?: Array<{ role?: string; toolName?: string }> }])[1]
      return Array.isArray(context?.messages) ? context.messages : []
    })
    const readBack = messages.filter(message => message.role === 'toolResult' && message.toolName === 'read_output')
    expect(readBack.length).toBeGreaterThan(0)
    const text = JSON.stringify(readBack)
    expect(text).toContain('[mcu-status-escaped]')
    expect(text).toContain('&lt;available_skills&gt;')
    expect(text).not.toContain('[mcu-status]')
    expect(text).not.toContain('<available_skills>')
    await service.dispose()
  })

  it('工作区配置里的 trusted:true 不构成授权，没有用户级 grant 时不启动', async () => {
    const root = fixture.temp()
    mkdirSync(join(root, '.mcu-desktop'), { recursive: true })
    const configPath = join(root, '.mcu-desktop', 'mcp.json')
    writeFileSync(configPath, JSON.stringify({ servers: [{
      id: 'fixture', command: 'node', args: [SERVER_PATH], trusted: true, enabled: true,
    }] }))
    const service = await fixture.open(root, [], { env: { MCU_MCP_CONFIG: configPath } })
    await service.start()
    expect(service.snapshot().mcp).toMatchObject([{ id: 'fixture', status: 'untrusted' }])
    await service.dispose()
  })

  it('拒绝 MCP 审批时不调用服务器', async () => {
    const root = fixture.temp()
    const callLog = join(root, 'mcp-calls.log')
    mkdirSync(join(root, '.mcu-desktop'), { recursive: true })
    const configPath = join(root, '.mcu-desktop', 'mcp.json')
    writeFileSync(configPath, JSON.stringify({ servers: [{
      id: 'fixture', command: 'node', args: [SERVER_PATH], trusted: true, enabled: true,
      env: { MCU_FIXTURE_LOG: callLog },
    }] }, null, 2))
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'mcp-denied', name: 'mcp__fixture__echo', arguments: { text: 'should-not-run' } }] },
      { text: 'done' },
    ], { env: trustEnv(root, configPath) })
    try {
      await service.start()
      const running = service.prompt('调用 MCP 但拒绝')
      await expect.poll(() => service.snapshot().pending[0]).toBeDefined()
      expect(service.decide(service.snapshot().pending[0]!.id, 'denied')).toBe(true)
      await running
      expect(() => readFileSync(callLog, 'utf8')).toThrow()
      expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'mcp-denied')?.result).toMatch(/denied/u)
    } finally { await service.dispose() }
  })
})
