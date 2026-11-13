import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()
const SERVER_PATH = join(process.cwd(), 'packages', 'mcp-client', 'tests', 'fixtures', 'stdio-server.mjs')

describe('Coding MCP 接入', () => {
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
    ], { env: { ...process.env, MCU_MCP_CONFIG: configPath } })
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
    ], { env: { ...process.env, MCU_MCP_CONFIG: configPath } })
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
