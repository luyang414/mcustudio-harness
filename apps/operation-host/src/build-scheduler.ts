/**
 * 构建调度器：队列 → 派发闸口 → 执行 → 证据封存 → 结果。
 *
 * 关键约束：
 * - 只有闸口能派发。闸口重新解析配置快照、重算计划与评估摘要、复核授权 A1–A5，
 *   并在同一事务里写入派发意图与占用；离线契约测试不替代这里。
 * - Main 提交经候选复核得到的配置编号、修订与请求编号。执行参数由操作 Host 从登记快照解析。
 * - 重启后不重放；`result_unknown` 保持占用，直到主进程给出可核验的释放证据。
 * - 成功只在输入证据与产物归属都完整时给出，其余一律 `unverified`。
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { setImmediate as yieldToPort } from 'node:timers/promises'
import { AclSandbox } from '@agent-desktop/sandbox'
import { BuildArchive, CMAKE_PHASE_LOGS, UV4_LOG_NAME } from './build-archive.js'
import { BuildDiagnosticReader } from './build-diagnostics.js'
import { validateBuildConfigSnapshot, verifyManagedPath, type BuildConfigSnapshot } from './config-snapshot.js'
import { archiveFreshHex, readManagedDepfiles, readNativeHex, verifyManagedBuildInputs } from './managed-build-evidence.js'
import {
  assessBuildPlan,
  buildStepInputDigest,
  type BuildImpact,
  createBuildApproval,
  createBuildPlan,
  effectiveConfirmation,
  evaluateApproval,
  planDigest,
  requestDigest,
  type SessionTier,
} from './contract/plan.js'
import { assembleBuildResult, lifecycleFor } from './contract/result.js'
import type {
  ArtifactRef,
  EvidenceRef,
  FailureCode,
  OperationLifecycle,
  OperationResult,
  ResolvedPlan,
  StepResult,
} from './contract/types.js'
import { classifyDependencyCoverage, collectDependencyFiles, type DependencyCoverage } from './dependency-scan.js'
import { validateIntelHex } from './hex.js'
import { diffInputSnapshots, discoverLinkerScript, takeInputSnapshot, type InputSnapshot } from './input-snapshot.js'
import { scanLinkerIncludes, findLinkerScriptInLog } from './linker-scan.js'
import { defaultMonitorFactory, type InputMonitor, type MonitorFactory, type SealResult } from './input-monitor.js'
import type { OperationHostPort } from './service.js'
import { OperationStore, StoreError, type OperationRecord } from './store.js'

export interface BuildRequest {
  projectId: string
  sessionId: string
  requestId: string
  buildConfigId: string
  executable: string
  args: string[]
  cwd: string
  /** 白名单环境变量的实际值；只在本进程内存里，由配置快照登记时带入。 */
  env: Record<string, string>
  /**
   * 受限令牌句柄。存在时以该令牌启动构建工具：进程只能在 ACL 授予的工程目录与
   * 临时目录内写入，计划里的 `writeScopes` 才有实际约束力。
   */
  restrictedToken?: bigint
}

export interface BuildProcessResult {
  exitCode?: number
  activeProcesses: number
}

export interface PreparedBuild {
  pid: number
  jobHandle: string
  resume(): void | Promise<void>
  wait(): Promise<BuildProcessResult>
  stop(): void | Promise<void>
  close(): void
}

export interface BuildProcessFactory {
  prepare(request: BuildRequest, onOutput: (stream: 'stdout' | 'stderr', text: string) => void): Promise<PreparedBuild>
}

/** 无法确认进程是否已退出的启动失败。 */
export class BuildPreparationUncertain extends Error {}

export interface SubmitBuildInput {
  projectId: string
  sessionId: string
  requestId: string
  buildConfigId: string
  buildConfigRevision: number
  contextRecordId?: string
  sessionTier: SessionTier
}

export interface OperationReceipt {
  operationId: string
  lifecycle: OperationLifecycle
  recordRevision: number
  buildConfigId?: string
  buildConfigRevision?: number
  outcome?: string
  termination?: string
  failureCode?: FailureCode
  reason?: string
}

interface ActiveRun {
  stage: 'preparing' | 'adopting' | 'running' | 'finalizing'
  stopRequested: boolean
  prepared?: PreparedBuild
  stopPromise?: Promise<void>
  stopTimer?: ReturnType<typeof setTimeout>
  abandoned: boolean
}

/** 文件系统写入限制：受限令牌 + 专用临时目录。拿不到就不派发。 */
export interface BuildEnforcement {
  token: bigint
  tempDir: string
  level: 'acl' | 'acl-partial'
  reasons: string[]
  dispose(): void
}

export type EnforcementFactory = (projectRoot: string) => BuildEnforcement

/** 复用现有 ACL 沙箱：受限令牌 + 能力 SID 授予工程目录写权限 + 可撤消的临时目录。 */
function defaultEnforcementFactory(projectRoot: string): BuildEnforcement {
  if (process.platform !== 'win32') throw new Error('文件系统写入限制只在 Windows 上可用')
  const sandbox = AclSandbox.create({ workspaceRoot: projectRoot, mode: 'workspace-write', integrity: 'auto' })
  return {
    token: sandbox.nativeToken,
    tempDir: sandbox.nativeTempDir,
    level: sandbox.enforcement.level,
    reasons: sandbox.enforcement.reasons,
    dispose: () => { sandbox.dispose() },
  }
}

export interface SchedulerOptions {
  monitorFactory?: MonitorFactory
  enforcementFactory?: EnforcementFactory
  now?: () => Date
  stopDeadlineMs?: number
  approvalTtlMs?: number
  /** 工具身份读取；测试可注入，生产用真实文件。 */
  readToolIdentity?: (path: string) => { size: number; sha256: string }
  /**
   * 派发前向主进程重新核对当前会话与权限档。主进程在确认等待期间可能已切到
   * 更严档位；Host 不能只信任确认入口那一次的读数。
   */
  authorizationProvider?: (input: {
    operationId: string
    projectRoot: string
    sessionId: string
  }) => Promise<{ sessionId: string; sessionTier: SessionTier } | undefined>
}

const APPROVAL_TTL_MS = 10 * 60 * 1000
const STOP_DEADLINE_MS = 15_000
const KEIL_EVIDENCE_GAP = 'keil-native-build-evidence-unavailable'
const IAR_EVIDENCE_GAP = 'iar-native-dependency-evidence-unavailable'

function managedBuildFacts(snapshot: BuildConfigSnapshot) {
  return {
    ...(snapshot.configureArgv === undefined ? {} : { configureArgv: snapshot.configureArgv }),
    ...(snapshot.outputDirectory === undefined ? {} : { outputDirectory: snapshot.outputDirectory }),
  }
}

function managedExclusions(snapshot: BuildConfigSnapshot): string[] {
  return snapshot.outputDirectory === undefined ? [] : [snapshot.outputDirectory]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown, name: string, limit = 512): string {
  if (typeof value !== 'string') throw new Error(`invalid ${name}`)
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > limit || trimmed.includes('\0')) throw new Error(`invalid ${name}`)
  return trimmed
}

function positiveInteger(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw new Error(`invalid ${name}`)
  return value as number
}

export function parseSubmitBuildInput(value: unknown): SubmitBuildInput {
  if (!isRecord(value)) throw new Error('invalid build request')
  const tier = value['sessionTier']
  if (tier !== 'read_only' && tier !== 'workspace_write' && tier !== 'danger_full_access') throw new Error('invalid sessionTier')
  return {
    projectId: text(value['projectId'], 'projectId', 128),
    sessionId: text(value['sessionId'], 'sessionId', 128),
    requestId: text(value['requestId'], 'requestId', 128),
    buildConfigId: text(value['buildConfigId'], 'buildConfigId', 64),
    buildConfigRevision: positiveInteger(value['buildConfigRevision'], 'buildConfigRevision'),
    ...(value['contextRecordId'] === undefined ? {} : { contextRecordId: text(value['contextRecordId'], 'contextRecordId', 128) }),
    sessionTier: tier,
  }
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function launchFailureCode(message: string | undefined): FailureCode {
  if (message !== undefined && /ENOENT|not found|cannot find|no such file/iu.test(message)) return 'environment_missing'
  if (message !== undefined && /EACCES|EPERM|access is denied/iu.test(message)) return 'permission_problem'
  return 'internal'
}

export class OperationBuildScheduler {
  private readonly active = new Map<string, ActiveRun>()
  private readonly runs = new Map<string, Promise<void>>()
  private readonly adoptionWaiters = new Map<string, { resolve(): void; reject(error: Error): void }>()
  private readonly pumping = new Set<string>()
  private readonly repump = new Set<string>()
  private readonly envValues = new Map<string, Record<string, string>>()
  /** 待确认操作已创建的写入限制；确认时复用，避免重复授权与泄漏。 */
  private readonly pendingEnforcements = new Map<string, BuildEnforcement>()
  /** 同一操作的确认请求只允许一个在途，避免争用同一归档与监测资源。 */
  private readonly confirming = new Set<string>()
  private readonly monitorFactory: MonitorFactory
  private readonly enforcementFactory: EnforcementFactory
  private readonly now: () => Date
  private readonly stopDeadlineMs: number
  private readonly approvalTtlMs: number
  private readonly readToolIdentity: (path: string) => { size: number; sha256: string }
  private readonly authorizationProvider?: SchedulerOptions['authorizationProvider']
  private closing = false

  constructor(
    private readonly store: OperationStore,
    private readonly port: OperationHostPort,
    private readonly processFactory: BuildProcessFactory,
    options: SchedulerOptions = {},
  ) {
    this.monitorFactory = options.monitorFactory ?? defaultMonitorFactory
    this.enforcementFactory = options.enforcementFactory ?? defaultEnforcementFactory
    this.now = options.now ?? (() => new Date())
    this.stopDeadlineMs = options.stopDeadlineMs ?? STOP_DEADLINE_MS
    this.approvalTtlMs = options.approvalTtlMs ?? APPROVAL_TTL_MS
    this.readToolIdentity = options.readToolIdentity ?? (path => {
      const stat = statSync(path)
      return { size: stat.size, sha256: sha256File(path) }
    })
    this.authorizationProvider = options.authorizationProvider
  }

  // ---- 配置登记 ----------------------------------------------------------

  registerConfig(value: unknown, envValues?: unknown): {
    confirmed: true
    revision: number
    configDigest: string
    projectConfigRevision: number
  } {
    if (this.closing) throw new Error('operation host is shutting down')
    if (!isRecord(value)) throw new Error('invalid build config snapshot')
    const projectId = text(value['projectId'], 'projectId', 128)
    const validated = validateBuildConfigSnapshot(value, projectId)
    if (!validated.ok) {
      throw new StoreError(validated.code === 'unsupported' ? 'STALE_CONTEXT' : 'CONFIG_CONFLICT', validated.error)
    }
    try {
      verifyManagedBuildInputs(validated.snapshot)
    } catch (error) {
      throw new StoreError('CONFIG_CONFLICT', error instanceof Error ? error.message : 'build input verification failed')
    }
    const now = this.now().toISOString()
    const { supersededRevisions } = this.store.registerConfigSnapshot(validated.snapshot, now)
    this.envValues.set(this.envKey(validated.snapshot), this.readEnvValues(envValues))
    if (supersededRevisions.length > 0) {
      this.port.postMessage({
        type: 'build-config-superseded',
        projectId,
        buildConfigId: validated.snapshot.buildConfigId,
        supersededRevisions,
      })
    }
    return {
      confirmed: true,
      revision: validated.snapshot.revision,
      configDigest: validated.snapshot.configDigest,
      projectConfigRevision: validated.snapshot.projectConfigRevision,
    }
  }

  // ---- 提交与队列 --------------------------------------------------------

  submit(value: unknown): OperationReceipt {
    if (this.closing) throw new Error('operation host is shutting down')
    const input = parseSubmitBuildInput(value)
    const now = this.now().toISOString()
    const snapshot = this.store.resolveConfigSnapshot(input.projectId, input.buildConfigId, input.buildConfigRevision)
    const request = {
      sessionId: input.sessionId,
      buildConfigId: input.buildConfigId,
      buildConfigRevision: input.buildConfigRevision,
      ...(input.contextRecordId === undefined ? {} : { contextRecordId: input.contextRecordId }),
      sessionTier: input.sessionTier,
    }
    const { record, created } = this.store.createOperation({
      projectId: input.projectId,
      sessionId: input.sessionId,
      requestId: input.requestId,
      entry: 'page',
      buildConfigId: input.buildConfigId,
      buildConfigRevision: input.buildConfigRevision,
      ...(snapshot === undefined ? {} : { configDigest: snapshot.configDigest }),
      ...(input.contextRecordId === undefined ? {} : { contextRecordId: input.contextRecordId }),
      requestDigest: requestDigest(request),
      sessionTier: input.sessionTier,
    }, now)
    if (!created) return this.receipt(record)

    if (snapshot === undefined) {
      return this.settleBlocked(record, 'project_config_error', 'build config revision is not registered or was superseded')
    }
    // 同一会话重新提交：旧的等待/待确认项被新操作替代，旧计划不再生效。
    const nowIso = this.now().toISOString()
    for (const prior of this.store.listReplaceableOperations(input.projectId, input.sessionId, record.operationId)) {
      try {
        const result = assembleBuildResult({
          operationId: prior.operationId,
          disposition: 'not_evaluated',
          termination: 'cancelled',
          executionState: 'not_started',
          targetEffect: 'unchanged',
          steps: [],
          finalizedAt: nowIso,
          releaseRef: null,
        })
        this.store.replaceOperation(prior.operationId, result, record.operationId, nowIso, 'replaced_by_new_submission')
        this.disposePendingEnforcement(prior.operationId)
      } catch {
        // 旧项已派发或已结束：不替代，按原状态继续。
      }
    }
    void this.pump(input.projectId)
    return this.receipt(record)
  }

  private receipt(record: OperationRecord, extra: Partial<OperationReceipt> = {}): OperationReceipt {
    return {
      operationId: record.operationId,
      lifecycle: record.lifecycle,
      recordRevision: record.recordRevision,
      ...(record.buildConfigId === undefined ? {} : { buildConfigId: record.buildConfigId }),
      ...(record.buildConfigRevision === undefined ? {} : { buildConfigRevision: record.buildConfigRevision }),
      ...(record.reason === undefined ? {} : { reason: record.reason }),
      ...extra,
    }
  }

  /** 按工程串行：同一工程同时只派发一个操作，其余留在 `waiting`。 */
  private async pump(projectId: string): Promise<void> {
    if (this.closing) return
    if (this.pumping.has(projectId)) {
      this.repump.add(projectId)
      return
    }
    this.pumping.add(projectId)
    try {
      while (!this.closing) {
        if (this.store.openOccupancy(projectId) !== undefined) break
        const next = this.store.nextWaiting(projectId)
        if (next === undefined) break
        await this.prepare(next)
        // 防御：若这一步没有把记录移出 waiting，继续循环只会空转。
        if (this.store.getOperation(next.operationId).operation.lifecycle === 'waiting') break
      }
    } finally {
      this.pumping.delete(projectId)
      if (this.repump.delete(projectId)) void this.pump(projectId)
    }
  }

  private settleBlocked(record: OperationRecord, code: FailureCode, reason: string): OperationReceipt {
    this.disposePendingEnforcement(record.operationId)
    const now = this.now().toISOString()
    const result = assembleBuildResult({
      operationId: record.operationId,
      disposition: 'blocked',
      termination: 'completed',
      executionState: 'not_started',
      targetEffect: 'unchanged',
      steps: [],
      finalizedAt: now,
      releaseRef: null,
      failureCode: code,
      evidenceRefs: [],
    })
    this.store.blockOperation(record.operationId, result, now, reason)
    const updated = this.store.getOperation(record.operationId).operation
    return this.receipt(updated, { outcome: 'blocked', termination: 'completed', failureCode: code, reason })
  }

  /**
   * 派发前的第一段：解析配置、核对工具身份、取起始快照、生成计划与评估。
   *
   * 这里**不派发**。标准档以上一律停在 `awaiting_confirmation`，把计划事实
   * （命令、工作目录、输出范围、输入摘要）交给页面；只有用户看过并确认后才进入
   * `confirm`。这样审批记录绑定的是用户看过的计划，而不是宿主替用户做的决定。
   */
  private async prepare(record: OperationRecord): Promise<void> {
    const snapshot = record.buildConfigId === undefined || record.buildConfigRevision === undefined
      ? undefined
      : this.store.resolveConfigSnapshot(record.projectId, record.buildConfigId, record.buildConfigRevision)
    if (snapshot === undefined) {
      this.settleBlocked(record, 'project_config_error', 'build config revision is no longer current')
      return
    }
    const tool = this.verifyToolIdentity(snapshot)
    if (!tool.ok) {
      this.settleBlocked(record, tool.code, tool.reason)
      return
    }
    try {
      verifyManagedBuildInputs(snapshot)
    } catch (error) {
      this.settleBlocked(record, 'project_config_error', error instanceof Error ? error.message : 'registered build inputs changed')
      return
    }
    const nowIso = this.now().toISOString()
    const roots = [snapshot.projectRoot, ...snapshot.externalRoots]
    // 计划里的监测健康度必须是实际 arm 成功的结果，不是“应该可以”的猜测。
    const probe = this.monitorFactory({ excludedPrefixes: managedExclusions(snapshot) })
    const armed = probe.arm(roots)
    probe.close()
    if (!armed.ready) {
      this.settleBlocked(record, 'internal', `input monitoring is unavailable: ${armed.errors.join('; ').slice(0, 200)}`)
      return
    }
    let inputSnapshot: InputSnapshot
    try {
      inputSnapshot = takeInputSnapshot(roots, nowIso, { excludedPrefixes: managedExclusions(snapshot) })
    } catch (error) {
      this.settleBlocked(record, 'internal', `cannot take the input snapshot: ${error instanceof Error ? error.message : 'unknown error'}`)
      return
    }
    const bundle = this.planFor(record, snapshot, inputSnapshot, nowIso)
    if (bundle === undefined) {
      this.settleBlocked(record, 'internal', 'cannot build the execution plan')
      return
    }
    const effective = effectiveConfirmation(bundle.assessment.assessment, this.sessionTier(record))
    if (effective.decision === 'deny') {
      this.settleBlocked(record, 'permission_problem', 'the current permission tier does not allow host process execution')
      return
    }
    // 写入限制在待确认阶段就建立并把实际等级展示给用户；确认时复用同一实例。
    this.disposePendingEnforcement(record.operationId)
    let enforcement: BuildEnforcement
    try {
      enforcement = this.enforcementFactory(snapshot.projectRoot)
    } catch (error) {
      this.settleBlocked(
        record,
        'permission_problem',
        `文件系统写入限制不可用，已阻止派发：${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}`,
      )
      return
    }
    this.pendingEnforcements.set(record.operationId, enforcement)
    this.store.savePendingDispatch({
      operationId: record.operationId,
      plan: bundle.plan,
      planDigest: planDigest(bundle.plan),
      assessment: bundle.assessment.assessment,
      facts: {
        requiredConfirmation: effective.strength,
        sessionTier: this.sessionTier(record),
        escapingScopes: bundle.assessment.escapingScopes,
        inputDigest: inputSnapshot.digest,
        fileCount: inputSnapshot.files.length,
        evidenceGaps: bundle.gaps,
        ...managedBuildFacts(snapshot),
        enforcement: { level: enforcement.level, reasons: [...enforcement.reasons] },
      },
      reason: `confirmation_required:${effective.strength}`,
      now: nowIso,
    })
    this.port.postMessage({ type: 'build-awaiting-confirmation', operationId: record.operationId, strength: effective.strength })
  }

  /** 生成计划与评估；同一操作的展示计划与实际派发计划是同一份对象。 */
  private planFor(
    record: OperationRecord,
    snapshot: BuildConfigSnapshot,
    inputSnapshot: InputSnapshot,
    nowIso: string,
  ): { plan: ResolvedPlan; assessment: BuildImpact; gaps: string[] } | undefined {
    const keil = snapshot.toolchain === 'keil-mdk'
    const iar = snapshot.toolchain === 'iar-ewarm'
    const linker = keil || iar ? undefined : discoverLinkerScript(inputSnapshot)
    const gaps = [...inputSnapshot.gaps, ...(keil ? [KEIL_EVIDENCE_GAP] : iar ? [IAR_EVIDENCE_GAP]
      : linker === undefined ? ['linker-script-unresolved'] : [])]
    const outputScope = snapshot.outputDirectory ?? snapshot.outputScopeTemplate.replaceAll('{operationId}', record.operationId)
    try {
      const argv = [...snapshot.argv]
      if (keil) {
        const archiveDir = BuildArchive.pathFor(snapshot.projectRoot, record.operationId)
        if (relative(join(archiveDir, 'output'), outputScope) !== '') return undefined
        argv.push('-o', join(archiveDir, UV4_LOG_NAME))
      } else if (snapshot.toolchain === 'gcc') {
        // EIDE Makefile 的硬赋值会覆盖环境变量。MSYS 命令行路径使用正斜杠。
        argv.push(`BUILD_DIR=${outputScope.replaceAll('\\', '/')}`)
      }
      const plan = createBuildPlan({
        operationId: record.operationId,
        projectId: record.projectId,
        sessionId: record.sessionId,
        requestId: record.requestId,
        contextRecordId: record.contextRecordId ?? 'ctx-none',
        projectConfigRevision: snapshot.projectConfigRevision,
        // 本切片没有板卡画像与连接：构建不产生目标后果，两者固定为 1 与 0。
        profileRevision: 1,
        connectionGeneration: 0,
        buildConfigRef: { id: snapshot.buildConfigId, revision: snapshot.revision },
        executable: snapshot.executable,
        argv,
        ...(snapshot.configureArgv === undefined ? {} : { configureArgv: [...snapshot.configureArgv] }),
        ...(snapshot.inputFiles === undefined ? {} : { managedInputs: snapshot.inputFiles }),
        cwd: snapshot.cwd,
        envWhitelist: snapshot.envWhitelist.map(entry => ({ name: entry.name, valueRef: entry.valueRef })),
        resources: {
          projectRoot: snapshot.projectRoot,
          writeScopes: [...snapshot.writeScopes],
          outputScope,
        },
        inputSnapshot: {
          roots: [snapshot.projectRoot, ...snapshot.externalRoots],
          coverage: { scope: 'monitored-roots', fileCount: inputSnapshot.files.length, gaps },
          digest: inputSnapshot.digest,
          monitor: { kind: 'watch', health: 'ok' },
          macros: [...snapshot.macros],
          toolIdentity: { path: snapshot.executable.path, version: snapshot.executable.version },
          linker: linker ?? { script: '(unresolved)', digest: createHash('sha256').update('').digest('hex') },
        },
        expectedArtifacts: keil ? [] : [{ dir: relative(snapshot.projectRoot, outputScope).replace(/\\/gu, '/'), pattern: '*.hex', role: 'hex' }],
        artifactCommit: { dir: relative(snapshot.projectRoot, snapshot.outputDirectory === undefined
          ? outputScope : join(BuildArchive.pathFor(snapshot.projectRoot, record.operationId), 'output')).replace(/\\/gu, '/'), verify: 'hash' },
        createdAt: nowIso,
      })
      return { plan, assessment: assessBuildPlan(plan, nowIso), gaps }
    } catch {
      return undefined
    }
  }

  /**
   * 用户确认：重新核对配置修订、工具身份与起始输入，然后用**同一份**已展示计划
   * 生成审批并派发。任一事实变化都退回待确认，不拿旧确认放行。
   */
  async confirm(
    operationId: string,
    planDigestValue: string,
    decidedBy: string,
    sessionId: string,
    sessionTier: SessionTier,
  ): Promise<OperationReceipt> {
    if (this.closing) throw new Error('operation host is shutting down')
    // 同一操作只允许一个确认在途：第二个请求若继续走归档/监测流程，会与第一个
    // 争同一归档目录，甚至把操作误判成内部错误。这里直接返回冲突，不改状态。
    if (this.confirming.has(operationId)) {
      throw new StoreError('REQUEST_CONFLICT', 'confirmation is already in progress')
    }
    this.confirming.add(operationId)
    try {
      return await this.confirmLocked(operationId, planDigestValue, decidedBy, sessionId, sessionTier)
    } finally {
      this.confirming.delete(operationId)
    }
  }

  private async confirmLocked(
    operationId: string,
    planDigestValue: string,
    decidedBy: string,
    sessionId: string,
    sessionTier: SessionTier,
  ): Promise<OperationReceipt> {
    const read = this.store.getOperation(operationId)
    const record = read.operation
    if (record.lifecycle !== 'awaiting_confirmation' || read.pending === undefined) {
      throw new StoreError('INVALID_STATE', 'operation is not awaiting confirmation')
    }
    const pending = read.pending
    if (pending.planDigest !== planDigestValue) {
      throw new StoreError('STALE_CONTEXT', 'the plan changed since it was shown; review it again')
    }
    if (!(record.awaitingReason ?? '').startsWith('confirmation_required:standard')) {
      // 强/双档需要更强的确认证据，本切片没有对应入口，不能降级成一次点击。
      throw new StoreError('INVALID_STATE', 'this slice only supports standard confirmation')
    }
    // 确认必须来自发起时的同一会话；会话变了，之前看到的计划与授权都不再适用。
    if (record.sessionId !== sessionId) {
      this.store.clearPendingDispatch(operationId)
      throw new StoreError('STALE_CONTEXT', 'the session changed; review the plan and submit again')
    }
    const snapshot = record.buildConfigId === undefined || record.buildConfigRevision === undefined
      ? undefined
      : this.store.resolveConfigSnapshot(record.projectId, record.buildConfigId, record.buildConfigRevision)
    if (snapshot === undefined) {
      this.store.clearPendingDispatch(operationId)
      return this.settleBlocked(record, 'project_config_error', 'build config revision is no longer current')
    }
    // 权限是确认时的事实，不是提交时的旧记录：收紧后必须拒绝或重新确认。
    const current = effectiveConfirmation(pending.assessment, sessionTier)
    if (current.decision === 'deny') {
      this.store.clearPendingDispatch(operationId)
      this.disposePendingEnforcement(operationId)
      return this.settleBlocked(record, 'permission_problem', 'the current permission tier does not allow host process execution')
    }
    // 档位本身也是被确认的事实：`workspace_write` 与 `danger_full_access` 在多数
    // 构建评估下强度相同，只比强度会让换档后的旧确认继续生效。
    const pendingFacts = pending.facts as { requiredConfirmation?: string; sessionTier?: string } | undefined
    if (pendingFacts?.sessionTier !== undefined && pendingFacts.sessionTier !== sessionTier) {
      this.disposePendingEnforcement(operationId)
      this.refreshPending(record, snapshot, sessionTier)
      throw new StoreError('STALE_CONTEXT', 'the permission tier changed; review the plan again')
    }
    const expectedStrength = pendingFacts?.requiredConfirmation
    if (expectedStrength !== undefined && expectedStrength !== current.strength) {
      this.disposePendingEnforcement(operationId)
      this.refreshPending(record, snapshot, sessionTier)
      throw new StoreError('STALE_CONTEXT', 'the permission tier changed; review the plan again')
    }
    const tool = this.verifyToolIdentity(snapshot)
    if (!tool.ok) {
      this.store.clearPendingDispatch(operationId)
      this.disposePendingEnforcement(operationId)
      return this.settleBlocked(record, tool.code, tool.reason)
    }
    try {
      verifyManagedBuildInputs(snapshot)
    } catch (error) {
      this.store.clearPendingDispatch(operationId)
      return this.settleBlocked(record, 'project_config_error', error instanceof Error ? error.message : 'registered build inputs changed')
    }
    // 文件系统写入限制：拿不到受限令牌就不派发，不能只把范围写在计划里。
    let enforcement: BuildEnforcement
    try {
      enforcement = this.takePendingEnforcement(operationId) ?? this.enforcementFactory(snapshot.projectRoot)
    } catch (error) {
      this.store.clearPendingDispatch(operationId)
      return this.settleBlocked(
        record,
        'permission_problem',
        `文件系统写入限制不可用，已阻止派发：${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}`,
      )
    }
    if (pending.plan.projectConfigRevision !== snapshot.projectConfigRevision
      || pending.plan.buildConfigRef.id !== snapshot.buildConfigId
      || pending.plan.buildConfigRef.revision !== snapshot.revision) {
      enforcement.dispose()
      this.refreshPending(record, snapshot, sessionTier)
      throw new StoreError('STALE_CONTEXT', 'project configuration changed since the plan was shown; review it again')
    }
    let archive: BuildArchive
    let archiveDir: string
    try {
      archiveDir = BuildArchive.pathFor(snapshot.projectRoot, record.operationId)
    } catch (error) {
      enforcement.dispose()
      this.store.clearPendingDispatch(operationId)
      return this.settleBlocked(record, 'internal', `cannot prepare the operation archive: ${error instanceof Error ? error.message : 'unknown error'}`)
    }
    const roots = [snapshot.projectRoot, ...snapshot.externalRoots]
    // 记录 arm 时的根身份；无路径事件只能指向根自身的变化，封存时用它复核。
    const rootIdentities = new Map<string, string>()
    for (const root of roots) {
      try {
        rootIdentities.set(root, realpathSync.native(root))
      } catch {
        // 读不到身份时，无路径事件一律判未确认。
      }
    }
    // 先就绪监测、再创建归档：归档自身的目录创建不能落进监测窗口。
    const managedOutput = managedExclusions(snapshot)
    const monitor = this.monitorFactory({ excludedPrefixes: [archiveDir, ...managedOutput] })
    const armed = monitor.arm(roots)
    if (!armed.ready) {
      monitor.close()
      enforcement.dispose()
      return this.settleBlocked(record, 'internal', `input monitoring is unavailable: ${armed.errors.join('; ').slice(0, 200)}`)
    }
    // 只排除本轮监测器实际创建的屏障目录；同名前缀的普通工程输入仍要参与比对。
    const barrierDirs = armed.barriers ?? []
    try {
      if (snapshot.outputDirectory !== undefined) {
        verifyManagedPath(snapshot.projectRoot, snapshot.outputDirectory, 'output')
        mkdirSync(snapshot.outputDirectory, { recursive: true })
        verifyManagedPath(snapshot.projectRoot, snapshot.outputDirectory, 'directory')
      }
    } catch (error) {
      monitor.close()
      enforcement.dispose()
      this.store.clearPendingDispatch(operationId)
      return this.settleBlocked(record, 'project_config_error', `cannot prepare the build output directory: ${error instanceof Error ? error.message : 'unknown error'}`)
    }
    try {
      archive = BuildArchive.create(snapshot.projectRoot, record.operationId)
    } catch (error) {
      monitor.close()
      enforcement.dispose()
      this.store.clearPendingDispatch(operationId)
      return this.settleBlocked(record, 'internal', `cannot prepare the operation archive: ${error instanceof Error ? error.message : 'unknown error'}`)
    }
    const nowIso = this.now().toISOString()
    // 排空归档和预计输出目录创建的通知，再取起始快照。新建输出目录会改变其父目录元数据。
    await monitor.settleBaseline?.()
    let inputSnapshot: InputSnapshot
    try {
      inputSnapshot = takeInputSnapshot(roots, nowIso, { excludedPrefixes: [...archive.excludedPrefixes(), ...barrierDirs, ...managedOutput] })
    } catch (error) {
      monitor.close()
      this.discardArchive(archive)
      enforcement.dispose()
      return this.settleBlocked(record, 'internal', `cannot take the input snapshot: ${error instanceof Error ? error.message : 'unknown error'}`)
    }
    if (inputSnapshot.digest !== pending.plan.inputSnapshot.digest) {
      monitor.close()
      this.discardArchive(archive)
      enforcement.dispose()
      this.refreshPending(record, snapshot, sessionTier)
      throw new StoreError('STALE_CONTEXT', 'project inputs changed since the plan was shown; review it again')
    }
    const approval = createBuildApproval({
      plan: pending.plan,
      assessment: pending.assessment,
      decidedBy,
      decidedAt: nowIso,
      expiresAt: new Date(Date.parse(nowIso) + this.approvalTtlMs).toISOString(),
    })
    const evaluation = evaluateApproval(pending.plan, pending.assessment, approval, nowIso)
    if (evaluation.decision === 'reject') {
      monitor.close()
      this.discardArchive(archive)
      enforcement.dispose()
      this.store.clearPendingDispatch(operationId)
      if (evaluation.reason === 'approval_expired') {
        const result = assembleBuildResult({
          operationId,
          disposition: 'not_evaluated',
          termination: 'expired',
          executionState: 'not_started',
          targetEffect: 'unchanged',
          steps: [],
          finalizedAt: nowIso,
          releaseRef: null,
        })
        this.store.cancelOperation(operationId, result, nowIso, 'approval_expired')
        return this.receipt(this.store.getOperation(operationId).operation)
      }
      return this.settleBlocked(record, 'permission_problem', evaluation.violations.map(violation => `${violation.invariant}: ${violation.message}`).join('; '))
    }
    // 配置修订可能在等待期间被取代：确认起点读到的快照不能代表派发时的当前修订。
    // 与派发事务里的修订核对一起，覆盖整个确认窗口。
    const liveConfig = record.buildConfigId === undefined || record.buildConfigRevision === undefined
      ? undefined
      : this.store.resolveConfigSnapshot(record.projectId, record.buildConfigId, record.buildConfigRevision)
    if (liveConfig === undefined || liveConfig.configDigest !== snapshot.configDigest) {
      monitor.close()
      this.discardArchive(archive)
      enforcement.dispose()
      this.store.clearPendingDispatch(operationId)
      return this.settleBlocked(record, 'project_config_error', 'build config revision is no longer current')
    }
    // 确认入口读到的会话/权限档可能已经过期：等待监测基线期间会话可以切到只读。
    // 派发前再向主进程核对一次；变化就让本次确认失效。
    if (this.authorizationProvider !== undefined) {
      const authorization = await this.authorizationProvider({
        operationId,
        projectRoot: snapshot.projectRoot,
        sessionId,
      })
      if (authorization === undefined || authorization.sessionId !== sessionId) {
        monitor.close()
        this.discardArchive(archive)
        enforcement.dispose()
        this.store.clearPendingDispatch(operationId)
        return this.settleBlocked(record, 'permission_problem', 'the current session is no longer available')
      }
      if (authorization.sessionTier !== sessionTier) {
        monitor.close()
        this.discardArchive(archive)
        enforcement.dispose()
        if (effectiveConfirmation(pending.assessment, authorization.sessionTier).decision === 'deny') {
          this.store.clearPendingDispatch(operationId)
          return this.settleBlocked(record, 'permission_problem', 'the current permission tier does not allow host process execution')
        }
        this.refreshPending(record, snapshot, authorization.sessionTier)
        throw new StoreError('STALE_CONTEXT', 'the permission tier changed while confirming; review the plan again')
      }
    }
    try {
      verifyManagedBuildInputs(snapshot)
    } catch (error) {
      monitor.close()
      this.discardArchive(archive)
      enforcement.dispose()
      this.store.clearPendingDispatch(operationId)
      return this.settleBlocked(record, 'project_config_error', error instanceof Error ? error.message : 'registered build inputs changed')
    }
    const runToken = `run-${randomUUID()}`
    let dispatched
    try {
      dispatched = this.store.beginDispatch({
        operationId,
        plan: pending.plan,
        planDigest: pending.planDigest,
        assessment: pending.assessment,
        approval,
        runToken,
        now: nowIso,
        pendingCreatedAt: pending.createdAt,
        buildConfigId: pending.plan.buildConfigRef.id,
        buildConfigRevision: pending.plan.buildConfigRef.revision,
      })
    } catch (error) {
      monitor.close()
      this.discardArchive(archive)
      enforcement.dispose()
      if (error instanceof StoreError) {
        if (error.code === 'PROJECT_BUSY') throw error
        // 计划已被另一个确认请求替换：本次确认按过期处理，不能落成新的执行尝试，
        // 也不能清掉新请求刚生成的待确认计划。
        if (error.code === 'STALE_CONTEXT') throw error
        // 操作已被取消/结束：把过期确认返回给调用方，不改写取消结论。
        if (error.code === 'INVALID_STATE') throw error
        return this.settleBlocked(record, 'internal', error.message)
      }
      throw error
    }
    this.store.setAttemptArchive(operationId, runToken, archive.dir)
    this.launch({
      record: { ...dispatched.record, runToken },
      snapshot,
      plan: pending.plan,
      archive,
      monitor,
      inputSnapshot,
      linker: snapshot.toolchain === 'gcc' || snapshot.toolchain === 'cmake-gcc' ? discoverLinkerScript(inputSnapshot) : undefined,
      env: this.envFor(snapshot, archive.outputDir, enforcement.tempDir),
      enforcement,
      rootIdentities,
      barrierDirs,
      runToken,
      sessionTier,
    })
    return this.receipt(this.store.getOperation(operationId).operation)
  }

  /** 事实变化后重新生成展示计划；失败时清掉待确认，避免页面停在过期计划上。 */
  private refreshPending(record: OperationRecord, snapshot: BuildConfigSnapshot, tier: SessionTier = this.sessionTier(record)): void {
    const nowIso = this.now().toISOString()
    try {
      const enforcement = this.ensurePendingEnforcement(record, snapshot)
      if (enforcement === undefined) throw new Error('write enforcement is unavailable')
      verifyManagedBuildInputs(snapshot)
      const inputSnapshot = takeInputSnapshot([snapshot.projectRoot, ...snapshot.externalRoots], nowIso, { excludedPrefixes: managedExclusions(snapshot) })
      const bundle = this.planFor(record, snapshot, inputSnapshot, nowIso)
      if (bundle === undefined) throw new Error('plan generation failed')
      this.store.savePendingDispatch({
        operationId: record.operationId,
        plan: bundle.plan,
        planDigest: planDigest(bundle.plan),
        assessment: bundle.assessment.assessment,
        facts: {
          inputDigest: inputSnapshot.digest,
          sessionTier: tier,
          evidenceGaps: bundle.gaps,
          ...managedBuildFacts(snapshot),
          enforcement: { level: enforcement.level, reasons: [...enforcement.reasons] },
        },
        reason: `confirmation_required:${effectiveConfirmation(bundle.assessment.assessment, tier).strength}`,
        now: nowIso,
      })
    } catch {
      this.disposePendingEnforcement(record.operationId)
      this.store.clearPendingDispatch(record.operationId)
    }
  }

  private launch(input: {
    record: OperationRecord
    snapshot: BuildConfigSnapshot
    plan: ResolvedPlan
    archive: BuildArchive
    monitor: InputMonitor
    inputSnapshot: InputSnapshot
    linker: { script: string; digest: string } | undefined
    env: Record<string, string>
    enforcement: BuildEnforcement
    rootIdentities: ReadonlyMap<string, string>
    barrierDirs: readonly string[]
    runToken: string
    sessionTier: SessionTier
  }): void {
    const run = this.run(input)
    this.runs.set(input.record.operationId, run)
    void run.finally(() => {
      if (this.runs.get(input.record.operationId) === run) this.runs.delete(input.record.operationId)
      void this.pump(input.record.projectId)
    }).catch(() => undefined)
  }

  private async run(input: {
    record: OperationRecord
    snapshot: BuildConfigSnapshot
    plan: ResolvedPlan
    archive: BuildArchive
    monitor: InputMonitor
    inputSnapshot: InputSnapshot
    linker: { script: string; digest: string } | undefined
    env: Record<string, string>
    enforcement: BuildEnforcement
    rootIdentities: ReadonlyMap<string, string>
    barrierDirs: readonly string[]
    runToken: string
    sessionTier: SessionTier
  }): Promise<void> {
    const { record, snapshot, plan, archive, monitor, inputSnapshot, linker, env, enforcement, rootIdentities, barrierDirs, runToken } = input
    const operationId = record.operationId
    const keil = snapshot.toolchain === 'keil-mdk'
    const iar = snapshot.toolchain === 'iar-ewarm'
    const configureArgv = snapshot.configureArgv
    const outputDirectory = snapshot.outputDirectory
    const managed = outputDirectory !== undefined
    const enforcementFacts = { level: enforcement.level, reasons: [...enforcement.reasons] }
    const active: ActiveRun = { stage: 'preparing', stopRequested: false, abandoned: false }
    this.active.set(operationId, active)
    const startedAt = this.now().toISOString()
    let prepared: PreparedBuild | undefined
    let exitCode: number | undefined
    let activeProcesses: number | undefined
    let launched = false
    let preparationError: string | undefined
    const evidence: EvidenceRef[] = []
    const backend = iar ? 'iar-ewarm' : configureArgv === undefined ? keil : 'cmake-gcc'
    const buildDiagnostics = new BuildDiagnosticReader(backend)
    const configureDiagnostics = new BuildDiagnosticReader('cmake-gcc', 'configure')
    let diagnostics = buildDiagnostics
    let phase: 'configure' | 'build' = 'build'
    let configureStep: StepResult | undefined
    let configureExitCode: number | undefined
    let buildLogOpened = false
    let buildStartedAt = startedAt
    let nativeBaseline: ReturnType<typeof readNativeHex> | undefined
    let managedGap: string | undefined
    let phaseFailureCode: FailureCode | undefined
    let anyPrepared = false
    let uncertainPreparation = false
    const configureLog: EvidenceRef = {
      evidenceId: `ev-configure-log-${operationId}`, kind: 'log', source: 'cmake-configure',
      capturedAt: startedAt, locator: CMAKE_PHASE_LOGS.configure,
    }
    const appendOutput = (output: string): void => {
      if (output.length === 0) return
      archive.appendLog(output)
      this.store.appendLog(operationId, output)
      diagnostics.append(output)
      this.port.postMessage({ type: 'operation-log', operationId })
    }
    const verifyPhase = (stepId: string, argv: string[]): void => {
      if (!managed) return
      const live = this.store.resolveConfigSnapshot(record.projectId, snapshot.buildConfigId, snapshot.revision)
      if (live?.configDigest !== snapshot.configDigest || plan.resources.outputScope !== outputDirectory
        || plan.steps.find(step => step.stepId === stepId)?.inputDigest !== buildStepInputDigest({
          executable: snapshot.executable, cwd: snapshot.cwd, envWhitelist: snapshot.envWhitelist, resources: plan.resources,
        }, argv, snapshot.inputFiles)) {
        phaseFailureCode = 'project_config_error'
        throw new Error('approved build phase no longer matches the registered configuration')
      }
      try {
        verifyManagedBuildInputs(snapshot)
      } catch (error) {
        phaseFailureCode = 'project_config_error'
        throw error
      }
      const tool = this.verifyToolIdentity(snapshot)
      if (!tool.ok) {
        phaseFailureCode = tool.code
        throw new Error(tool.reason)
      }
    }
    const executePhase = async (stepId: string, argv: string[]): Promise<void> => {
      verifyPhase(stepId, argv)
      if (active.stopRequested || active.abandoned || this.closing) return
      prepared = await this.processFactory.prepare({
        projectId: record.projectId,
        sessionId: record.sessionId,
        requestId: record.requestId,
        buildConfigId: snapshot.buildConfigId,
        executable: snapshot.executable.path,
        args: [...argv],
        cwd: snapshot.cwd,
        env,
        restrictedToken: enforcement.token,
      }, (_stream, output) => { appendOutput(output) })
      anyPrepared = true
      active.prepared = prepared
      active.stage = 'adopting'
      const adoption = this.waitForAdoption(operationId)
      void adoption.catch(() => undefined)
      this.port.postMessage({ type: 'build-job-prepared', operationId, pid: prepared.pid, jobHandle: prepared.jobHandle })
      await adoption
      if (active.stopRequested || active.abandoned || this.closing) {
        await prepared.stop()
      } else {
        verifyPhase(stepId, argv)
        if (managed && stepId === 'b1') {
          try {
            nativeBaseline = readNativeHex(snapshot.projectRoot, outputDirectory)
          } catch {
            managedGap = 'managed-hex-baseline-unavailable'
          }
          buildStartedAt = this.now().toISOString()
        }
        active.stage = 'running'
        await prepared.resume()
        launched = true
      }
      const outcome = await prepared.wait()
      activeProcesses = outcome.activeProcesses
      exitCode = outcome.exitCode
      active.stage = 'finalizing'
      await active.stopPromise
    }
    try {
      archive.openLog()
      this.store.markAttemptStarted(operationId, runToken, startedAt)
      if (configureArgv !== undefined) {
        phase = 'configure'
        diagnostics = configureDiagnostics
        archive.openPhaseLog('configure')
        appendOutput('[CMake configure]\n')
        await executePhase('b0', configureArgv)
        configureExitCode = exitCode
        if (launched && exitCode === 0 && activeProcesses === 0) {
          configureStep = { stepId: 'b0', required: true, status: 'succeeded', evidenceRefs: [configureLog] }
          delete active.prepared
          delete active.stopPromise
          prepared?.close()
          prepared = undefined
          this.port.postMessage({ type: 'build-job-released', operationId, evidence: 'job-active-processes:0' })
          await yieldToPort()
          phase = 'build'
          diagnostics = buildDiagnostics
          launched = false
          exitCode = undefined
          if (!active.stopRequested && !active.abandoned && !this.closing) {
            if (this.authorizationProvider !== undefined) {
              const authorization = await this.authorizationProvider({ operationId, projectRoot: snapshot.projectRoot, sessionId: record.sessionId })
              if (!active.stopRequested && (authorization?.sessionId !== record.sessionId || authorization.sessionTier !== input.sessionTier)) {
                phaseFailureCode = 'permission_problem'
                throw new Error('session or permission changed before the build phase')
              }
            }
            if (!active.stopRequested && !active.abandoned && !this.closing) {
              active.stage = 'preparing'
              archive.openPhaseLog('build')
              buildLogOpened = true
              appendOutput('\n[CMake build]\n')
              await executePhase('b1', plan.argv)
            }
          }
        }
      } else {
        await executePhase('b1', plan.argv)
      }
    } catch (error) {
      preparationError = (error instanceof Error ? error.message : 'build execution failed').slice(0, 256)
      uncertainPreparation = error instanceof BuildPreparationUncertain
      if (prepared !== undefined) {
        try {
          await prepared.stop()
          const stopped = await prepared.wait()
          activeProcesses = stopped.activeProcesses
          exitCode = stopped.exitCode
        } catch {
          activeProcesses = undefined
        }
      } else if (!(error instanceof BuildPreparationUncertain)) {
        activeProcesses = 0
      }
    } finally {
      this.adoptionWaiters.get(operationId)?.reject(new Error('build ended before Job adoption'))
      this.adoptionWaiters.delete(operationId)
      if (active.stopTimer !== undefined) clearTimeout(active.stopTimer)
      prepared?.close()
      // 进程链已收敛才回收受限令牌与临时授权；停止超时未收敛时留给宿主停机。
      if (!active.abandoned) {
        try {
          enforcement.dispose()
        } catch {
          // 令牌与临时目录清理失败不影响已写入的结果。
        }
      }
    }
    if (active.abandoned) {
      // 停止超时已经定案为「结果未知」；这里不再写第二条结果。
      monitor.close()
      archive.closeLog()
      this.active.delete(operationId)
      return
    }

    const endedAt = this.now().toISOString()
    const uv4Gaps: string[] = []
    if (keil && launched && activeProcesses === 0) {
      try {
        const log = archive.readUv4Log()
        appendOutput(log.text)
        if (log.gap !== undefined) uv4Gaps.push(log.gap)
      } catch {
        uv4Gaps.push('keil-uv4-log-ingest-failed')
      }
      if (exitCode === undefined) uv4Gaps.push('keil-uv4-exit-code-missing')
    }
    // 复核期间监测保持活跃：依赖扫描与产物校验都必须在结束边界之前完成，
    // 否则无法证明复核窗口内没有输入变化。
    let coverage: DependencyCoverage
    if (keil || iar) {
      coverage = { files: 0, dependencies: 0, uncovered: [], gap: keil ? KEIL_EVIDENCE_GAP : IAR_EVIDENCE_GAP }
    } else {
      try {
        const dependencyFiles = outputDirectory === undefined
          ? collectDependencyFiles(archive.outputDir)
          : phase === 'build' && launched && activeProcesses === 0
            ? readManagedDepfiles(snapshot.projectRoot, outputDirectory)
            : []
        coverage = classifyDependencyCoverage(
          dependencyFiles,
          plan.inputSnapshot.roots,
          env['GCC_PATH'] ?? (managed ? undefined : snapshot.executable.path.replace(/[\\/][^\\/]+$/u, '')),
          outputDirectory ?? snapshot.cwd,
          outputDirectory,
        )
      } catch {
        coverage = { files: 0, dependencies: 0, uncovered: [], gap: 'managed-dependency-evidence-unavailable' }
      }
    }
    let artifacts: ReturnType<BuildArchive['collectHexArtifacts']> = []
    if (managed) {
      if (phase === 'build' && launched && exitCode === 0 && activeProcesses === 0 && !active.stopRequested
        && nativeBaseline !== undefined) {
        try {
          verifyManagedBuildInputs(snapshot)
          artifacts = archiveFreshHex(archive, outputDirectory, nativeBaseline, buildStartedAt)
        } catch {
          managedGap = 'managed-hex-verification-failed'
        }
      }
    } else if (!keil) {
      artifacts = archive.collectHexArtifacts()
    }
    const hex = artifacts[0]
    let hexValidation = {
      valid: false,
      records: 0,
      dataBytes: 0,
      errors: [keil ? 'native Keil HEX availability was not verified'
        : managed ? 'no uniquely attributable fresh HEX was found' : 'no hex artifact was produced'],
    }
    if (hex !== undefined) {
      try {
        hexValidation = validateIntelHex(readFileSync(resolve(archive.dir, hex.relativePath), 'utf8'))
      } catch {
        hexValidation = { valid: false, records: 0, dataBytes: 0, errors: ['hex artifact is unreadable'] }
      }
    }
    archive.closeLog()
    let seal: SealResult
    let endSnapshot: InputSnapshot | undefined
    try {
      seal = await monitor.seal(operationId)
      // 结束快照在封存之后取：封存屏障写在被排除的屏障目录里，不会改动被比较的
      // 根目录时间戳；这样从起始快照到封存完成之间的短暂文件也能被目录元数据发现。
      try {
        endSnapshot = takeInputSnapshot(plan.inputSnapshot.roots, this.now().toISOString(), {
          excludedPrefixes: [...archive.excludedPrefixes(), ...barrierDirs, ...managedExclusions(snapshot)],
        })
      } catch {
        endSnapshot = undefined
      }
    } catch (error) {
      seal = {
        sealedAt: this.now().toISOString(),
        complete: false,
        changed: false,
        changes: [],
        overflow: false,
        errors: [error instanceof Error ? error.message : 'input monitor seal failed'],
        barrierMs: [],
        unattributed: [],
        rootMetadataChanges: [],
      }
      endSnapshot = undefined
    } finally {
      monitor.close()
    }

    // 只有 Job 活跃进程归零才算收敛；非零与未知都必须保持「结果未知」。
    const convergenceUnknown = uncertainPreparation || (prepared !== undefined && activeProcesses !== 0)
    const rootChanged = this.rootIdentityChanged(rootIdentities, plan.inputSnapshot.roots)
    const rootEvidence = this.rootEvidenceIntact(seal, rootIdentities, inputSnapshot, endSnapshot)
    const monitorOk = seal.complete && !seal.changed && !seal.overflow && rootChanged === undefined && rootEvidence.ok
    const coverageOk = coverage.gap === null
    const artifactOk = hex !== undefined && hex.size > 0 && hexValidation.valid && hex.mtimeMs >= Date.parse(startedAt) - 2_000
    // 链接输入以实际链接命令为准：快照里“唯一的 .ld”可能并未参与链接。
    // 没有实际链接命令就没有链接输入证据，不能退回快照候选（静默构建会因此误报成功）。
    let buildLog = ''
    if (!keil && !iar) {
      try {
        const path = configureArgv === undefined ? archive.logPath : join(archive.dir, CMAKE_PHASE_LOGS.build)
        if (managed) verifyManagedPath(snapshot.projectRoot, path, 'file')
        buildLog = readFileSync(path, 'utf8')
      } catch {
        buildLog = ''
      }
    }
    const actualLinker = keil || iar ? undefined : findLinkerScriptInLog(buildLog, outputDirectory ?? snapshot.cwd)
    const linkerGaps = keil ? [KEIL_EVIDENCE_GAP] : iar ? [IAR_EVIDENCE_GAP] : actualLinker === undefined
      ? ['linker-command-missing', ...(linker === undefined ? ['linker-script-unresolved'] : [])]
      : scanLinkerIncludes(actualLinker, plan.inputSnapshot.roots, undefined, outputDirectory).gaps
    const snapshotGaps = [...inputSnapshot.gaps, ...linkerGaps]
    const evidenceGaps = [
      ...snapshotGaps,
      ...uv4Gaps,
      ...(managedGap === undefined ? [] : [managedGap]),
      ...(rootChanged === undefined ? [] : [`root-identity-changed:${rootChanged}`]),
      ...(rootEvidence.ok ? [] : rootEvidence.gaps),
    ]
    // `snapshotOk` 只描述起始快照本身；无路径事件的复核结论单独计入 evidenceGaps 与 monitorOk。
    const snapshotOk = snapshotGaps.length === 0 && !inputSnapshot.truncated
    const failed = exitCode !== undefined && (keil ? exitCode >= 2 : exitCode !== 0)
    const missingKeilExit = keil && launched && exitCode === undefined
    // 停止请求先到达且进程以非零码退出：按停止处理，不声称“构建失败”。
    const stoppedByUser = active.stopRequested && (managed || failed || !launched)

    let disposition: 'succeeded' | 'unverified' | 'failed' | 'partial_success' | 'stopped' | 'unknown'
    let failureCode: FailureCode | null = null
    if (convergenceUnknown || (managed && launched && exitCode === undefined && !stoppedByUser)) {
      disposition = 'unknown'
    } else if (!launched) {
      if (stoppedByUser) disposition = 'stopped'
      else {
        disposition = configureStep === undefined ? 'failed' : 'partial_success'
        failureCode = phaseFailureCode ?? launchFailureCode(preparationError)
      }
    } else if (stoppedByUser) {
      disposition = 'stopped'
    } else if (failed) {
      disposition = configureStep === undefined ? 'failed' : 'partial_success'
      failureCode = 'project_config_error'
    } else if (monitorOk && coverageOk && artifactOk && snapshotOk) {
      disposition = 'succeeded'
    } else {
      disposition = 'unverified'
      // G-18：输入/链接依赖/监测结束证据不完整统一用 artifact_missing，
      // 不把这些“证据不足”标成宿主内部错误。
      failureCode = 'artifact_missing'
    }

    const logEvidence: EvidenceRef = {
      evidenceId: `ev-log-${operationId}`,
      kind: 'log',
      source: keil ? 'uv4' : iar ? 'iar' : managed ? 'cmake-build' : 'make',
      capturedAt: endedAt,
      locator: buildLogOpened ? CMAKE_PHASE_LOGS.build : relative(archive.dir, archive.logPath).replace(/\\/gu, '/'),
    }
    const configureSummary = configureArgv === undefined ? undefined : configureDiagnostics.finish()
    const buildSummary = phase === 'build' ? buildDiagnostics.finish() : undefined
    const diagnosticSummary = phase === 'configure' ? configureSummary
      : buildSummary?.first?.severity === 'error' ? buildSummary : buildSummary ?? configureSummary
    const diagnosticFacts = diagnosticSummary === undefined ? {} : {
      diagnostics: { ...diagnosticSummary, logEvidenceId: diagnosticSummary.phase === 'configure' ? configureLog.evidenceId : logEvidence.evidenceId },
    }
    const inputEvidence: EvidenceRef = {
      evidenceId: `ev-inputs-${operationId}`,
      kind: 'other',
      source: 'inputs.json',
      capturedAt: endedAt,
      locator: 'inputs.json',
    }
    const monitorEvidence: EvidenceRef = {
      evidenceId: `ev-monitor-${operationId}`,
      kind: 'report',
      source: 'input-monitor',
      capturedAt: seal.sealedAt,
      locator: `changes=${seal.changes.length};barriers=${seal.barrierMs.map(value => Number.isFinite(value) ? value : 'timeout').join(',')}`,
    }
    evidence.push(logEvidence, inputEvidence, monitorEvidence)
    if (configureArgv !== undefined) evidence.push(configureLog)

    const artifactRefs: ArtifactRef[] = artifacts.map(artifact => ({
      artifactId: artifact.artifactId,
      role: 'hex',
      sha256: artifact.sha256,
      size: artifact.size,
    }))
    const executionState = launched || anyPrepared || (managed && stoppedByUser) ? 'started' as const : 'not_started' as const
    const termination = disposition === 'stopped' ? 'stopped' as const : 'completed' as const
    const managedPhaseStatus: StepResult['status'] = disposition === 'unknown' ? 'unknown' : disposition === 'stopped'
      ? !launched && prepared === undefined && phase === 'build' ? 'not_started' : 'stopped'
      : disposition === 'failed' || disposition === 'partial_success' ? 'failed' : 'succeeded'
    const managedPhaseFailure = managedPhaseStatus === 'failed' && failureCode !== null ? { failureCode } : {}
    const steps: StepResult[] = managed ? [
      ...(configureArgv === undefined ? [] : [configureStep ?? {
        stepId: 'b0', required: true, status: managedPhaseStatus, ...managedPhaseFailure, evidenceRefs: [configureLog],
      }]),
      phase === 'configure'
        ? { stepId: 'b1', required: true, status: 'not_started', evidenceRefs: [] }
        : { stepId: 'b1', required: true, status: managedPhaseStatus, ...managedPhaseFailure, evidenceRefs: [logEvidence] },
      {
        stepId: 'b2', required: true,
        status: disposition === 'succeeded' || disposition === 'unverified' ? 'succeeded' : 'not_started',
        evidenceRefs: [monitorEvidence],
      },
    ] : [
      {
        stepId: 'b1',
        required: true,
        status: disposition === 'unknown' || missingKeilExit ? 'unknown'
          : disposition === 'stopped' ? 'stopped'
            : disposition === 'succeeded' || disposition === 'unverified' ? 'succeeded' : 'failed',
        ...(disposition === 'failed' && failureCode !== null ? { failureCode } : {}),
        evidenceRefs: [logEvidence],
      },
      {
        stepId: 'b2',
        required: true,
        status: disposition === 'unknown' ? 'unknown' : launched ? 'succeeded' : 'not_started',
        ...(disposition === 'unverified' && failureCode !== null ? { failureCode } : {}),
        evidenceRefs: [
          ...(hex === undefined ? [] : [{
            evidenceId: `ev-hex-${operationId}`,
            kind: 'artifact' as const,
            source: 'hex',
            capturedAt: endedAt,
            locator: hex.relativePath,
          }]),
          monitorEvidence,
        ],
      },
    ]
    const phaseFacts = managed ? {
      phase,
      steps,
      ...(configureArgv === undefined ? {} : { configureExitCode }),
    } : {}

    if (disposition !== 'unknown') {
      let archiveVerified = false
      let writeError: string | undefined
      try {
        archive.writeJson('inputs', {
          takenAt: inputSnapshot.takenAt,
          digest: inputSnapshot.digest,
          fileCount: inputSnapshot.files.length,
          gaps: inputSnapshot.gaps,
          truncated: inputSnapshot.truncated,
          linker: linker ?? null,
          roots: plan.inputSnapshot.roots,
        })
      } catch (error) {
        writeError = error instanceof Error ? error.message : 'cannot write inputs.json'
      }
      let result: OperationResult | undefined
      try {
        result = assembleBuildResult({
          operationId,
          disposition,
          termination,
          executionState,
          targetEffect: 'not_applicable',
          planSteps: plan.steps,
          steps,
          artifacts: disposition === 'succeeded' ? artifactRefs : [],
          evidenceRefs: evidence,
          releaseRef: null,
          failureCode: disposition === 'succeeded' || disposition === 'stopped' ? null : failureCode,
          finalizedAt: endedAt,
          ...(executionState === 'started' ? { startedAt, executionEndedAt: endedAt } : {}),
          ...(executionState === 'started' && exitCode !== undefined ? { processExit: { exitCode } } : {}),
          ...(termination === 'stopped' ? {
            stop: {
              requestedAt: this.store.getOperation(operationId).operation.stop?.requestedAt ?? startedAt,
              deadlineAt: this.store.getOperation(operationId).operation.stop?.deadlineAt ?? endedAt,
              evidenceRefs: [logEvidence],
            },
          } : {}),
        })
      } catch (error) {
        writeError = error instanceof Error ? error.message : 'cannot assemble the operation result'
      }
      if (writeError === undefined && result !== undefined) {
        try {
          archive.writeJson('result', {
            operationId,
            resultId: result.resultId,
            outcome: result.outcome,
            ...(result.processExit === undefined ? {} : { processExit: result.processExit }),
            artifacts: (managed && disposition !== 'succeeded' ? [] : artifacts).map(artifact => ({
              artifactId: artifact.artifactId,
              relativePath: artifact.relativePath,
              sha256: artifact.sha256,
              size: artifact.size,
            })),
            inputsDigest: inputSnapshot.digest,
            monitor: seal,
            coverage,
            evidenceGaps,
            snapshotOk,
            ...diagnosticFacts,
            ...phaseFacts,
          })
          archiveVerified = archive.verify(undefined).ok
        } catch (error) {
          writeError = error instanceof Error ? error.message : 'cannot write result.json'
        }
      }
      if (writeError === undefined && result !== undefined && !archiveVerified) {
        writeError = 'archive verification failed'
      }
      if (writeError !== undefined) {
        // UV4 的已知失败无需产物归档佐证。其他归档失败按「产物未确认」处理。
        this.port.postMessage({ type: 'build-archive-error', operationId, error: writeError.slice(0, 256) })
        const fallback = (keil || managed) && (disposition === 'failed' || disposition === 'partial_success' || disposition === 'stopped')
          && result !== undefined ? result : assembleBuildResult({
          operationId,
          disposition: 'unverified',
          termination,
          executionState,
          targetEffect: 'not_applicable',
          planSteps: plan.steps,
          steps: managed ? steps : [
            { stepId: 'b1', required: true, status: missingKeilExit ? 'unknown' : launched ? 'succeeded' : 'not_started', evidenceRefs: [logEvidence] },
            { stepId: 'b2', required: true, status: launched ? 'succeeded' : 'not_started', failureCode: 'internal', evidenceRefs: [monitorEvidence] },
          ],
          artifacts: [],
          evidenceRefs: evidence,
          releaseRef: null,
          failureCode: 'internal',
          finalizedAt: endedAt,
          ...(executionState === 'started' ? { startedAt, executionEndedAt: endedAt } : {}),
          ...(executionState === 'started' && exitCode !== undefined ? { processExit: { exitCode } } : {}),
        })
        this.settle(operationId, archive, fallback, {
          startedAt, endedAt, archiveVerified: false, exitCode, activeProcesses, launched,
          preparationError, seal, coverage, hex: hex?.relativePath ?? null, hexValidation, evidenceGaps, snapshotOk, enforcement: enforcementFacts,
          linkerInput: actualLinker ?? null, linkerDiscovered: linker?.script ?? null,
          ...diagnosticFacts,
          ...phaseFacts,
        })
        this.active.delete(operationId)
        return
      }
      if (result === undefined) {
        disposition = 'unknown'
      } else {
        this.settle(operationId, archive, result, {
          startedAt, endedAt, archiveVerified, exitCode, activeProcesses, launched,
          preparationError, seal, coverage, hex: hex?.relativePath ?? null, hexValidation, evidenceGaps, snapshotOk, enforcement: enforcementFacts,
          linkerInput: actualLinker ?? null, linkerDiscovered: linker?.script ?? null,
          ...diagnosticFacts,
          ...phaseFacts,
        })
        this.active.delete(operationId)
        return
      }
    }

    // 结果对象无法形成或进程链未收敛：记「结果未知」，保留占用待核对。
    try {
      this.store.settleUnknown(operationId, {
        reason: convergenceUnknown ? 'execution did not converge' : 'result could not be established',
        now: endedAt,
        startedAt,
        facts: { ...diagnosticFacts, ...phaseFacts, exitCode, activeProcesses, launched, preparationError, seal, coverage, hexValidation, evidenceGaps, snapshotOk, enforcement: enforcementFacts, linkerInput: actualLinker ?? null, linkerDiscovered: linker?.script ?? null },
        archiveDir: archive.dir,
      })
      // 进程链已归零才交还主进程的 Job 句柄；未收敛时保留，供停止与核对使用。
      if (activeProcesses === 0) {
        this.port.postMessage({ type: 'build-job-released', operationId, evidence: 'job-active-processes:0' })
      }
      this.port.postMessage({ type: 'build-finished', operationId, lifecycle: 'result_unknown' })
    } catch (error) {
      this.port.postMessage({ type: 'build-settle-error', operationId, error: error instanceof Error ? error.message.slice(0, 256) : 'settle failed' })
    }
    this.active.delete(operationId)
    if (!this.closing) void this.pump(record.projectId)
  }

  private settle(operationId: string, archive: BuildArchive, result: OperationResult, facts: Record<string, unknown>): void {
    const occupancy = this.store.getOperation(operationId).occupancy
    const withRelease: OperationResult = {
      ...result,
      releaseRef: occupancy === undefined ? null : { occupancyId: occupancy.occupancyId, revision: occupancy.revision },
    }
    try {
      this.store.settleOperation({
        operationId,
        lifecycle: lifecycleFor(withRelease.outcome, withRelease.termination),
        result: withRelease,
        release: 'release',
        evidence: 'job-active-processes:0',
        attempt: {
          ...(typeof facts['startedAt'] === 'string' ? { startedAt: facts['startedAt'] } : {}),
          ...(typeof facts['endedAt'] === 'string' ? { endedAt: facts['endedAt'] } : {}),
          facts,
          archiveDir: archive.dir,
        },
      })
      this.port.postMessage({ type: 'build-job-released', operationId, evidence: 'job-active-processes:0' })
      this.port.postMessage({ type: 'build-finished', operationId, lifecycle: lifecycleFor(withRelease.outcome, withRelease.termination), outcome: withRelease.outcome })
    } catch (error) {
      this.port.postMessage({ type: 'build-settle-error', operationId, error: error instanceof Error ? error.message.slice(0, 256) : 'settle failed' })
    }
  }

  // ---- 停止与释放 --------------------------------------------------------

  stop(operationId: string): { stopping: boolean; lifecycle: OperationLifecycle } {
    const record = this.store.getOperation(operationId).operation
    if (record.lifecycle === 'waiting' || record.lifecycle === 'awaiting_confirmation') {
      const now = this.now().toISOString()
      const result = assembleBuildResult({
        operationId,
        disposition: 'not_evaluated',
        termination: 'cancelled',
        executionState: 'not_started',
        targetEffect: 'unchanged',
        steps: [],
        finalizedAt: now,
        releaseRef: null,
        failureCode: null,
      })
      const updated = this.store.cancelOperation(operationId, result, now, 'cancelled_before_dispatch')
      // 取消后不能再留下待确认计划或待确认阶段建立的 ACL 令牌/临时目录。
      this.store.clearPendingDispatch(operationId)
      this.disposePendingEnforcement(operationId)
      void this.pump(record.projectId)
      return { stopping: false, lifecycle: updated.lifecycle }
    }
    if (record.lifecycle === 'stopping') return { stopping: true, lifecycle: 'stopping' }
    if (record.lifecycle !== 'running') throw new StoreError('INVALID_STATE', `operation cannot be stopped from ${record.lifecycle}`)
    const nowMs = this.now().getTime()
    const stop = {
      requestedAt: new Date(nowMs).toISOString(),
      deadlineAt: new Date(nowMs + this.stopDeadlineMs).toISOString(),
      evidenceRefs: [],
    }
    const updated = this.store.requestStop(operationId, stop, new Date(nowMs).toISOString())
    const active = this.active.get(operationId)
    if (active !== undefined) {
      active.stopRequested = true
      if (active.prepared !== undefined && active.stopPromise === undefined) {
        const prepared = active.prepared
        active.stopPromise = Promise.resolve().then(() => prepared.stop())
        void active.stopPromise.catch(() => undefined)
      }
      if (active.stopTimer === undefined) {
        active.stopTimer = setTimeout(() => this.expireStop(operationId), this.stopDeadlineMs)
        active.stopTimer.unref?.()
      }
    }
    return { stopping: true, lifecycle: updated.lifecycle }
  }

  /** 停止超时：立即转「结果未知」并保留占用，不等宿主重启。 */
  private expireStop(operationId: string): void {
    const active = this.active.get(operationId)
    if (active === undefined || active.abandoned) return
    active.abandoned = true
    try {
      this.store.settleUnknown(operationId, {
        reason: 'stop was not confirmed before the deadline',
        now: this.now().toISOString(),
        projectionReason: 'stop_unconfirmed',
      })
      this.port.postMessage({ type: 'build-finished', operationId, lifecycle: 'result_unknown' })
    } catch (error) {
      this.port.postMessage({ type: 'build-settle-error', operationId, error: error instanceof Error ? error.message.slice(0, 256) : 'settle failed' })
    }
  }

  confirmRelease(operationId: string, evidence: string, decidedBy: { kind: 'user' | 'operator'; id: string }): { released: true; evidence: string; lifecycle: OperationLifecycle } {
    const now = this.now().toISOString()
    this.store.recordRecoveryVerification({ operationId, evidence, decidedBy, now })
    const record = this.store.getOperation(operationId).operation
    void this.pump(record.projectId)
    return { released: true, evidence, lifecycle: record.lifecycle }
  }

  acceptJob(operationId: string): boolean {
    const waiter = this.adoptionWaiters.get(operationId)
    if (waiter === undefined) return false
    this.adoptionWaiters.delete(operationId)
    waiter.resolve()
    return true
  }

  async shutdown(): Promise<void> {
    this.closing = true
    for (const operationId of this.active.keys()) {
      try {
        this.stop(operationId)
      } catch {
        // 已经结束的操作不需要停止。
      }
    }
    // 停止超时的执行链已经定案为「结果未知」，不再等它收敛。
    const pending = [...this.runs.entries()]
      .filter(([operationId]) => this.active.get(operationId)?.abandoned !== true)
      .map(([, run]) => run)
    // 收尾不能无限等：停止 deadline 之后仍未收敛的执行链已经转「结果未知」。
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<void>(resolve => {
      timer = setTimeout(resolve, this.stopDeadlineMs + 1_000)
      timer.unref?.()
    })
    try {
      await Promise.race([Promise.all(pending), deadline])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  // ---- 内部 --------------------------------------------------------------

  private readEnvValues(value: unknown): Record<string, string> {
    if (value === undefined) return {}
    if (!isRecord(value)) throw new Error('invalid envValues')
    const values: Record<string, string> = {}
    for (const [name, entry] of Object.entries(value)) {
      if (typeof entry !== 'string' || entry.length > 4096 || entry.includes('\0')) throw new Error(`invalid env value for ${name}`)
      values[name] = entry
    }
    return values
  }

  private envKey(snapshot: BuildConfigSnapshot): string {
    return `${snapshot.projectId}\u0000${snapshot.buildConfigId}\u0000${snapshot.revision}`
  }

  private envFor(snapshot: BuildConfigSnapshot, outputDir: string, tempDir: string): Record<string, string> {
    const stored = this.envValues.get(this.envKey(snapshot)) ?? {}
    const env: Record<string, string> = {}
    for (const entry of snapshot.envWhitelist) {
      const value = stored[entry.name]
      if (value !== undefined) env[entry.name] = value
    }
    // GCC 由宿主指定输出目录，Keil 使用项目内的原生输出设置。
    if (snapshot.toolchain === 'gcc') env['BUILD_DIR'] = outputDir
    if (snapshot.toolchain === 'iar-ewarm') {
      // IAR's license manager resolves the selected license path through the Windows system drive.
      const systemDrive = process.env['SystemDrive']
      if (systemDrive !== undefined && /^[A-Za-z]:$/u.test(systemDrive)) env['SystemDrive'] = systemDrive
    }
    // 受限令牌只获准写工程目录和沙箱临时目录；TEMP/TMP 必须指向后者。
    env['TEMP'] = tempDir
    env['TMP'] = tempDir
    return env
  }

  /** 权限档由 Main 在提交时给出；未知值按最严档处理，避免默认放行。 */
  private sessionTier(record: OperationRecord): SessionTier {
    const tier = record.sessionTier
    return tier === 'workspace_write' || tier === 'danger_full_access' || tier === 'read_only' ? tier : 'read_only'
  }

  private verifyToolIdentity(snapshot: BuildConfigSnapshot): { ok: true } | { ok: false; code: FailureCode; reason: string } {
    const path = snapshot.executable.path
    if (!existsSync(path)) return { ok: false, code: 'environment_missing', reason: `build tool is missing: ${path}` }
    try {
      const identity = this.readToolIdentity(path)
      if (snapshot.outputDirectory !== undefined && (!lstatSync(path).isFile() || realpathSync.native(path) !== path)) {
        return { ok: false, code: 'environment_changed', reason: 'build executable is no longer at its canonical location' }
      }
      if (identity.size !== snapshot.executable.size || identity.sha256 !== snapshot.executable.sha256) {
        return { ok: false, code: 'environment_changed', reason: 'build tool identity no longer matches the registered binding' }
      }
    } catch {
      return { ok: false, code: 'environment_missing', reason: 'build tool identity cannot be read' }
    }
    return { ok: true }
  }

  /**
   * 根身份必须与 arm 时一致：目录联接被换目标不会产生文件内容变化，但会让
   * 输入来自另一棵树。这里无条件复核，不依赖无路径事件是否到达。
   */
  private rootIdentityChanged(rootIdentities: ReadonlyMap<string, string>, roots: readonly string[]): string | undefined {
    for (const root of roots) {
      const expected = rootIdentities.get(root)
      if (expected === undefined) return root
      try {
        if (realpathSync.native(root) !== expected) return root
      } catch {
        return root
      }
    }
    return undefined
  }

  /**
   * 无路径事件只能指向被监测根自身的元数据变化。要放行必须同时满足：
   * 1) 受影响根的真实路径与 arm 时一致；
   * 2) 结束快照与起始快照的内容摘要一致；
   * 3) 每个文件的写入/元数据时间戳与起始快照一致；
   * 4) 每个目录的时间戳与起始快照一致——在目录里创建再删除临时文件不会改变
   *    摘要或现存文件的时间戳，但会改变目录 mtime/ctime。
   *
   * 第 3、4 条不能省：内容摘要只能证明“现在一样”，证明不了“中间没被改过”。
   * 结束快照在写屏障之前取，避免把监测自己的屏障写入算成输入变化。
   */
  private rootEvidenceIntact(
    seal: SealResult,
    rootIdentities: ReadonlyMap<string, string>,
    startSnapshot: InputSnapshot,
    endSnapshot: InputSnapshot | undefined,
  ): { ok: true } | { ok: false; gaps: string[] } {
    if (seal.rootMetadataChanges.length === 0) return { ok: true }
    for (const root of new Set(seal.rootMetadataChanges.map(change => change.root))) {
      const expected = rootIdentities.get(root)
      if (expected === undefined) return { ok: false, gaps: ['unattributed-event:root-identity-unknown'] }
      try {
        if (realpathSync.native(root) !== expected) return { ok: false, gaps: ['unattributed-event:root-identity-changed'] }
      } catch {
        return { ok: false, gaps: ['unattributed-event:root-identity-unreadable'] }
      }
    }
    if (endSnapshot === undefined) return { ok: false, gaps: ['unattributed-event:end-snapshot-unavailable'] }
    if (endSnapshot.truncated || endSnapshot.gaps.length > 0) {
      return { ok: false, gaps: endSnapshot.gaps.map(gap => `unattributed-event:${gap}`) }
    }
    if (endSnapshot.digest !== startSnapshot.digest) return { ok: false, gaps: ['unattributed-event:content-changed'] }
    const diff = diffInputSnapshots(startSnapshot, endSnapshot)
    const touchedFiles = [...diff.added, ...diff.removed, ...diff.contentChanged, ...diff.restored]
    const touched = [
      ...touchedFiles.map(path => `unattributed-event:input-restored:${path}`),
      ...diff.directoriesChanged.map(path => `unattributed-event:directory-changed:${path}`),
    ]
    if (touched.length === 0) return { ok: true }
    return { ok: false, gaps: touched.slice(0, 5) }
  }

  private disposePendingEnforcement(operationId: string): void {    const enforcement = this.pendingEnforcements.get(operationId)
    if (enforcement === undefined) return
    this.pendingEnforcements.delete(operationId)
    try {
      enforcement.dispose()
    } catch {
      // 清理失败不改变已经落定的记录。
    }
  }

  /** 确认时接管待确认阶段创建的写入限制；调用方负责最终处置。 */
  private takePendingEnforcement(operationId: string): BuildEnforcement | undefined {
    const enforcement = this.pendingEnforcements.get(operationId)
    if (enforcement === undefined) return undefined
    this.pendingEnforcements.delete(operationId)
    return enforcement
  }

  private ensurePendingEnforcement(record: OperationRecord, snapshot: BuildConfigSnapshot): BuildEnforcement | undefined {
    const existing = this.pendingEnforcements.get(record.operationId)
    if (existing !== undefined) return existing
    try {
      const enforcement = this.enforcementFactory(snapshot.projectRoot)
      this.pendingEnforcements.set(record.operationId, enforcement)
      return enforcement
    } catch {
      return undefined
    }
  }

  private discardArchive(archive: BuildArchive): void {
    try {
      archive.closeLog()
      rmSync(archive.dir, { recursive: true, force: true })
    } catch {
      // 预留目录清理失败不影响阻塞记录。
    }
  }

  private waitForAdoption(operationId: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.adoptionWaiters.delete(operationId)
        reject(new Error('main process did not adopt build Job before timeout'))
      }, 10_000)
      timer.unref?.()
      this.adoptionWaiters.set(operationId, {
        resolve: () => { clearTimeout(timer); resolve() },
        reject: error => { clearTimeout(timer); reject(error) },
      })
    })
  }
}
