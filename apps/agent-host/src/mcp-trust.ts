/**
 * MCP 信任授权：只从用户级偏好目录读取，工作区的 `.mcu-desktop/mcp.json`
 * 及其中 `trusted:true` 都不是授权来源。授权绑定服务器内容指纹，配置变化即失效。
 */
import { existsSync, realpathSync, statSync, readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export interface McpTrustGrant {
  readonly workspaceId: string
  readonly serverId: string
  readonly configHash: string
}

export const MCP_TRUST_FILE = 'mcp-trust.json'

function outsideWorkspace(workspaceRoot: string, directory: string): boolean {
  try {
    const root = realpathSync(workspaceRoot)
    const real = existsSync(directory) ? realpathSync(directory) : resolve(directory)
    const tail = relative(root, real)
    return tail !== '' && (isAbsolute(tail) || tail === '..' || tail.startsWith(`..${sep}`))
  } catch { return false }
}

export function readMcpTrustGrants(workspaceRoot: string, workspaceId: string, env: NodeJS.ProcessEnv): readonly McpTrustGrant[] {
  const directory = env.MCU_PREFERENCE_DIR?.trim()
  if (!directory || !outsideWorkspace(workspaceRoot, directory)) return []
  const file = join(directory, MCP_TRUST_FILE)
  try {
    if (!existsSync(file) || !statSync(file).isFile() || statSync(file).size > 1024 * 1024) return []
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof data !== 'object' || data === null || !('grants' in data) || !Array.isArray(data.grants)) return []
    return data.grants.slice(0, 1000).flatMap((row: unknown) => {
      if (typeof row !== 'object' || row === null) return []
      const record = row as Record<string, unknown>
      if (record['workspaceId'] !== workspaceId || typeof record['serverId'] !== 'string'
        || typeof record['configHash'] !== 'string' || !/^[a-f0-9]{64}$/u.test(record['configHash'])) return []
      return [{ workspaceId: workspaceId, serverId: record['serverId'], configHash: record['configHash'] }]
    })
  } catch { return [] }
}

export function mcpServerTrusted(grants: readonly McpTrustGrant[], serverId: string, configHash: string): boolean {
  return grants.some(grant => grant.serverId === serverId && grant.configHash === configHash)
}
