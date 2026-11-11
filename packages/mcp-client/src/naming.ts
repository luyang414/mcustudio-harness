/** 工具名限定：避免不同服务器/内置工具撞名，且满足 `^[a-z][a-z0-9_]*$`。 */

import { createHash } from 'node:crypto'

export const MCP_TOOL_PREFIX = 'mcp__'
const MAX_TOOL_NAME = 64

/** 只保留小写字母/数字/下划线，首尾下划线去掉；空结果由调用方判为非法。 */
export function sanitizeSegment(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

/**
 * 限定名形如 `mcp__<server>__<tool>`。
 * 超长时截断并附哈希后缀：截断不能让两个不同工具落成同一个名字。
 */
export function qualifyToolName(serverId: string, tool: string): string {
  const server = sanitizeSegment(serverId)
  const name = sanitizeSegment(tool)
  if (server === '' || name === '') {
    throw new Error(`cannot qualify tool name: server=${serverId} tool=${tool}`)
  }
  const full = `${MCP_TOOL_PREFIX}${server}__${name}`
  if (full.length <= MAX_TOOL_NAME) return full
  const digest = createHash('sha256').update(full, 'utf8').digest('hex').slice(0, 8)
  const head = full.slice(0, MAX_TOOL_NAME - digest.length - 1)
  return `${head}_${digest}`
}

export function isMcpToolName(name: string): boolean {
  return name.startsWith(MCP_TOOL_PREFIX) && name.length > MCP_TOOL_PREFIX.length
}
