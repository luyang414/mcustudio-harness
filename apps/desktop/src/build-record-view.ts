/**
 * 构建记录的视图模型：把操作 Host 的 DD-06 读模型翻译成页面 DTO。
 *
 * 页面显示的不是操作记录本身：记录以 `operationId` 为准，结论、停止请求与释放
 * 证据分别保存。这里集中决定三件容易写错的事：
 * - 只有 `ended + succeeded` 且产物指纹齐全时才提供可用 HEX；
 * - `result_unknown` 且仍有占用时提供「重新核对」，已释放的历史项不阻塞；
 * - 等待项、运行项、结束项各自的可执行动作不同，不能共用一个「取消」。
 */
import type {
  BuildArtifactView,
  BuildEvidenceView,
  BuildPhaseResult,
  BuildPlanFactsView,
  BuildRecordResult,
  BuildRecordView,
  BuildSummaryView,
  BuildToolchain,
  McuFailureCode,
  McuOperationLifecycle,
  McuOperationOutcome,
} from '@agent-desktop/desktop-protocol'
import { buildDiagnosticAt, MCU_FAILURE_LABELS } from '@agent-desktop/desktop-protocol'
import type {
  FailureCode,
  ImpactAssessment,
  OperationLifecycle,
  OperationOutcome,
  OperationResult,
  RecoveryProjection,
  RecoveryVerification,
  ResolvedPlan,
} from '@agent-desktop/operation-host'

export interface McuOperationRecordDto {
  operationId: string
  projectId: string
  sessionId: string
  requestId: string
  entry: 'page' | 'legacy'
  lifecycle: OperationLifecycle
  createdAt: string
  updatedAt: string
  recordRevision: number
  buildConfigId?: string
  buildConfigRevision?: number
  configDigest?: string
  contextRecordId?: string
  dispatchSeq?: number
  runToken?: string
  reason?: string
  awaitingReason?: string
  replacedBy?: string
  stop?: { requestedAt: string; deadlineAt: string }
  legacyResult?: unknown
  legacyRequest?: unknown
}

export interface McuOccupancyDto {
  occupancyId: string
  projectId: string
  operationId: string
  state: 'active' | 'release_pending' | 'released'
  revision: number
  evidence?: string
}

export interface McuOperationAttemptDto {
  runToken: string
  dispatchSeq: number
  planDigest: string
  configDigest: string
  buildConfigId: string
  buildConfigRevision: number
  archiveDir?: string
  startedAt?: string
  endedAt?: string
  facts?: unknown
}

export interface McuOperationLogDto {
  seq: number
  text: string
  createdAt: string
}

export interface McuOperationReadDto {
  operation: McuOperationRecordDto
  buildToolchain?: BuildToolchain
  result?: OperationResult
  results: OperationResult[]
  logs: McuOperationLogDto[]
  nextAfterLogSeq: number
  hasMore: boolean
  occupancy?: McuOccupancyDto
  attempt?: McuOperationAttemptDto
  pending?: { plan: ResolvedPlan; planDigest: string; assessment: ImpactAssessment; facts?: unknown; createdAt: string }
  recovery?: { projection?: RecoveryProjection; verification?: RecoveryVerification }
}

export const LIFECYCLE_LABELS: Record<McuOperationLifecycle, string> = {
  waiting: '等待派发',
  awaiting_confirmation: '待确认',
  running: '运行中',
  stopping: '停止中',
  ended: '已结束',
  cancelled: '已取消',
  stopped: '已停止',
  result_unknown: '结果未知',
}

export const OUTCOME_LABELS: Record<McuOperationOutcome, string> = {
  blocked: '被阻塞',
  succeeded: '构建成功',
  failed: '构建失败',
  partial_success: '部分完成',
  unverified: '产物未确认',
  unknown: '结果未知',
  not_evaluated: '未执行',
}

export const FAILURE_LABELS: Record<McuFailureCode, string> = MCU_FAILURE_LABELS

function shortId(operationId: string): string {
  return `#${operationId.replace(/^op-/u, '').slice(0, 8)}`
}

export function buildRecordView(read: McuOperationReadDto, log?: McuOperationLogDto[]): BuildRecordView {
  const { operation } = read
  const result = read.result
  const phases = read.buildToolchain === 'cmake-gcc'
    ? result?.steps.flatMap((step): BuildPhaseResult[] => {
      if (step.stepId === 'b0') return [{ phase: 'configure', status: step.status }]
      if (step.stepId === 'b1') return [{ phase: 'build', status: step.status }]
      return []
    })
    : undefined
  const outcomeLabel = result?.outcome === 'partial_success'
    && phases?.some(phase => phase.phase === 'build' && phase.status === 'failed')
    ? '编译失败（配置成功）'
    : result === undefined ? undefined : OUTCOME_LABELS[result.outcome as McuOperationOutcome]
  const artifacts: BuildArtifactView[] = (result?.artifacts ?? []).map(artifact => ({
    artifactId: artifact.artifactId,
    sha256: artifact.sha256,
    size: artifact.size,
    label: `HEX · ${artifact.size} B · ${artifact.sha256.slice(0, 12)}…`,
  }))
  const facts = read.attempt?.facts
  let diagnostics: BuildRecordView['diagnostics']
  if (typeof facts === 'object' && facts !== null && 'diagnostics' in facts) {
    try {
      diagnostics = buildDiagnosticAt(facts.diagnostics, 'diagnostics')
    } catch {
      // Older or incomplete attempt facts may lack a usable summary.
    }
  }
  const releaseState = read.occupancy?.state ?? 'none'
  const enforcementOf = (value: unknown): { level: 'acl' | 'acl-partial'; reasons: string[] } | undefined => {
    if (typeof value !== 'object' || value === null) return undefined
    const enforcement = (value as { enforcement?: unknown }).enforcement
    if (typeof enforcement !== 'object' || enforcement === null) return undefined
    const level = (enforcement as { level?: unknown }).level
    if (level !== 'acl' && level !== 'acl-partial') return undefined
    const reasons = (enforcement as { reasons?: unknown }).reasons
    return { level, reasons: Array.isArray(reasons) ? reasons.filter((reason): reason is string => typeof reason === 'string') : [] }
  }
  // 结果详情看执行时的实际等级；待确认阶段看即将使用的等级。
  const isolation = enforcementOf(read.attempt?.facts) ?? enforcementOf(read.pending?.facts)
  const hexAvailable = operation.lifecycle === 'ended'
    && result?.outcome === 'succeeded'
    && result.failureCode === null
    && artifacts.length > 0
  const notices: string[] = []
  if (operation.replacedBy !== undefined) {
    notices.push(`已被新提交替代（${operation.replacedBy}），旧计划不再生效。`)
  }
  if (operation.lifecycle === 'ended' && result?.outcome === 'unverified') {
    notices.push('产物未确认：不提供可用 HEX，请查看证据与失败原因。')
  }
  if (operation.lifecycle === 'stopped') notices.push('已停止：不会提供可用 HEX。')
  if (operation.lifecycle === 'result_unknown') notices.push('结果未知：执行链是否完全释放尚未核实，该工程暂时不能派发新构建。')
  if (isolation?.level === 'acl-partial') {
    notices.push(`Windows ACL 仅部分生效（DACL-only）：${isolation.reasons.join('；') || '未设置完整性标签'}`)
  }
  if (operation.lifecycle === 'awaiting_confirmation') {
    notices.push('需要更强确认：本次计划的写入范围或影响超出标准档，本切片没有二次确认入口。')
  }
  if (operation.lifecycle === 'ended' && result?.outcome === 'blocked') {
    notices.push('派发前被阻塞：未执行，也未占用工程。')
  }
  if (operation.lifecycle === 'result_unknown' && releaseState === 'released') {
    notices.push('释放已核实：历史结果保持未知，工程占用已解除。')
  }

  const evidence: BuildEvidenceView[] = (result?.evidenceRefs ?? []).map(ref => ({
    evidenceId: ref.evidenceId,
    kind: ref.kind,
    source: ref.source,
    capturedAt: ref.capturedAt,
    ...(ref.locator === undefined ? {} : { locator: ref.locator }),
  }))
  const pendingFacts = read.pending?.facts
  const configureArgv = typeof pendingFacts === 'object' && pendingFacts !== null && 'configureArgv' in pendingFacts
    && Array.isArray(pendingFacts.configureArgv) && pendingFacts.configureArgv.every((arg: unknown) => typeof arg === 'string')
    ? pendingFacts.configureArgv as string[] : undefined
  const outputDirectory = typeof pendingFacts === 'object' && pendingFacts !== null && 'outputDirectory' in pendingFacts
    && typeof pendingFacts.outputDirectory === 'string' ? pendingFacts.outputDirectory : undefined
  const pendingPlan: BuildPlanFactsView | undefined = read.pending === undefined ? undefined : {
    planId: read.pending.plan.planId,
    planDigest: read.pending.planDigest,
    executable: read.pending.plan.executable.path,
    argv: [...read.pending.plan.argv],
    ...(configureArgv === undefined ? {} : { configureArgv }),
    cwd: read.pending.plan.cwd,
    writeScopes: [...read.pending.plan.resources.writeScopes],
    outputScope: read.pending.plan.resources.outputScope,
    ...(outputDirectory === undefined ? {} : { outputDirectory }),
    requiredConfirmation: read.pending.assessment.requiredConfirmation,
    inputFileCount: read.pending.plan.inputSnapshot.coverage.fileCount,
    evidenceGaps: [...read.pending.plan.inputSnapshot.coverage.gaps],
    ...(isolation === undefined ? {} : { isolation }),
  }
  const canConfirm = operation.lifecycle === 'awaiting_confirmation'
    && pendingPlan !== undefined
    && pendingPlan.requiredConfirmation === 'standard'
  return {
    operationId: operation.operationId,
    shortId: shortId(operation.operationId),
    projectId: operation.projectId,
    sessionId: operation.sessionId,
    requestId: operation.requestId,
    ...(operation.replacedBy === undefined ? {} : { replacedBy: operation.replacedBy }),
    configLabel: operation.buildConfigId === undefined
      ? '未登记配置'
      : `${operation.buildConfigId}@${operation.buildConfigRevision ?? '?'}`,
    ...(read.buildToolchain === undefined ? {} : { toolchain: read.buildToolchain }),
    lifecycle: operation.lifecycle as McuOperationLifecycle,
    lifecycleLabel: LIFECYCLE_LABELS[operation.lifecycle as McuOperationLifecycle],
    ...(result === undefined ? {} : {
      outcome: result.outcome as McuOperationOutcome,
      ...(outcomeLabel === undefined ? {} : { outcomeLabel }),
    }),
    failureCode: (result?.failureCode ?? null) as McuFailureCode | null,
    ...(result?.failureCode == null ? {} : { failureLabel: FAILURE_LABELS[result.failureCode as McuFailureCode] }),
    ...(operation.reason === undefined ? {} : { reason: operation.reason }),
    ...(operation.awaitingReason === undefined ? {} : { awaitingReason: operation.awaitingReason }),
    ...(result === undefined ? {} : { termination: result.termination, executionState: result.executionState }),
    recordRevision: operation.recordRevision,
    createdAt: operation.createdAt,
    updatedAt: operation.updatedAt,
    hexAvailable,
    artifacts: hexAvailable ? artifacts : [],
    evidence,
    ...(diagnostics === undefined ? {} : { diagnostics }),
    ...(phases === undefined || phases.length === 0 ? {} : { phases }),
    logs: log ?? read.logs,
    nextAfterLogSeq: read.nextAfterLogSeq,
    hasMoreLogs: read.hasMore,
    release: {
      state: releaseState,
      ...(read.occupancy?.evidence === undefined ? {} : { evidence: read.occupancy.evidence }),
    },
    ...(read.recovery?.projection === undefined && read.recovery?.verification === undefined ? {} : {
      recovery: {
        reason: read.recovery?.projection?.reason ?? 'lost_result',
        ...(read.recovery?.verification === undefined ? {} : {
          conclusion: read.recovery.verification.conclusion,
          verifiedAt: read.recovery.verification.verifiedAt,
        }),
      },
    }),
    canCancel: operation.lifecycle === 'waiting' || operation.lifecycle === 'awaiting_confirmation',
    canStop: operation.lifecycle === 'running',
    canConfirm,
    ...(isolation === undefined ? {} : { isolation }),
    ...(pendingPlan === undefined ? {} : { pendingPlan }),
    canRecheckRelease: operation.lifecycle === 'result_unknown' && releaseState !== 'released',
    notices,
  }
}

export function toRecordResult(read: McuOperationReadDto): BuildRecordResult {
  return { view: buildRecordView(read), resultCount: read.results.length }
}

/** 任务主页与历史列表的摘要：只有已核验的成功记录才会带「可用 HEX」标记。 */
export function summarizeOperation(read: McuOperationReadDto): BuildSummaryView {
  const view = buildRecordView(read)
  return {
    operationId: view.operationId,
    shortId: view.shortId,
    projectId: view.projectId,
    lifecycle: view.lifecycle,
    lifecycleLabel: view.lifecycleLabel,
    ...(view.outcomeLabel === undefined ? {} : { outcomeLabel: view.outcomeLabel }),
    configLabel: view.configLabel,
    ...(view.toolchain === undefined ? {} : { toolchain: view.toolchain }),
    sessionId: view.sessionId,
    updatedAt: view.updatedAt,
    hexAvailable: view.hexAvailable,
  }
}

/** 汇总用的生命周期分类，避免页面把 `ended` 直接当成“执行过”。 */
export function executionCategory(read: McuOperationReadDto): 'not_started' | 'started' | 'unknown' {
  return read.result?.executionState ?? 'unknown'
}

export type { FailureCode, OperationOutcome }
