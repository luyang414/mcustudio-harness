import type { ToolKind } from '@agent-desktop/tool-registry'

export type PolicyAction = 'allow' | 'require_approval' | 'deny'

export interface PolicyDecision {
  action: PolicyAction
  rule: string
  reason: string
}

export interface PolicyConfig {
  workspaceRoot: string
  /** 策略版本；Proposal 生成时固化，apply 前必须仍然一致。默认 '1'。 */
  policyVersion?: string
  /** 默认 apply / exec 需要审批。 */
  requireApprovalFor?: readonly ToolKind[]
  /** 路径中出现任一段即拒绝（默认凭据/版本库/依赖目录）。 */
  deniedPathSegments?: readonly string[]
}

export interface PolicyRequest {
  toolName: string
  paths?: readonly string[]
}

export const DEFAULT_APPROVAL_KINDS: readonly ToolKind[] = ['apply', 'exec']
export const DEFAULT_DENIED_SEGMENTS: readonly string[] = ['.git', '.env', '.ssh', 'node_modules', '.workbuddy', '.idea']
