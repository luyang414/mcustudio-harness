/**
 * `OperationResult` 装配与不变量校验。
 *
 * 判定优先级见 设备操作契约-对象与状态机.md §4.4。写入前跑 I1–I16 子集；
 * 违反一律抛 `ContractViolation`（记 `internal`），不得降级成业务失败。
 *
 * 步骤状态表达“这一步是否按计划做完并给出可判定结论”，不表达结论好坏：
 * 产物核对确实执行了就是 `succeeded`，产物归属不明由 `outcome` 与
 * `failureCode` 表达。这是本文件最容易写错的地方。
 */
import { randomUUID } from 'node:crypto'
import { OPERATION_RESULT_SCHEMA_VERSION, parseInstant } from './plan.js'
import {
  ContractViolation,
  type ArtifactRef,
  type EvidenceRef,
  type ExecutionState,
  type FailureCode,
  type OperationLifecycle,
  type OperationOutcome,
  type OperationResult,
  type OperationTermination,
  type ResolvedPlanStep,
  type StepResult,
  type StopRecord,
  type TargetEffect,
} from './types.js'

export type ResultDisposition =
  | 'succeeded'
  | 'partial_success'
  | 'unverified'
  | 'failed'
  | 'stopped'
  | 'unknown'
  | 'blocked'
  | 'not_evaluated'

export interface BuildResultInput {
  operationId: string
  disposition: ResultDisposition
  termination: OperationTermination
  executionState: ExecutionState
  targetEffect: TargetEffect
  steps: StepResult[]
  artifacts?: ArtifactRef[]
  evidenceRefs?: EvidenceRef[]
  releaseRef: { occupancyId: string; revision: number } | null
  failureCode?: FailureCode | null
  startedAt?: string
  finalizedAt: string
  executionEndedAt?: string
  processExit?: { exitCode?: number; signal?: string }
  stop?: StopRecord
  recoveryRef?: { verificationId: string; revision: number }
  supersedesResultId?: string
  /** 已生成计划时用于 I2 比对。 */
  planSteps?: readonly ResolvedPlanStep[]
  resultId?: string
}

function hasRequiredProblem(step: StepResult): boolean {
  if (step.status === 'failed' || step.status === 'stopped' || step.status === 'unknown') return true
  return step.required && step.status === 'skipped'
}

/** I6/I15：首个失败（或当作失败的跳过）必需步骤的码。 */
export function firstFailureCode(steps: readonly StepResult[]): FailureCode | null {
  for (const step of steps) {
    if (step.required && hasRequiredProblem(step) && step.failureCode !== undefined) return step.failureCode
  }
  return null
}

/** §4.4 的第 3–4 步：已派发但没有确定成功时，按必需步骤分布判 failed / partial_success。 */
export function outcomeFromSteps(steps: readonly StepResult[]): 'succeeded' | 'failed' | 'partial_success' {
  const required = steps.filter(step => step.required)
  const succeeded = required.filter(step => step.status === 'succeeded').length
  const problems = required.filter(hasRequiredProblem).length
  if (problems === 0) return 'succeeded'
  return succeeded === 0 ? 'failed' : 'partial_success'
}

function outcomeFor(input: BuildResultInput): OperationOutcome {
  switch (input.disposition) {
    case 'succeeded': return 'succeeded'
    case 'partial_success': return outcomeFromSteps(input.steps)
    case 'unverified': return 'unverified'
    case 'failed': return 'failed'
    case 'blocked': return 'blocked'
    case 'not_evaluated': return 'not_evaluated'
    case 'unknown': return 'unknown'
    case 'stopped': return outcomeFromSteps(input.steps) === 'succeeded' ? 'partial_success' : outcomeFromSteps(input.steps)
  }
}

const SPECIFIC_FAILURE_CODES: readonly FailureCode[] = [
  'environment_missing',
  'environment_changed',
  'project_config_error',
  'connection_failure',
  'artifact_missing',
  'target_response_abnormal',
  'permission_problem',
  'ambiguous_context',
  'timeout',
  'internal',
  'unsupported',
]

function assertFailureCode(value: FailureCode | null): void {
  if (value === null) return
  if (!SPECIFIC_FAILURE_CODES.includes(value)) throw new ContractViolation('I6', `unknown failure code ${String(value)}`)
}

export function assembleBuildResult(input: BuildResultInput): OperationResult {
  const outcome = outcomeFor(input)
  const failureCode = input.failureCode === undefined ? null : input.failureCode
  assertFailureCode(failureCode)

  const result: OperationResult = {
    schemaVersion: OPERATION_RESULT_SCHEMA_VERSION,
    resultId: input.resultId ?? `res-${randomUUID()}`,
    operationId: input.operationId,
    outcome,
    termination: input.termination,
    executionState: input.executionState,
    targetEffect: input.targetEffect,
    steps: input.steps.map(step => ({ ...step, evidenceRefs: [...step.evidenceRefs] })),
    failureCode,
    artifacts: (input.artifacts ?? []).map(artifact => ({ ...artifact })),
    evidenceRefs: (input.evidenceRefs ?? []).map(ref => ({ ...ref })),
    releaseRef: input.releaseRef,
    ...(input.startedAt === undefined ? {} : { startedAt: input.startedAt }),
    finalizedAt: input.finalizedAt,
    ...(input.executionEndedAt === undefined ? {} : { executionEndedAt: input.executionEndedAt }),
    ...(input.processExit === undefined ? {} : { processExit: input.processExit }),
    ...(input.stop === undefined ? {} : { stop: input.stop }),
    ...(input.recoveryRef === undefined ? {} : { recoveryRef: input.recoveryRef }),
    ...(input.supersedesResultId === undefined ? {} : { supersedesResultId: input.supersedesResultId }),
  }
  assertResultInvariants(result, lifecycleFor(outcome, input.termination), input.planSteps)
  return result
}

/** outcome + termination 决定记录应有的生命周期；写入前用它交叉核对。 */
export function lifecycleFor(outcome: OperationOutcome, termination: OperationTermination): OperationLifecycle {
  if (outcome === 'not_evaluated') return 'cancelled'
  if (outcome === 'unknown') return 'result_unknown'
  if (termination === 'stopped') return 'stopped'
  return 'ended'
}

export function assertResultInvariants(
  result: OperationResult,
  lifecycle: OperationLifecycle,
  planSteps?: readonly ResolvedPlanStep[],
): void {
  // I1：记录生命周期与结果相容。
  if (lifecycleFor(result.outcome, result.termination) !== lifecycle) {
    throw new ContractViolation('I1', `outcome ${result.outcome} 与生命周期 ${lifecycle} 不相容`)
  }

  // I2：计划已生成时步骤必须逐项对齐。
  if (planSteps !== undefined) {
    if (result.steps.length !== planSteps.length) {
      throw new ContractViolation('I2', `结果步骤数 ${result.steps.length} 与计划 ${planSteps.length} 不一致`)
    }
    planSteps.forEach((step, index) => {
      const actual = result.steps[index]
      if (actual === undefined || actual.stepId !== step.stepId || actual.required !== step.required) {
        throw new ContractViolation('I2', `第 ${index + 1} 个步骤与计划不一致`)
      }
    })
  }

  // I3：计划未生成即阻塞时步骤为空，且必须有操作级失败码。
  if (result.outcome === 'blocked') {
    if (planSteps === undefined && result.steps.length !== 0) throw new ContractViolation('I3', '无计划的阻塞结果不得带步骤')
    if (result.failureCode === null) throw new ContractViolation('I3', 'blocked 必须有操作级失败码')
    if (result.executionState !== 'not_started' || result.targetEffect !== 'unchanged') {
      throw new ContractViolation('I3', 'blocked 必须是 not_started + unchanged')
    }
    if (result.termination !== 'completed') throw new ContractViolation('I3', 'blocked 的 termination 必须是 completed')
  }

  // I4：派发前取消/拒绝/过期。
  if (result.outcome === 'not_evaluated') {
    if (!['cancelled', 'denied', 'expired'].includes(result.termination)) {
      throw new ContractViolation('I4', `not_evaluated 的 termination 非法：${result.termination}`)
    }
    if (result.executionState !== 'not_started' || result.targetEffect !== 'unchanged') {
      throw new ContractViolation('I4', 'not_evaluated 必须是 not_started + unchanged')
    }
    if (result.failureCode !== null) throw new ContractViolation('I4', 'not_evaluated 不得带失败码')
    if (result.steps.some(step => step.status !== 'not_started')) {
      throw new ContractViolation('I4', 'not_evaluated 的步骤必须全部为 not_started')
    }
  }

  // I5：停止必须有停止记录，且请求时间早于结果落定时间。
  if (result.termination === 'stopped') {
    if (result.stop === undefined) throw new ContractViolation('I5', 'termination=stopped 缺少停止记录')
    const requested = parseInstant(result.stop.requestedAt)
    const finalized = parseInstant(result.finalizedAt)
    if (requested === null || finalized === null || requested > finalized) {
      throw new ContractViolation('I5', '停止请求时间必须早于 finalizedAt')
    }
    if (result.executionState !== 'started') throw new ContractViolation('I5', '停止结果必须是已启动')
  }

  // I6 / I15：失败码必须等于首个失败必需步骤的码。
  if (result.outcome === 'failed' || result.outcome === 'partial_success') {
    const expected = firstFailureCode(result.steps)
    const stoppedOnly = result.steps.filter(step => step.required).every(step => step.status === 'succeeded' || step.status === 'stopped')
    if (expected !== null && result.failureCode !== expected) {
      throw new ContractViolation('I6', `失败码 ${String(result.failureCode)} 与首个失败步骤 ${expected} 不一致`)
    }
    if (expected === null && result.failureCode !== null && !stoppedOnly) {
      throw new ContractViolation('I15', '没有失败步骤却带了失败码')
    }
  }
  if (result.outcome === 'succeeded' && result.failureCode !== null) {
    throw new ContractViolation('I6', 'succeeded 不得带失败码')
  }

  // I11：产物指纹与记录必须一致可核验。
  for (const artifact of result.artifacts) {
    if (!/^[a-f0-9]{64}$/u.test(artifact.sha256)) throw new ContractViolation('I11', `产物 ${artifact.artifactId} 的 sha256 格式非法`)
    if (!Number.isSafeInteger(artifact.size) || artifact.size < 0) throw new ContractViolation('I11', `产物 ${artifact.artifactId} 的大小非法`)
  }

  // I12：时间顺序。
  const finalized = parseInstant(result.finalizedAt)
  if (finalized === null) throw new ContractViolation('I12', 'finalizedAt 不可解析')
  if (result.startedAt !== undefined) {
    const started = parseInstant(result.startedAt)
    if (started === null || started > finalized) throw new ContractViolation('I12', 'startedAt 必须早于 finalizedAt')
    if (result.executionEndedAt !== undefined) {
      const ended = parseInstant(result.executionEndedAt)
      if (ended === null || ended < started || ended > finalized) throw new ContractViolation('I12', 'executionEndedAt 必须落在 startedAt 与 finalizedAt 之间')
    }
  }

  // 未启动的结果不得声称执行结束时间或退出码。
  if (result.executionState === 'not_started' && (result.startedAt !== undefined || result.processExit !== undefined)) {
    throw new ContractViolation('I1', 'not_started 的结果不得带启动时间或退出证据')
  }
}
