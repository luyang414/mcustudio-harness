import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { mcpSettingsFileFor, readMcpSettings, removeMcpServer, saveMcpServer } from '../src/mcp-settings.js'

it('缺失文件返回空配置且路径固定在 stateRoot', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcp-settings-empty-'))
  try {
    const stateRoot = join(root, 'state')
    const file = mcpSettingsFileFor(stateRoot)
    expect(file).toBe(join(stateRoot, 'mcp.json'))
    expect(readMcpSettings(file)).toEqual({ path: file, exists: false, servers: [] })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('保存、更新、删除 stdio 服务器并保持 JSON 结构', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcp-settings-save-'))
  try {
    const file = mcpSettingsFileFor(join(root, 'state'))
    saveMcpServer(file, { id: 'fixture', command: 'node', args: ['server.mjs'], trusted: true, enabled: true })
    saveMcpServer(file, { id: 'other', command: 'npx', args: ['-y', 'pkg'], trusted: false })
    expect(readMcpSettings(file).servers.map(server => server.id)).toEqual(['fixture', 'other'])

    saveMcpServer(file, { id: 'fixture', command: 'node', args: ['server2.mjs'], trusted: true, enabled: false })
    expect(readMcpSettings(file).servers).toEqual([
      { id: 'fixture', command: 'node', args: ['server2.mjs'], trusted: true, enabled: false },
      { id: 'other', command: 'npx', args: ['-y', 'pkg'], trusted: false },
    ])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ servers: [
      { id: 'fixture', command: 'node', args: ['server2.mjs'], trusted: true, enabled: false },
      { id: 'other', command: 'npx', args: ['-y', 'pkg'], trusted: false },
    ] })

    expect(removeMcpServer(file, 'fixture').servers.map(server => server.id)).toEqual(['other'])
    expect(removeMcpServer(file, 'missing').servers.map(server => server.id)).toEqual(['other'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('拒绝未知字段与非法服务器条目', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcp-settings-invalid-'))
  try {
    const file = mcpSettingsFileFor(join(root, 'state'))
    expect(() => saveMcpServer(file, { id: 'bad name', command: 'node' })).toThrow()
    expect(() => saveMcpServer(file, { id: 'ok', command: 'node', unexpected: true })).toThrow()
    expect(() => saveMcpServer(file, { id: 'ok', command: '' })).toThrow()
    expect(readMcpSettings(file).exists).toBe(false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('配置损坏时只报告错误，不覆盖手写内容', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcp-settings-broken-'))
  try {
    const stateRoot = join(root, 'state')
    const file = mcpSettingsFileFor(stateRoot)
    mkdirSync(stateRoot, { recursive: true })
    writeFileSync(file, '{ not json', 'utf8')
    const status = readMcpSettings(file)
    expect(status.exists).toBe(true)
    expect(status.error).toContain('not valid JSON')
    expect(() => saveMcpServer(file, { id: 'ok', command: 'node' })).toThrow()
    expect(readFileSync(file, 'utf8')).toBe('{ not json')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
