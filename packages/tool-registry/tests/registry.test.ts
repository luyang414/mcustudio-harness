import { describe, expect, it } from 'vitest'
import { defaultToolRegistry, ToolRegistry, ToolRegistryError } from '../src/index.ts'

describe('ToolRegistry', () => {
  it('注册后可查询 kind 与描述', () => {
    const registry = new ToolRegistry()
    registry.register({ name: 'apply_edit', kind: 'apply', description: '执行提案' })
    expect(registry.kindOf('apply_edit')).toBe('apply')
    expect(registry.get('apply_edit')?.description).toBe('执行提案')
    expect(registry.list()).toHaveLength(1)
  })

  it('未注册工具返回 unknown（策略层据此拒绝）', () => {
    expect(new ToolRegistry().kindOf('rm_rf')).toBe('unknown')
  })

  it('负向：重名、非法名、空描述均拒绝', () => {
    const registry = new ToolRegistry()
    registry.register({ name: 'read', kind: 'read', description: '读取' })
    expect(() => registry.register({ name: 'read', kind: 'read', description: '重复' })).toThrow(ToolRegistryError)
    expect(() => registry.register({ name: 'Read', kind: 'read', description: '大小写' })).toThrow(ToolRegistryError)
    expect(() => registry.register({ name: 'grep', kind: 'read', description: '  ' })).toThrow(ToolRegistryError)
  })

  it('内置注册表覆盖 13 类事件的工具面', () => {
    const registry = defaultToolRegistry()
    expect(registry.list()).toHaveLength(8)
    expect(registry.kindOf('propose_edit')).toBe('propose')
    expect(registry.kindOf('exec_command')).toBe('exec')
    expect(registry.kindOf('report_completion')).toBe('completion')
  })
})
