import { join } from 'node:path'
import type { McpServerConfig } from '../src/index.ts'

/** 独立进程的真实 MCP stdio 服务器（非进程内桩）。 */
export const SERVER_PATH = join(process.cwd(), 'packages', 'mcp-client', 'tests', 'fixtures', 'stdio-server.mjs')

/** 只允许 node：解析器就是安全边界，测试里也显式收敛。 */
export function resolveNode(command: string): string | undefined {
  return command === 'node' ? process.execPath : undefined
}

export function server(overrides: Partial<McpServerConfig> = {}, args: readonly string[] = []): McpServerConfig {
  return { id: 'fixture', command: 'node', args: [SERVER_PATH, ...args], trusted: true, ...overrides }
}
