/** 用户级 MCP 信任授权：只有 Main 在用户确认后写入，Host 只读。 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { mcpServerConfigHash, type McpServerConfig } from '@agent-desktop/mcp-client'

export interface McpTrustGrant {
  readonly workspaceId: string
  readonly serverId: string
  readonly configHash: string
}

export function readMcpTrust(file: string): McpTrustGrant[] {
  try {
    if (!existsSync(file) || !statSync(file).isFile() || statSync(file).size > 1024 * 1024) return []
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof data !== 'object' || data === null || !('grants' in data) || !Array.isArray(data.grants)) return []
    return data.grants.slice(0, 1000).flatMap((row: unknown) => {
      if (typeof row !== 'object' || row === null) return []
      const record = row as Record<string, unknown>
      if (typeof record['workspaceId'] !== 'string' || typeof record['serverId'] !== 'string'
        || typeof record['configHash'] !== 'string' || !/^[a-f0-9]{64}$/u.test(record['configHash'])) return []
      return [{ workspaceId: record['workspaceId'], serverId: record['serverId'], configHash: record['configHash'] }]
    })
  } catch { return [] }
}

function writeMcpTrust(file: string, grants: readonly McpTrustGrant[]): void {
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temporary, `${JSON.stringify({ version: 1, grants }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(temporary, file)
}

export function grantMcpTrust(file: string, workspaceId: string, server: McpServerConfig): void {
  const grants = readMcpTrust(file).filter(row => !(row.workspaceId === workspaceId && row.serverId === server.id))
  grants.push({ workspaceId, serverId: server.id, configHash: mcpServerConfigHash(server) })
  writeMcpTrust(file, grants)
}

export function revokeMcpTrust(file: string, workspaceId: string, serverId: string): void {
  const grants = readMcpTrust(file)
  const next = grants.filter(row => !(row.workspaceId === workspaceId && row.serverId === serverId))
  if (next.length !== grants.length) writeMcpTrust(file, next)
}

export function mcpServerTrusted(file: string, workspaceId: string, server: McpServerConfig): boolean {
  const hash = mcpServerConfigHash(server)
  return readMcpTrust(file).some(row => row.workspaceId === workspaceId && row.serverId === server.id && row.configHash === hash)
}

/** 把旧 workspaceId 的信任记录迁移到 canonical ID；保留无法映射的记录。 */
export function migrateMcpTrustWorkspaceIds(file: string, mappings: ReadonlyMap<string, string>): void {
  if (mappings.size === 0) return
  const grants = readMcpTrust(file)
  let changed = false
  const next = grants.map(grant => {
    const mapped = mappings.get(grant.workspaceId)
    if (mapped === undefined || mapped === grant.workspaceId) return grant
    changed = true
    return { ...grant, workspaceId: mapped }
  })
  if (changed) writeMcpTrust(file, next)
}
