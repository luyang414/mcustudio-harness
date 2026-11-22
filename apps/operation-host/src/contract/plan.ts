/**
 * 构建计划、影响评估与授权绑定。
 *
 * 计划只带事实：谁生成的、用了什么可执行文件、参数、工作目录、写范围与输入
 * 证据范围。影响与确认强度由这里的规则算出，调用方不能传入
 * `impact` / `requiresConfirmation`。
 *
 * 摘要规则见 `canonical.ts`；授权校验实现 A1–A5，时间按时间点比较而不是字符串
 * 比较（`06:00+01:00` 早于 `05:30Z`，按字符串比会错误放行）。
 */
import { randomUUID } from 'node:crypto'
import { digestOf, DIGEST_SPEC_VERSION } from './canonical.js'
import type {
  ApprovalRecord,
  ImpactAssessment,
  ResolvedPlan,
  ResolvedPlanStep,
} from './types.js'

/** 与设计仓库样例一致的版本号；变更字段语义时同步升主版本。 */
export const OPERATION_RESULT_SCHEMA_VERSION = '0.1'
export const BUILD_CONTRACT_VERSION = '1.0'
export const BUILD_POLICY_VERSION = 'policy/1'
export const BUILD_TOOL_VERSION = 'build-tool/1'

export type SessionTier = 'read_only' | 'workspace_write' | 'danger_full_access'
export type ImpactStrength = 'none' | 'standard' | 'strong' | 'dual'

export interface BuildExecutableIdentity {
  path: string
  version: string
  size: number
  sha256: string
}

export interface BuildInputSnapshotFacts {
  roots: string[]
  coverage: { scope: string; fileCount: number; gaps: string[] }
  digest: string
  monitor: { kind: 'watch' | 'snapshot'; health: 'ok' | 'degraded' | 'lost' }
  macros: string[]
  toolIdentity: { path: string; version: string }
  linker: { script: string; digest: string }
}

export interface BuildPlanFacts {
  operationId: string
  projectId: string
  sessionId: string
  requestId: string
  contextRecordId: string
  projectConfigRevision: number
  profileRevision: number
  connectionGeneration: number
  buildConfigRef: { id: string; revision: number }
  executable: BuildExecutableIdentity
  argv: string[]
  configureArgv?: string[]
  managedInputs?: { path: string; sha256: string }[]
  cwd: string
  envWhitelist: { name: string; valueRef: string }[]
  resources: { projectRoot: string; writeScopes: string[]; outputScope: string }
  inputSnapshot: BuildInputSnapshotFacts
  expectedArtifacts: { dir: string; pattern: string; role: 'hex' }[]
  artifactCommit: { dir: string; verify: 'hash' }
  createdAt: string
}

/** 计划步骤：先跑构建，再核对输入封存与产物归属。两个都必需。 */
function buildSteps(facts: BuildPlanFacts): ResolvedPlanStep[] {
  return [
    ...(facts.configureArgv === undefined ? [] : [{
      stepId: 'b0',
      order: 0,
      required: true,
      kind: 'spawn' as const,
      inputDigest: buildStepInputDigest(facts, facts.configureArgv, facts.managedInputs),
    }]),
    {
      stepId: 'b1',
      order: 1,
      required: true,
      kind: 'spawn',
      inputDigest: buildStepInputDigest(facts, facts.argv, facts.managedInputs),
    },
    {
      stepId: 'b2',
      order: 2,
      required: true,
      kind: 'verify',
      inputDigest: digestOf({ inputSnapshot: facts.inputSnapshot, expectedArtifacts: facts.expectedArtifacts }),
    },
  ]
}

export function buildStepInputDigest(
  facts: Pick<BuildPlanFacts, 'executable' | 'cwd' | 'envWhitelist' | 'resources'>,
  argv: string[],
  managedInputs?: BuildPlanFacts['managedInputs'],
): string {
  return digestOf({
    executable: facts.executable, argv, cwd: facts.cwd, envWhitelist: facts.envWhitelist,
    ...(managedInputs === undefined ? {} : { managedInputs, resources: facts.resources }),
  })
}

export function createBuildPlan(facts: BuildPlanFacts): ResolvedPlan {
  return {
    schemaVersion: OPERATION_RESULT_SCHEMA_VERSION,
    planId: `plan-${randomUUID()}`,
    operationId: facts.operationId,
    operation: 'build',
    projectId: facts.projectId,
    sessionId: facts.sessionId,
    hostPlatform: 'windows',
    projectConfigRevision: facts.projectConfigRevision,
    profileRevision: facts.profileRevision,
    connectionGeneration: facts.connectionGeneration,
    contextRecordId: facts.contextRecordId,
    buildConfigRef: { id: facts.buildConfigRef.id, revision: facts.buildConfigRef.revision },
    executable: facts.executable,
    argv: facts.argv,
    cwd: facts.cwd,
    envWhitelist: facts.envWhitelist,
    stdinMode: 'closed',
    resources: facts.resources,
    inputSnapshot: facts.inputSnapshot,
    expectedArtifacts: facts.expectedArtifacts,
    artifactCommit: facts.artifactCommit,
    steps: buildSteps(facts),
    // 幂等键由宿主派生：同一请求编号 + 同一规范化参数得到同一键，调用方不能指定。
    idempotencyKey: `idem-${digestOf({
      requestId: facts.requestId,
      operation: 'build',
      buildConfigRef: facts.buildConfigRef,
      executable: facts.executable.path,
      argv: facts.argv,
      ...(facts.configureArgv === undefined ? {} : { configureArgv: facts.configureArgv }),
      cwd: facts.cwd,
      outputScope: facts.resources.outputScope,
    })}`,
    toolVersion: BUILD_TOOL_VERSION,
    policyVersion: BUILD_POLICY_VERSION,
    contractVersion: BUILD_CONTRACT_VERSION,
    digestSpecVersion: DIGEST_SPEC_VERSION,
    createdAt: facts.createdAt,
  }
}

export function planDigest(plan: ResolvedPlan): string {
  return digestOf(plan)
}

function isInside(root: string, candidate: string): boolean {
  const normalizedRoot = root.replace(/[\\/]+$/u, '').toLowerCase()
  const normalizedCandidate = candidate.replace(/[\\/]+$/u, '').toLowerCase()
  return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(`${normalizedRoot}\\`)
    || normalizedCandidate.startsWith(`${normalizedRoot}/`)
}

export interface BuildImpact {
  assessment: ImpactAssessment
  /** 便于页面解释：命中的强度行与越界范围。不写进评估对象，摘要只覆盖 schema 字段。 */
  matchedRule: 'S1_workspace_host_write' | 'S2_outside_project_write'
  escapingScopes: string[]
}

/**
 * 构建的影响只落在主机：起进程、写工程内目录，不触达目标。
 * 写范围越出工程根时按 S2 提高到 `strong`，并在页面上要求二次确认。
 */
export function assessBuildPlan(plan: ResolvedPlan, assessedAt: string): BuildImpact {
  const escapingScopes = [...plan.resources.writeScopes, plan.resources.outputScope]
    .filter(scope => !isInside(plan.resources.projectRoot, scope))
  const matchedRule = escapingScopes.length === 0 ? 'S1_workspace_host_write' : 'S2_outside_project_write'
  const body: Omit<ImpactAssessment, 'assessmentDigest'> = {
    assessmentId: `as-${randomUUID()}`,
    planId: plan.planId,
    planDigest: planDigest(plan),
    affectedDomains: ['host_process', 'host_file'],
    reversibility: 'reversible',
    observability: 'observable',
    physicalEffectPotential: 'none',
    admission: 'allow',
    requiredConfirmation: matchedRule === 'S1_workspace_host_write' ? 'standard' : 'strong',
    requiresRecoveryPlan: false,
    readOnlyAdmissible: false,
    policyVersion: plan.policyVersion,
    contractVersion: plan.contractVersion,
    assessedAt,
  }
  return {
    assessment: { ...body, assessmentDigest: digestOf(body) },
    matchedRule,
    escapingScopes: [...new Set(escapingScopes)].sort(),
  }
}

/** 与主机权限档合成：`effective = max(impactStrength, tierFloor)`，拒绝优先。 */
export function effectiveConfirmation(
  assessment: ImpactAssessment,
  tier: SessionTier,
): { decision: 'allow' | 'deny'; strength: ImpactStrength; tierFloor: ImpactStrength | 'deny' } {
  if (tier === 'read_only') return { decision: 'deny', strength: 'none', tierFloor: 'deny' }
  const tierFloor: ImpactStrength = tier === 'workspace_write' ? 'standard' : 'none'
  const order: ImpactStrength[] = ['none', 'standard', 'strong', 'dual']
  const impact = order.indexOf(assessment.requiredConfirmation)
  const floor = order.indexOf(tierFloor)
  return { decision: 'allow', strength: order[Math.max(impact, floor)] ?? 'dual', tierFloor }
}

const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,3}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u

/**
 * 解析 RFC 3339 子集。闰秒、缺时区、日历无效的日期一律返回 null：
 * 解析器自动归一（例如把 2 月 30 日变成 3 月 2 日）会让 A4/A5 被绕过。
 */
export function parseInstant(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const match = INSTANT.exec(value)
  if (match === null) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const monthLengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  const monthLength = monthLengths[month - 1]
  if (monthLength === undefined || day < 1 || day > monthLength) return null
  const milliseconds = Date.parse(value)
  return Number.isFinite(milliseconds) ? milliseconds : null
}

export interface ApprovalViolation {
  invariant: 'A1' | 'A2' | 'A3' | 'A4' | 'A5'
  message: string
}

export interface ApprovalEvaluation {
  decision: 'dispatch' | 'reject'
  failureCode: 'permission_problem' | null
  reason: 'approval_expired' | 'approval_invalid' | null
  violations: ApprovalViolation[]
}

/** A1–A5。任一不满足都拒绝派发，并记 `permission_problem`。 */
export function evaluateApproval(
  plan: ResolvedPlan,
  assessment: ImpactAssessment,
  approval: ApprovalRecord,
  nowIso: string,
): ApprovalEvaluation {
  const violations: ApprovalViolation[] = []
  const add = (invariant: ApprovalViolation['invariant'], message: string): void => { violations.push({ invariant, message }) }

  const recomputedPlan = planDigest(plan)
  const { assessmentDigest: _stored, ...assessmentBody } = assessment
  const recomputedAssessment = digestOf(assessmentBody)

  if (approval.planDigest !== recomputedPlan) add('A1', '审批绑定的计划摘要与重算值不一致')
  if (approval.assessmentDigest !== recomputedAssessment) add('A2', '审批绑定的评估摘要与重算值不一致')
  if (approval.policyVersion !== plan.policyVersion) add('A3', `审批策略版本 ${approval.policyVersion} 与计划 ${plan.policyVersion} 不一致`)
  if (approval.contractVersion !== plan.contractVersion) add('A3', `审批契约版本 ${approval.contractVersion} 与计划 ${plan.contractVersion} 不一致`)

  const expiresAt = parseInstant(approval.expiresAt)
  const now = parseInstant(nowIso)
  if (expiresAt === null) add('A4', '缺少可解析的 expiresAt，无法判断授权是否仍然有效')
  if (now === null) add('A4', `当前时间 ${nowIso} 不可解析`)
  if (expiresAt !== null && now !== null && now >= expiresAt) add('A4', `审批已于 ${approval.expiresAt} 过期`)

  const decidedAt = parseInstant(approval.decidedAt)
  if (decidedAt === null) add('A5', '缺少可解析的 decidedAt，无法核对授权时序')
  if (decidedAt !== null && expiresAt !== null && decidedAt > expiresAt) add('A5', `审批决定时间 ${approval.decidedAt} 晚于过期时间 ${approval.expiresAt}`)

  const expired = violations.some(violation => violation.invariant === 'A4' && violation.message.includes('过期'))
  return {
    decision: violations.length === 0 ? 'dispatch' : 'reject',
    failureCode: violations.length === 0 ? null : 'permission_problem',
    reason: violations.length === 0 ? null : expired ? 'approval_expired' : 'approval_invalid',
    violations,
  }
}

/** 页面显式提交构建即标准确认；强/双档必须另有确认入口，本切片不生成。 */
export function createBuildApproval(input: {
  plan: ResolvedPlan
  assessment: ImpactAssessment
  decidedBy: string
  decidedAt: string
  expiresAt: string
}): ApprovalRecord {
  return {
    approvalId: `ap-${randomUUID()}`,
    planDigest: digestOf(input.plan),
    assessmentDigest: input.assessment.assessmentDigest,
    policyVersion: input.plan.policyVersion,
    contractVersion: input.plan.contractVersion,
    decidedBy: input.decidedBy,
    decidedAt: input.decidedAt,
    expiresAt: input.expiresAt,
  }
}

/** 同一 `(projectId, requestId)` 的重复提交靠这个摘要判别是重试还是参数冲突。 */
export function requestDigest(input: unknown): string {
  return digestOf(input)
}
