/**
 * 构建请求的会话归属。
 *
 * 工程根来自发送窗口，会话与权限档必须来自**同一个活动工程**。主进程只持有一个
 * Coding 客户端，如果另一个工程窗口发起构建却借用当前活动工程的会话，记录会记到
 * 错误会话上，还可能沿用更宽的权限档。这里要求两者是同一条工程身份，否则拒绝。
 */
import { projectIdForRoot } from './pending-sources.js'

export type SessionTier = 'read_only' | 'workspace_write' | 'danger_full_access'

export interface ProjectSessionContext {
  sessionId: string
  tier: SessionTier
}

export type CodingPermissionMode = 'read-only' | 'workspace-write' | 'danger-full-access'

/** 未知权限档按只读处理：不能把“没读到”当成“可以写”。 */
export function tierForPermissionMode(mode: CodingPermissionMode | undefined): SessionTier {
  if (mode === 'workspace-write') return 'workspace_write'
  if (mode === 'danger-full-access') return 'danger_full_access'
  return 'read_only'
}

export function resolveProjectSession(input: {
  projectRoot: string
  activeWorkspaceRoot: string | undefined
  sessionId: string | undefined
  permissionMode: CodingPermissionMode | undefined
}): ProjectSessionContext | undefined {
  if (input.activeWorkspaceRoot === undefined || input.sessionId === undefined || input.sessionId === '') return undefined
  if (projectIdForRoot(input.activeWorkspaceRoot) !== projectIdForRoot(input.projectRoot)) return undefined
  return { sessionId: input.sessionId, tier: tierForPermissionMode(input.permissionMode) }
}
