/**
 * MCU 构建页面与 Op 主机的共享 DTO。
 *
 * 这里只放页面真正需要的字段：生命周期、结论、产物摘要、证据引用、日志游标与
 * 可执行动作。Host 私有的执行阶段、计划内部结构不进入页面协议。
 *
 * 结论只来自 Host 记录：`hexAvailable` 由 `ended + succeeded` 与已核验产物共同
 * 决定，页面不得用 URL 参数或本地缓存覆盖它。
 */

export type McuOperationLifecycle =
  | 'waiting'
  | 'awaiting_confirmation'
  | 'running'
  | 'stopping'
  | 'ended'
  | 'cancelled'
  | 'stopped'
  | 'result_unknown'

export type McuOperationOutcome =
  | 'blocked'
  | 'succeeded'
  | 'failed'
  | 'partial_success'
  | 'unverified'
  | 'unknown'
  | 'not_evaluated'

export type McuFailureCode =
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

/** 失败码的唯一文案来源；主进程投影与页面回执共用，避免两处漂移。 */
export const MCU_FAILURE_LABELS: Record<McuFailureCode, string> = {
  environment_missing: '工具缺失',
  environment_changed: '工具身份与登记不一致',
  project_config_error: '工程配置或构建失败',
  connection_failure: '连接失败',
  artifact_missing: '产物缺失或归属不明',
  target_response_abnormal: '目标响应异常',
  permission_problem: '权限不足或授权失效',
  ambiguous_context: '上下文不明确',
  timeout: '超时',
  internal: '宿主内部错误',
  unsupported: '不支持的操作',
}

/** 页面提交：只有配置编号、修订与请求编号。 */
export interface BuildSubmitRequest {
  configId: string
  revision: number
  requestId: string
}

export interface BuildSubmitResult {
  operationId: string
  lifecycle: McuOperationLifecycle
  recordRevision: number
  buildConfigId?: string
  buildConfigRevision?: number
  outcome?: McuOperationOutcome
  failureCode?: McuFailureCode
  reason?: string
}

export interface BuildLogLineView {
  seq: number
  text: string
  createdAt: string
}

/** Windows ACL 隔离的实际等级；`acl-partial` 必须在页面上明确显示。 */
export interface BuildIsolationView {
  level: 'acl' | 'acl-partial'
  reasons: string[]
}

/** 待确认计划的事实：用户看到的必须是实际要执行的命令与范围。 */
export interface BuildPlanFactsView {
  planId: string
  planDigest: string
  executable: string
  argv: string[]
  configureArgv?: string[]
  cwd: string
  writeScopes: string[]
  outputScope: string
  outputDirectory?: string
  requiredConfirmation: 'none' | 'standard' | 'strong' | 'dual'
  inputFileCount: number
  evidenceGaps: string[]
  isolation?: BuildIsolationView
}

export interface BuildConfirmRequest {
  operationId: string
  planDigest: string
}

export interface BuildArtifactView {
  artifactId: string
  sha256: string
  size: number
  label: string
}

export interface BuildEvidenceView {
  evidenceId: string
  kind: string
  source: string
  capturedAt: string
  locator?: string
}

export const BUILD_TOOLCHAINS = ['gcc', 'keil-mdk', 'cmake-gcc', 'iar-ewarm'] as const
export type BuildToolchain = typeof BUILD_TOOLCHAINS[number]

export const BUILD_PHASES = ['configure', 'build'] as const
export const BUILD_PHASE_STATUSES = ['not_started', 'succeeded', 'failed', 'stopped', 'skipped', 'unknown'] as const
export interface BuildPhaseResult {
  phase: typeof BUILD_PHASES[number]
  status: typeof BUILD_PHASE_STATUSES[number]
}

export interface BuildDiagnosticSummary {
  phase: BuildPhaseResult['phase']
  logEvidenceId: string
  errors?: number
  warnings?: number
  flashBytes?: number
  ramBytes?: number
  first?: { severity: 'error' | 'warning'; message: string }
}

export interface BuildRecordView {
  diagnostics?: BuildDiagnosticSummary
  phases?: BuildPhaseResult[]
  operationId: string
  shortId: string
  projectId: string
  sessionId: string
  requestId: string
  /** 被新提交替代时指向新操作。 */
  replacedBy?: string
  configLabel: string
  toolchain?: BuildToolchain
  lifecycle: McuOperationLifecycle
  lifecycleLabel: string
  outcome?: McuOperationOutcome
  outcomeLabel?: string
  failureCode: McuFailureCode | null
  failureLabel?: string
  reason?: string
  awaitingReason?: string
  termination?: string
  executionState?: string
  recordRevision: number
  createdAt: string
  updatedAt: string
  hexAvailable: boolean
  artifacts: BuildArtifactView[]
  evidence: BuildEvidenceView[]
  logs: BuildLogLineView[]
  nextAfterLogSeq: number
  hasMoreLogs: boolean
  release: {
    state: 'active' | 'release_pending' | 'released' | 'none'
    evidence?: string
  }
  recovery?: {
    reason: string
    conclusion?: 'not_dispatched' | 'executed_decidable' | 'undecidable'
    verifiedAt?: string
  }
  canCancel: boolean
  canStop: boolean
  canConfirm: boolean
  canRecheckRelease: boolean
  /** 实际生效的 Windows ACL 隔离等级；未知表示尚未建立写入限制。 */
  isolation?: BuildIsolationView
  pendingPlan?: BuildPlanFactsView
  notices: string[]
}

export interface BuildSummaryView {
  operationId: string
  shortId: string
  projectId: string
  lifecycle: McuOperationLifecycle
  lifecycleLabel: string
  outcomeLabel?: string
  configLabel: string
  toolchain?: BuildToolchain
  sessionId: string
  updatedAt: string
  hexAvailable: boolean
}

export interface BuildRecordQuery {
  operationId: string
  afterLogSeq?: number
  limit?: number
}

export const BUILD_BACKENDS = ['keil', 'makefile', 'cmake', 'iar'] as const
export type BuildBackend = typeof BUILD_BACKENDS[number]

export type ProjectBuildCommand =
  | { action: 'build'; requestedBackend?: BuildBackend }
  | { candidateId: string }

export interface BuildCandidate {
  id: string
  entryPath: string
  target: string
  toolchain: BuildToolchain
  displayName: string
  toolPath: string
  toolVersion: string
}

export type BuildPreparation =
  | { status: 'ready'; candidate: BuildCandidate }
  | { status: 'choose'; entries: readonly BuildCandidate[] }
  | { status: 'unavailable'; message: string; detail?: string }

export type ProjectBuildSubmission = BuildPreparation | { status: 'submitted'; receipt: BuildSubmitResult }

export interface BuildRecordResult {
  view: BuildRecordView
  /** 仅用于调试：记录修订与结果修订是不同层次。 */
  resultCount: number
}

export interface BuildListQuery {
  /** Host 会话编号，用于在工程范围内筛选后分页。 */
  sessionId?: string
  cursor?: string
  limit?: number
}

export interface BuildListResult {
  records: BuildSummaryView[]
  nextCursor?: string
}

export interface BuildActionRequest {
  operationId: string
  action: 'cancel' | 'stop'
}

export interface BuildActionResponse {
  lifecycle: McuOperationLifecycle
  stopping: boolean
}

export interface BuildRecheckRequest {
  operationId: string
}

export interface BuildRecheckResponse {
  released: boolean
  evidence: string
}
