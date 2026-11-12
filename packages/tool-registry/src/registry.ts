import { ToolRegistryError, type ToolDescriptor, type ToolKind } from './types.js'

const NAME = /^[a-z][a-z0-9_]*$/

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDescriptor>()

  register(descriptor: ToolDescriptor): void {
    if (!NAME.test(descriptor.name)) throw new ToolRegistryError(`invalid tool name: ${descriptor.name}`)
    if (!descriptor.description.trim()) throw new ToolRegistryError(`tool ${descriptor.name}: description is required`)
    if (this.tools.has(descriptor.name)) throw new ToolRegistryError(`duplicate tool: ${descriptor.name}`)
    this.tools.set(descriptor.name, Object.freeze({ ...descriptor }))
  }

  get(name: string): ToolDescriptor | undefined {
    return this.tools.get(name)
  }

  kindOf(name: string): ToolKind {
    return this.tools.get(name)?.kind ?? 'unknown'
  }

  list(): ToolDescriptor[] {
    return [...this.tools.values()]
  }
}

/** chat 模式只读白名单：不得出现任何写/执行/完成类工具。 */
export const READ_ONLY_TOOL_NAMES = ['read', 'grep', 'find', 'ls'] as const

export type SessionMode = 'chat' | 'task' | 'coding'

export function chatToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry()
  const descriptions: Record<(typeof READ_ONLY_TOOL_NAMES)[number], string> = {
    read: '只读文件内容',
    grep: '只读搜索文件内容',
    find: '只读查找文件名',
    ls: '只读列出目录',
  }
  for (const name of READ_ONLY_TOOL_NAMES) {
    registry.register({ name, kind: 'read', description: descriptions[name] })
  }
  return registry
}

/** chat 只读、task 全量；coding 不经过 task 策略层，保留空注册表供类型路由。 */
export function toolsForMode(mode: SessionMode): ToolRegistry {
  return mode === 'chat' ? chatToolRegistry() : mode === 'coding' ? new ToolRegistry() : defaultToolRegistry()
}

/** 内置工具：propose 零副作用，apply 与 exec 需审批，report_completion 只触发验证。 */
export function defaultToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry()
  const builtins: ToolDescriptor[] = [
    { name: 'read', kind: 'read', description: '读取工作区文件' },
    { name: 'grep', kind: 'read', description: '按模式搜索文件内容' },
    { name: 'find', kind: 'read', description: '按名称查找文件' },
    { name: 'ls', kind: 'read', description: '列出目录' },
    { name: 'propose_edit', kind: 'propose', description: '生成不可变 Proposal（零副作用，不审批）' },
    { name: 'apply_edit', kind: 'apply', description: '执行已批准的 Proposal（执行前审批）' },
    { name: 'exec_command', kind: 'exec', description: '受限命令执行（执行前审批）' },
    { name: 'report_completion', kind: 'completion', description: '上报完成，仅进入待验证' },
  ]
  for (const tool of builtins) registry.register(tool)
  return registry
}
