export interface FileFingerprint {
  /** 相对工作区、正斜杠路径；决定多文件哈希的排序。 */
  path: string
  size: number
  sha256: string
}

export type Precondition =
  | { kind: 'none'; preconditionHash: null }
  | { kind: 'files'; files: readonly FileFingerprint[]; preconditionHash: string }

export interface Proposal {
  proposalId: string
  sessionId: string
  /** 单调整数；缺省视为 v1（历史记录）。 */
  schemaVersion: number
  toolName: string
  diff: string
  diffHash: string
  precondition: Precondition
  preconditionHash: string | null
  createdAt: string
  expiresAt: string
  /** 生成提案时的策略版本；apply 前必须与当前策略一致。 */
  policyVersion: string
  /** v1 升级来的旧提案无法证明策略版本一致，必须重新生成。 */
  policyVersionStale: boolean
  /** 覆盖写入时原始 body 的完整性哈希；v1 升级后的对象不能重算此值。 */
  hash: string
}

export type ApplyDecisionKind = 'applied' | 'rejected'

export interface ApplyDecision {
  proposalId: string
  decision: ApplyDecisionKind
  reason?: string
  at: string
  diffHash: string
  preconditionHash: string | null
}

export class ProposalError extends Error {
  constructor(
    readonly code:
      | 'invalid'
      | 'not-found'
      | 'already-applied'
      | 'expired'
      | 'diff-mismatch'
      | 'precondition-mismatch'
      | 'policy-version-mismatch'
      | 'corrupt'
      | 'schema-invalid'
      | 'unsupported-version'
      | 'missing-upgrader'
      | 'path-escape',
    message: string,
  ) {
    super(message)
    this.name = 'ProposalError'
  }
}
