import { homedir } from 'node:os'
import { join } from 'node:path'
import { assertOwnedStateRoot, assertStateRootPath, optionalAbsolutePath } from '@agent-desktop/agent-host/path-safety'
import { workspaceIdForRoot } from '@agent-desktop/agent-host/workspace-identity'

export { assertStateRootPath }

/**
 * Host 的状态根解析。生产 Main 总是注入 MCU_STATE_ROOT；独立入口未注入时
 * 从 MCUSTUDIO_HOME（默认 ~/.mcustudio-harness）派生新布局，不再默认写工程内旧目录。
 * 单测继续使用 fixture 显式创建的工程内目录，避免读写真实用户 home。
 */
export function resolveStateRoot(
  workspaceRoot: string,
  workspaceId: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configured = optionalAbsolutePath('MCU_STATE_ROOT', env.MCU_STATE_ROOT)
  if (configured !== undefined) return assertStateRootPath(configured)
  const home = optionalAbsolutePath('MCUSTUDIO_HOME', env.MCUSTUDIO_HOME)
    ?? join(homedir(), '.mcustudio-harness')
  const id = /^workspace-[\da-f]{64}$/u.test(workspaceId) ? workspaceId : workspaceIdForRoot(workspaceRoot)
  return assertOwnedStateRoot(home, id)
}
