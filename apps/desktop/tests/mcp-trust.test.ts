import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { grantMcpTrust, mcpServerTrusted, readMcpTrust, revokeMcpTrust } from '../src/mcp-trust.js'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const server = { id: 'fixture', command: 'node', args: ['server.mjs'], env: { A: '1' } }

it('MCP 授权绑定内容：配置变化后旧授权失效，撤销后文件清理', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcp-trust-'))
  roots.push(root)
  const file = join(root, 'mcp-trust.json')
  grantMcpTrust(file, 'workspace-a', server)
  expect(mcpServerTrusted(file, 'workspace-a', server)).toBe(true)
  expect(mcpServerTrusted(file, 'workspace-b', server)).toBe(false)
  expect(mcpServerTrusted(file, 'workspace-a', { ...server, args: ['changed.mjs'] })).toBe(false)
  expect(readMcpTrust(file)).toHaveLength(1)
  revokeMcpTrust(file, 'workspace-a', 'fixture')
  expect(mcpServerTrusted(file, 'workspace-a', server)).toBe(false)
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ version: 1, grants: [] })
})
