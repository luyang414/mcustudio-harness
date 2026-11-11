import { describe, expect, it } from 'vitest'
import { isMcpToolName, qualifyToolName, sanitizeSegment } from '../src/naming.ts'

describe('MCP 工具名限定', () => {
  it('普通名按 mcp__<server>__<tool> 拼接', () => {
    expect(qualifyToolName('fs', 'read_file')).toBe('mcp__fs__read_file')
  })

  it('非法字符折叠为下划线并转小写', () => {
    expect(sanitizeSegment('My Server!')).toBe('my_server')
    expect(qualifyToolName('MCU-FS', 'Read File')).toBe('mcp__mcu_fs__read_file')
  })

  it('空段一律拒绝，避免生成 mcp____ 这类歧义名', () => {
    expect(() => qualifyToolName('fs', '!!!')).toThrow()
    expect(() => qualifyToolName('***', 'read')).toThrow()
  })

  it('超长名截断后仍唯一且不超 64 字符', () => {
    const tool = 'x'.repeat(80)
    const a = qualifyToolName('server', tool)
    const b = qualifyToolName('server', `${tool}y`)
    expect(a.length).toBeLessThanOrEqual(64)
    expect(b.length).toBeLessThanOrEqual(64)
    expect(a).not.toBe(b)
    expect(a.startsWith('mcp__server__')).toBe(true)
  })

  it('前缀识别只认 mcp__，不误伤内置工具', () => {
    expect(isMcpToolName('mcp__fs__read')).toBe(true)
    expect(isMcpToolName('mcp__')).toBe(false)
    expect(isMcpToolName('read')).toBe(false)
  })
})
