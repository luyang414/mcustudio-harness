/** 工作区 MCP 设置文件（stdio）。Main 是唯一写入者；Host 启动时按 MCU_MCP_CONFIG 读取同一文件。 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseMcpConfig } from '@agent-desktop/mcp-client'
import type { McpServerConfig } from '@agent-desktop/mcp-client'

export interface McpSettingsStatus {
  path: string
  exists: boolean
  servers: readonly McpServerConfig[]
  /** 文件存在但无法解析时的错误；此时 servers 为空且禁止写入。 */
  error?: string
}

/** 工作区 MCP 设置文件：`.mcu-desktop/mcp.json`。 */
export function mcpSettingsFileFor(workspaceRoot: string): string {
  return join(workspaceRoot, '.mcu-desktop', 'mcp.json')
}

function readServers(file: string): { servers: McpServerConfig[]; error?: string } {
  if (!existsSync(file)) return { servers: [] }
  try {
    return { servers: [...parseMcpConfig(JSON.parse(readFileSync(file, 'utf8'))).servers] }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return { servers: [], error: detail.includes('not valid JSON') ? detail : `mcp config is not valid JSON: ${detail}` }
  }
}

export function readMcpSettings(file: string): McpSettingsStatus {
  const result = readServers(file)
  return { path: file, exists: existsSync(file), servers: result.servers, ...(result.error === undefined ? {} : { error: result.error }) }
}

function writeServers(file: string, servers: readonly McpServerConfig[]): void {
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.tmp`
  writeFileSync(temporary, `${JSON.stringify({ servers }, null, 2)}\n`, 'utf8')
  renameSync(temporary, file)
}

/** 校验单个服务器条目；未知字段/非法 id/非法命令一律拒绝（与 Host 的解析器同一套规则）。 */
export function parseMcpServer(raw: unknown): McpServerConfig {
  const parsed = parseMcpConfig({ servers: [raw] }).servers[0]
  if (parsed === undefined) throw new Error('MCP server entry is required')
  return parsed
}

/** 新建或按 id 更新；配置损坏时拒绝覆盖，避免把手写内容冲掉。 */
export function saveMcpServer(file: string, raw: unknown): McpSettingsStatus {
  const server = parseMcpServer(raw)
  const current = readServers(file)
  if (current.error !== undefined) throw new Error(current.error)
  const index = current.servers.findIndex(entry => entry.id === server.id)
  const servers = index === -1
    ? [...current.servers, server]
    : current.servers.map((entry, at) => at === index ? server : entry)
  writeServers(file, servers)
  return readMcpSettings(file)
}

/** 按 id 删除；不存在时保持幂等。 */
export function removeMcpServer(file: string, id: string): McpSettingsStatus {
  if (typeof id !== 'string' || id.trim() === '') throw new Error('MCP server id is required')
  const current = readServers(file)
  if (current.error !== undefined) throw new Error(current.error)
  writeServers(file, current.servers.filter(entry => entry.id !== id))
  return readMcpSettings(file)
}
