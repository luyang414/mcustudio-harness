import { join } from 'node:path'
import { workspaceIdForRoot } from '@agent-desktop/agent-host/workspace-identity'

/** E2E 的 Electron profile 同时是 MCU 数据根；状态根按持久化 workspaceId 分目录。 */
export function stateRootFor(profile: string, workspace: string): string {
  return join(profile, 'workspaces', workspaceIdForRoot(workspace))
}
