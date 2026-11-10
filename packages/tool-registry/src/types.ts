/** 工具对外暴露的最小元数据；Pi 侧工具定义在 runtime-pi 适配，不在此包。 */
export type ToolKind = 'read' | 'propose' | 'apply' | 'exec' | 'completion' | 'unknown'

export interface ToolDescriptor {
  name: string
  kind: Exclude<ToolKind, 'unknown'>
  description: string
}

export class ToolRegistryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolRegistryError'
  }
}
