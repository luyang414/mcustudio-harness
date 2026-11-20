/**
 * DD-06 build/operation 子集的 TypeScript 形态。
 *
 * 只覆盖首条 Windows D-04 GCC 页面构建需要的字段；flash/reset/serial 的字段
 * 不在本切片实现，也不在这里留空壳，避免读代码的人以为已经可用。
 *
 * 来源：docs/mcu-studio/design/设备操作契约-对象与状态机.md §3–§5、
 * 设备操作契约-影响策略与工具面.md §2–§4。字段名与枚举值必须与
 * 设计仓库的 OperationResult / ResolvedPlan schema 一致。
 */

/** 生命周期八态。适配器内部阶段（准备/派发/运行/收尾）不是生命周期。 */
export type OperationLifecycle =
  | 'waiting'
  | 'awaiting_confirmation'
  | 'running'
  | 'stopping'
  | 'ended'
  | 'cancelled'
  | 'stopped'
  | 'result_unknown'

export type OperationOutcome =
  | 'blocked'
  | 'succeeded'
  | 'failed'
  | 'partial_success'
  | 'unverified'
  | 'unknown'
  | 'not_evaluated'

export type OperationTermination = 'completed' | 'stopped' | 'cancelled' | 'denied' | 'expired'
export type ExecutionState = 'not_started' | 'started' | 'unknown'
export type TargetEffect = 'not_applicable' | 'unchanged' | 'changed' | 'partially_changed' | 'unknown'

export type FailureCode =
  | 'environment_missing'
  | 'environment_changed'
  | 'project_config_error'
  | 'connection_failure'
  | 'artifact_missing'
  | 'target_response_abnormal'
  | 'permission_problem'
  | 'ambiguous_context'
  | 'timeout'
  | 'internal'
  | 'unsupported'

export type StepStatus = 'not_started' | 'succeeded' | 'failed' | 'stopped' | 'skipped' | 'unknown'
export type StepKind = 'spawn' | 'verify'

export interface EvidenceRef {
  evidenceId: string
  kind: 'log' | 'serial_capture' | 'register_snapshot' | 'artifact' | 'report' | 'test_record' | 'other'
  source: string
  capturedAt: string
  locator?: string
}

export interface StepResult {
  stepId: string
  required: boolean
  status: StepStatus
  failureCode?: FailureCode
  evidenceRefs: EvidenceRef[]
}

export interface ArtifactRef {
  artifactId: string
  role: 'hex' | 'map' | 'elf' | 'bin' | 'other'
  sha256: string
  size: number
}

export interface StopRecord {
  requestedAt: string
  deadlineAt: string
  escalatedAt?: string
  evidenceRefs: EvidenceRef[]
}

export interface OperationResult {
  schemaVersion: string
  resultId: string
  operationId: string
  outcome: OperationOutcome
  termination: OperationTermination
  executionState: ExecutionState
  targetEffect: TargetEffect
  steps: StepResult[]
  failureCode: FailureCode | null
  artifacts: ArtifactRef[]
  evidenceRefs: EvidenceRef[]
  releaseRef: { occupancyId: string; revision: number } | null
  recoveryRef?: { verificationId: string; revision: number }
  startedAt?: string
  finalizedAt: string
  executionEndedAt?: string
  processExit?: { exitCode?: number; signal?: string }
  stop?: StopRecord
  supersedesResultId?: string
}

export interface ResolvedPlanStep {
  stepId: string
  order: number
  required: boolean
  kind: StepKind
  inputDigest: string
}

export interface ResolvedPlan {
  schemaVersion: string
  planId: string
  operationId: string
  operation: 'build'
  projectId: string
  sessionId: string
  hostPlatform: 'windows' | 'linux' | 'macos'
  projectConfigRevision: number
  profileRevision: number
  connectionGeneration: number
  contextRecordId: string
  buildConfigRef: { id: string; revision: number }
  executable: { path: string; version: string; size: number; sha256: string }
  argv: string[]
  cwd: string
  envWhitelist: { name: string; valueRef: string }[]
  stdinMode: 'closed'
  resources: { projectRoot: string; writeScopes: string[]; outputScope: string }
  inputSnapshot: {
    roots: string[]
    coverage: { scope: string; fileCount: number; gaps: string[] }
    digest: string
    monitor: { kind: 'watch' | 'snapshot'; health: 'ok' | 'degraded' | 'lost' }
    macros: string[]
    toolIdentity: { path: string; version: string }
    linker: { script: string; digest: string }
  }
  expectedArtifacts: { dir: string; pattern: string; role: 'hex' }[]
  artifactCommit: { dir: string; verify: 'hash' }
  steps: ResolvedPlanStep[]
  idempotencyKey: string
  toolVersion: string
  policyVersion: string
  contractVersion: string
  digestSpecVersion: string
  createdAt: string
}

export interface ImpactAssessment {
  assessmentId: string
  planId: string
  planDigest: string
  affectedDomains: ('host_process' | 'host_file' | 'target_execution' | 'target_volatile'
    | 'target_persistent' | 'connection' | 'session')[]
  reversibility: 'reversible' | 'partially_reversible' | 'irreversible'
  observability: 'observable' | 'partially_observable' | 'unobservable'
  physicalEffectPotential: 'none' | 'present' | 'hazardous'
  admission: 'allow' | 'deny'
  requiredConfirmation: 'none' | 'standard' | 'strong' | 'dual'
  requiresRecoveryPlan: boolean
  readOnlyAdmissible: boolean
  policyVersion: string
  contractVersion: string
  assessmentDigest: string
  assessedAt: string
}

export interface ApprovalRecord {
  approvalId: string
  planDigest: string
  assessmentDigest: string
  policyVersion: string
  contractVersion: string
  decidedBy: string
  decidedAt: string
  expiresAt: string
}

export interface RecoveryProjection {
  recoveryId: string
  revision: number
  operationId: string
  projectedAt: string
  reason: 'host_restart' | 'lost_result' | 'stop_unconfirmed'
  evidenceRefs: EvidenceRef[]
  occupancyDecision: 'keep' | 'release_pending'
}

export interface RecoveryVerification {
  verificationId: string
  revision: number
  operationId: string
  projectionRef: { recoveryId: string; revision: number }
  verifiedAt: string
  conclusion: 'not_dispatched' | 'executed_decidable' | 'undecidable'
  evidenceRefs: EvidenceRef[]
  decidedBy: { kind: 'user' | 'operator'; id: string }
  notes?: string
}

/** 结果写入前发现的契约违背；一律记 `internal`，不得降级成业务失败。 */
export class ContractViolation extends Error {
  constructor(readonly invariant: string, message: string) {
    super(`${invariant}: ${message}`)
    this.name = 'ContractViolation'
  }
}
