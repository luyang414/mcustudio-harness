import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { ToolKind, ToolRegistry } from '@agent-desktop/tool-registry'
import {
  DEFAULT_APPROVAL_KINDS,
  DEFAULT_DENIED_SEGMENTS,
  type PolicyConfig,
  type PolicyDecision,
  type PolicyRequest,
} from './types.js'

/** 由实际生效规则派生版本；规则变化但未显式传版本时也会变。 */
export function computePolicyVersion(config: Pick<PolicyConfig, 'requireApprovalFor' | 'deniedPathSegments'>): string {
  const material = {
    approvalKinds: [...(config.requireApprovalFor ?? DEFAULT_APPROVAL_KINDS)].sort(),
    deniedSegments: [...(config.deniedPathSegments ?? DEFAULT_DENIED_SEGMENTS)].sort(),
  }
  return `policy-${createHash('sha256').update(JSON.stringify(material)).digest('hex').slice(0, 16)}`
}

export class PolicyEngine {
  readonly policyVersion: string
  private readonly workspaceRoot: string
  private readonly approvalKinds: ReadonlySet<ToolKind>
  private readonly deniedSegments: ReadonlySet<string>

  constructor(
    private readonly registry: ToolRegistry,
    config: PolicyConfig,
  ) {
    if (!config.workspaceRoot.trim()) throw new Error('workspaceRoot is required')
    this.policyVersion = config.policyVersion ?? computePolicyVersion(config)
    if (!this.policyVersion.trim()) throw new Error('policyVersion must not be empty')
    this.workspaceRoot = resolve(config.workspaceRoot)
    this.approvalKinds = new Set(config.requireApprovalFor ?? DEFAULT_APPROVAL_KINDS)
    this.deniedSegments = new Set(config.deniedPathSegments ?? DEFAULT_DENIED_SEGMENTS)
  }

  private realPath(path: string): string {
    const absolute = isAbsolute(path) ? resolve(path) : resolve(this.workspaceRoot, path)
    try {
      return realpathSync.native(absolute)
    } catch {
      let parent = dirname(absolute)
      for (;;) {
        try {
          const realParent = realpathSync.native(parent)
          return join(realParent, relative(parent, absolute))
        } catch {
          const up = dirname(parent)
          if (up === parent) return absolute
          parent = up
        }
      }
    }
  }

  private violatesPath(path: string): 'outside' | 'denied' | 'ok' {
    const rootReal = realpathSync.native(this.workspaceRoot)
    const rel = relative(rootReal, this.realPath(path))
    if (rel.startsWith('..') || isAbsolute(rel)) return 'outside'
    const segments = rel.split(/[\\/]/).filter(Boolean)
    for (const segment of segments) {
      if (this.deniedSegments.has(segment)) return 'denied'
    }
    return 'ok'
  }

  /** 判定顺序固定：未知工具 -> 路径越界 -> 敏感路径 -> 审批 -> 放行（fail-closed）。 */
  decide(request: PolicyRequest): PolicyDecision {
    if (!request.toolName.trim()) return { action: 'deny', rule: 'invalid-tool', reason: 'empty tool name' }
    const kind = this.registry.kindOf(request.toolName)
    if (kind === 'unknown') {
      return { action: 'deny', rule: 'unknown-tool', reason: `tool not registered: ${request.toolName}` }
    }

    for (const path of request.paths ?? []) {
      const verdict = this.violatesPath(path)
      if (verdict === 'outside') {
        return { action: 'deny', rule: 'path-outside-workspace', reason: `path outside workspace: ${path}` }
      }
      if (verdict === 'denied') {
        return { action: 'deny', rule: 'denied-path', reason: `protected path: ${path}` }
      }
    }

    if (this.approvalKinds.has(kind)) {
      return { action: 'require_approval', rule: `approval-required:${kind}`, reason: `${kind} requires approval` }
    }
    return { action: 'allow', rule: `allow:${kind}`, reason: `${kind} has no external side effect` }
  }
}
