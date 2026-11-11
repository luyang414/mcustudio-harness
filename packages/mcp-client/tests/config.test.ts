import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadMcpConfig, parseMcpConfig } from '../src/config.ts'
import { McpConfigError } from '../src/types.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主沙箱可能拦截删除
    }
  }
})

function tempFile(content: string): string {
  const root = mkdtempSync(join(tmpdir(), 'mcu-mcp-config-'))
  roots.push(root)
  const path = join(root, 'mcp.json')
  writeFileSync(path, content, 'utf8')
  return path
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
    return undefined
  } catch (error) {
    return error instanceof McpConfigError ? error.code : 'not-config-error'
  }
}

describe('MCP 配置解析', () => {
  it('最小配置通过，未写的可选字段不出现', () => {
    const config = parseMcpConfig({ servers: [{ id: 'fs', command: 'node', args: ['server.mjs'] }] })
    expect(config.servers).toHaveLength(1)
    expect(config.servers[0]?.trusted).toBeUndefined()
    expect('env' in (config.servers[0] ?? {})).toBe(false)
  })

  it('完整配置保留全部显式字段', () => {
    const config = parseMcpConfig({
      servers: [{
        id: 'fs_1',
        command: 'node',
        args: ['server.mjs'],
        cwd: '.',
        env: { TOKEN: 'x' },
        trusted: true,
        enabled: false,
        timeoutMs: 5_000,
        maxTools: 8,
      }],
    })
    expect(config.servers[0]).toEqual({
      id: 'fs_1',
      command: 'node',
      args: ['server.mjs'],
      cwd: '.',
      env: { TOKEN: 'x' },
      trusted: true,
      enabled: false,
      timeoutMs: 5_000,
      maxTools: 8,
    })
  })

  it.each([
    ['根不是对象', [], 'config'],
    ['根有未知字段', { servers: [], extra: 1 }, 'extra'],
    ['servers 不是数组', { servers: {} }, 'servers'],
    ['id 非法', { servers: [{ id: 'FS', command: 'node' }] }, 'servers[0].id'],
    ['命令为空', { servers: [{ id: 'fs', command: '  ' }] }, 'servers[0].command'],
    ['args 含非字符串', { servers: [{ id: 'fs', command: 'node', args: [1] }] }, 'servers[0].args'],
    ['env 值为数字', { servers: [{ id: 'fs', command: 'node', env: { A: 1 } }] }, 'servers[0].env.A'],
    ['env 名非法', { servers: [{ id: 'fs', command: 'node', env: { '1A': 'x' } }] }, 'servers[0].env.1A'],
    ['trusted 非布尔', { servers: [{ id: 'fs', command: 'node', trusted: 'yes' }] }, 'servers[0].trusted'],
    ['timeout 越界', { servers: [{ id: 'fs', command: 'node', timeoutMs: 10 }] }, 'servers[0].timeoutMs'],
    ['maxTools 越界', { servers: [{ id: 'fs', command: 'node', maxTools: 0 }] }, 'servers[0].maxTools'],
    ['未知服务器字段', { servers: [{ id: 'fs', command: 'node', sandbox: true }] }, 'servers[0].sandbox'],
  ])('拒绝非法配置：%s', (_name, value, expectedPath) => {
    try {
      parseMcpConfig(value)
      throw new Error('expected failure')
    } catch (error) {
      expect(error).toBeInstanceOf(McpConfigError)
      expect((error as McpConfigError).message.startsWith(`${expectedPath}:`)).toBe(true)
    }
  })

  it('重复 id 直接报错，避免同名服务器互相覆盖', () => {
    expect(codeOf(() => parseMcpConfig({
      servers: [{ id: 'fs', command: 'node' }, { id: 'fs', command: 'node' }],
    }))).toBe('invalid-config')
  })

  it('文件读取与 JSON 语法错误都归为配置错误', () => {
    expect(codeOf(() => loadMcpConfig(join(tmpdir(), 'mcu-does-not-exist.json')))).toBe('invalid-config')
    expect(codeOf(() => loadMcpConfig(tempFile('{')))).toBe('invalid-config')
    expect(loadMcpConfig(tempFile('{"servers":[]}')).servers).toEqual([])
  })
})
