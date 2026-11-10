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
  toolName: string
  diff: string
  diffHash: string
  precondition: Precondition
  preconditionHash: string | null
  createdAt: string
  expiresAt: string
  /** 覆盖上面全部字段的完整性哈希；加载时校验。 */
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
      | 'corrupt',
    message: string,
  ) {
    super(message)
    this.name = 'ProposalError'
  }
}
