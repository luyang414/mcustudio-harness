/**
 * Host 知识模块：把任务 1 的本机查询协议和任务 2 的受管资产接到 Coding 主会话。
 *
 * 模型只调用一个只读工具 `mcu_knowledge`，只传 `mcu-kb-local-query/0.1` 的
 * `RequestArguments`。Host 负责：会话/工程/修订/目标绑定，`KnowledgeRelease` 解析，
 * 资产三元组解析，协议号与 `request_id`，宿主信封，stdout 回执校验，错误映射，
 * 发布前复核与持久历史。
 *
 * 故障只影响当次知识调用：入口/Python/资产/执行器不可用时返回知识错误，
 * 普通 Coding 工具与会话不受影响。
 */
import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import {
  KnowledgeAssetStore,
  contentDigest,
  type AssetRef,
  type RemoveAssetOptions,
  type RemoveReport,
} from '@agent-desktop/knowledge-assets'
import type { ToolDefinition } from '@agent-desktop/runtime-pi'
import { resolveCatalogAssets, resolveManagedAssets, type ResolvedHostAssets } from './assets.js'
import {
  baseSnapshotOfInput,
  matchCatalogEntries,
  parseProtocolRelease,
  readCatalog,
  readProjectBinding,
  writeProjectBinding,
  type BaseSnapshotInput,
  type CatalogEntry,
  type EvidenceCatalogEntry,
  type ManagedAssets,
  type ProjectKnowledgeBinding,
  type ProtocolRelease,
} from './binding.js'
import { KnowledgeContexts, type KnowledgeContext } from './contexts.js'
import { runLocalQuery, type ExecutorRequest, type ExecutorResult } from './executor.js'
import {
  appendRecord,
  missingAssets,
  readRecords,
  readWorkspaceReferences,
  type KnowledgeHistoryRecord,
  type ReplayResult,
} from './history.js'
import {
  adapterErrorCode,
  DEFAULT_PAGE_LIMIT,
  KNOWLEDGE_TOOL_PARAMETERS,
  LOCAL_QUERY_CONTRACT,
  KnowledgeError,
  parseRequestArguments,
  verifyAdapterReceipt,
  type AdapterReceipt,
  type KnowledgeOperation,
  type KnowledgeProfile,
  type QueryTarget,
  type QueryTargetInput,
  type RequestArguments,
} from './protocol.js'
import type { KnowledgeDistribution, KnowledgeSettings } from './settings.js'

/** 工程知识绑定的写入入口所需事实；调用方已完成用户确认。 */
export interface BindProjectInput {
  readonly release: ProtocolRelease
  readonly assets: ManagedAssets
  readonly target: QueryTarget
  readonly base: BaseSnapshotInput
  readonly defaults?: ProjectKnowledgeBinding['defaults']
  readonly evidenceCatalog?: readonly EvidenceCatalogEntry[]
}

export interface KnowledgeRuntimeDeps {
  /** 资产 store 注入点（测试可复用同一实例）；默认按 `settings.assetsRoot` 打开。 */
  readonly store?: () => KnowledgeAssetStore
  readonly executor?: (request: ExecutorRequest) => Promise<ExecutorResult>
  /** 执行器返回、发布之前的确定性注入点；用于验证“返回后、发布前取消”。 */
  readonly afterExecutor?: (info: {
    readonly operation: KnowledgeOperation
    readonly requestId: string
    readonly aborted: () => boolean
  }) => Promise<void> | void
  readonly now?: () => number
}

export interface KnowledgeRuntimeOptions extends KnowledgeRuntimeDeps {
  readonly workspaceRoot: string
  readonly workspaceId: string
  readonly settings: KnowledgeSettings
  readonly sessionId: () => string
  readonly turnId: () => string | undefined
  /** 记录已发布/被抑制的调用（例如追加 Pi 会话元数据）；异常不影响调用结果。 */
  readonly onRecord?: (record: KnowledgeHistoryRecord) => void
}

const TOOL_NAME = 'mcu_knowledge'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function directoryExists(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** 证据引用列表（`data.evidence_refs`）→ 已发集合。 */
function evidenceRefsOf(receipt: AdapterReceipt): { kind: string; ref: string }[] {
  const refs = receipt.data?.['evidence_refs']
  if (!Array.isArray(refs)) return []
  return refs.flatMap((row) => {
    if (!isRecord(row) || typeof row['kind'] !== 'string' || typeof row['ref'] !== 'string') return []
    return [{ kind: row['kind'], ref: row['ref'] }]
  })
}

function cursorOf(receipt: AdapterReceipt): string | undefined {
  const value = receipt.data?.['next_cursor']
  return typeof value === 'string' ? value : undefined
}

function executionProfileOf(receipt: AdapterReceipt): Record<string, unknown> | null {
  const profile = receipt.data?.['execution_profile']
  return isRecord(profile) ? profile : null
}

/** Older records predate `host.proposal_snapshot_id`; the receipt still carries it. */
function proposalSnapshotOf(receipt: AdapterReceipt | null): string | undefined {
  const snapshot = receipt?.data?.['snapshot_ref']
  return isRecord(snapshot) && typeof snapshot['id'] === 'string' ? snapshot['id'] : undefined
}

/**
 * 把随包分发指纹追加到执行档案（任务 4）。
 *
 * 固定入口的执行档案覆盖执行器版本/构建指纹、实现注册表、解释器版本和它自己算出的
 * 运行环境指纹；受管运行时发行物与固定依赖的锁定只在应用资源清单里，因此由 Host
 * 追加 `distribution`。历史重放比对完整档案，运行时或依赖换版会得到
 * `execution_profile_unavailable`。没有清单（源码树开发）时保持原档案不动。
 */
export function anchoredExecutionProfile(
  profile: Record<string, unknown> | null,
  distribution: KnowledgeDistribution | undefined,
): Record<string, unknown> | null {
  if (profile === null || distribution === undefined) return profile
  return { ...profile, distribution }
}

export class KnowledgeRuntime {
  private readonly contexts: KnowledgeContexts
  private readonly options: KnowledgeRuntimeOptions

  /** 绑定与历史必须在工作区外的宿主目录；缺失时不退回工作区。 */
  private hostRoot(): string {
    const value = this.options.settings.hostRoot
    if (value === undefined) {
      throw new KnowledgeError('knowledge_unavailable', this.options.settings.hostRootProblem ?? 'knowledge host directory is unavailable')
    }
    return value
  }

  private assetsRoot(): string {
    const value = this.options.settings.assetsRoot
    if (value === undefined) {
      throw new KnowledgeError('knowledge_unavailable', this.options.settings.assetsRootProblem ?? 'knowledge asset root is unavailable')
    }
    return value
  }

  /** 执行档案：入口回执 + 随包分发指纹（有清单时）。 */
  private profileOf(receipt: AdapterReceipt): Record<string, unknown> | null {
    return anchoredExecutionProfile(executionProfileOf(receipt), this.options.settings.distribution)
  }

  /** 配置了随包清单但清单不可用时失败关闭：不能静默丢掉运行时/依赖锁定。 */
  private requireDistribution(): void {
    const problem = this.options.settings.distributionProblem
    if (problem !== undefined) throw new KnowledgeError('knowledge_unavailable', problem)
  }

  constructor(options: KnowledgeRuntimeOptions) {
    this.options = options
    this.contexts = new KnowledgeContexts(options.now ?? (() => Date.now()))
  }

  /** 三层 Skill 根：目录存在才追加，缺目录时只有工具。 */
  get skillPaths(): readonly string[] {
    const root = this.options.settings.skillsRoot
    return root !== undefined && directoryExists(root) ? [root] : []
  }

  /** 工程内容最近一次绑定的修订（诊断/测试用）。 */
  projectBinding(): ReturnType<typeof readProjectBinding> | undefined {
    const hostRoot = this.options.settings.hostRoot
    return hostRoot === undefined ? undefined : readProjectBinding(hostRoot, this.options.workspaceId)
  }

  /** 用户确认导入后绑定工程固定版本；任何实质变化都会使旧句柄失效。 */
  bindProject(input: BindProjectInput): ProjectKnowledgeBinding {
    const binding = writeProjectBinding(this.hostRoot(), this.options.workspaceId, {
      release: input.release,
      assets: input.assets,
      target: input.target,
      base: input.base,
      ...(input.defaults === undefined ? {} : { defaults: input.defaults }),
      ...(input.evidenceCatalog === undefined ? {} : { evidence_catalog: input.evidenceCatalog }),
      ...(this.options.now === undefined ? {} : { now: this.options.now }),
    })
    this.contexts.invalidateAll(`project binding moved to revision ${binding.revision}`)
    return binding
  }

  /**
   * 卸载一个受管版本。卸载保护不能只靠调用方传引用：工程绑定、当前工作区历史
   * 和目录登记都是宿主侧的持久事实，必须在这里统一收集，再交给 store 判断。
   */
  removeAsset(ref: AssetRef, options: RemoveAssetOptions = {}): RemoveReport {
    const references = [...this.persistentReferences(), ...(options.references ?? [])]
    return this.store().removeAsset(ref, { ...options, references })
  }

  /** 工程、历史与目录登记中仍在引用的固定三元组（去重）。 */
  private persistentReferences(): AssetRef[] {
    const found = new Map<string, AssetRef>()
    const add = (ref: AssetRef | null | undefined): void => {
      if (ref === null || ref === undefined) return
      const key = `${ref.id}\u0000${ref.version}\u0000${ref.content_fingerprint}`
      if (!found.has(key)) found.set(key, ref)
    }
    const binding = this.projectBinding()
    if (binding?.status === 'bound') {
      add(binding.binding.assets.hardware)
      add(binding.binding.assets.ruleset)
      add(binding.binding.assets.sdk_binding)
    }
    const settings = this.options.settings
    if (settings.hostRoot !== undefined) {
      for (const ref of readWorkspaceReferences(settings.hostRoot, this.options.workspaceId)) add(ref)
    }
    const catalog = readCatalog(settings.catalogFile)
    if (catalog.status === 'ok') {
      for (const entry of catalog.entries) {
        add(entry.release.package)
        add(entry.release.ruleset_ref)
        add(entry.release.sdk_binding_ref)
      }
    }
    return [...found.values()]
  }

  /** 工程切换/会话关闭时让本实例的句柄失效。 */
  invalidateSession(sessionId: string, reason: string): number {
    return this.contexts.invalidateSession(sessionId, reason)
  }

  invalidateAll(reason: string): void {
    this.contexts.invalidateAll(reason)
  }

  /** 持久历史：原回执、发起会话与执行档案。 */
  history(sessionId: string): readonly KnowledgeHistoryRecord[] {
    const hostRoot = this.options.settings.hostRoot
    return hostRoot === undefined ? [] : readRecords(hostRoot, this.options.workspaceId, sessionId)
  }

  /** 只读工具定义；`execute` 中的异常按知识错误文本交给模型。 */
  tool(): ToolDefinition {
    return {
      name: TOOL_NAME,
      label: 'MCU Knowledge',
      description: '只读查询本地 MCU 知识包：context 建立绑定，facts 取事实投影，assess 提交配置判定，evidence 回查已返回的证据引用。只传协议领域参数，路径与资产由宿主决定。',
      parameters: KNOWLEDGE_TOOL_PARAMETERS as never,
      execute: async (_toolCallId: string, params: unknown, signal?: AbortSignal) => {
        try {
          const receipt = await this.invoke(params, signal)
          return {
            content: [{ type: 'text' as const, text: JSON.stringify(receipt) }],
            details: { request_id: receipt.request_id, operation: receipt.operation, receipt },
          }
        } catch (error) {
          const failure = error instanceof KnowledgeError ? error : new KnowledgeError('query_failed', error instanceof Error ? error.message : String(error))
          throw new Error(failure.toolMessage)
        }
      },
    }
  }

  /**
   * 一次知识调用：校验参数 → 解析上下文与资产 → 封装宿主信封 → 启动真实子进程
   * → 核对回执 → 发布前复核 → 记录历史并返回回执。
   */
  async invoke(raw: unknown, signal?: AbortSignal): Promise<AdapterReceipt> {
    const settings = this.options.settings
    if (settings.entryProblem !== undefined || settings.entry === undefined) {
      throw new KnowledgeError('knowledge_unavailable', settings.entryProblem ?? 'knowledge entry is not configured')
    }
    // 绑定与历史必须有工作区外的宿主目录；缺失时明确失败，不写进工作区。
    this.hostRoot()
    const args = parseRequestArguments(raw)
    const sessionId = this.options.sessionId()
    const turnId = this.options.turnId() ?? null
    if (args.operation === 'context') {
      const context = await this.bindContext(args, sessionId)
      const receipt = await this.dispatch(context, args, signal, { sessionId, turnId })
      return receipt
    }
    const context = this.contexts.get(sessionId, args.context_ref as string)
    return await this.dispatch(context, args, signal, { sessionId, turnId }, context)
  }

  // ------------------------------------------------------------------ 绑定 ---

  private store(): KnowledgeAssetStore {
    const injected = this.options.store
    if (injected !== undefined) return injected()
    try {
      return KnowledgeAssetStore.open({ root: this.assetsRoot() })
    } catch (error) {
      throw new KnowledgeError('knowledge_unavailable', `managed asset root is not usable: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private catalogEntry(hardwareRef: RequestArguments['hardware_ref'], target: QueryTargetInput | undefined): CatalogEntry {
    if (hardwareRef === undefined || target === undefined) {
      throw new KnowledgeError('invalid_request', 'catalog context requires target and hardware_ref')
    }
    const catalog = readCatalog(this.options.settings.catalogFile)
    if (catalog.status !== 'ok') throw new KnowledgeError('catalog_unavailable', catalog.detail)
    const matches = matchCatalogEntries(catalog.entries, hardwareRef, target)
    if (matches.length === 0) {
      throw new KnowledgeError('catalog_target_unavailable', `catalog has no package ${hardwareRef.id}@${hardwareRef.version} for ${target.part}/${target.package_definition_id}`)
    }
    if (matches.length > 1) {
      throw new KnowledgeError('target_ambiguous', `catalog registers ${matches.length} packages for ${target.part}/${target.package_definition_id}; select one package`)
    }
    return matches[0] as CatalogEntry
  }

  /** 建立上下文：工程固定版本或用户显式选择的目录包。 */
  private async bindContext(args: RequestArguments, sessionId: string): Promise<KnowledgeContext> {
    const source = args.source
    if (source === undefined) throw new KnowledgeError('invalid_request', 'context requires source')
    const profile: KnowledgeProfile = args.assessment_profile ?? 'hardware_config'
    if (source === 'project') {
      const binding = readProjectBinding(this.hostRoot(), this.options.workspaceId)
      if (binding.status === 'unbound') {
        throw new KnowledgeError('project_unbound', `project has no knowledge release binding (${binding.file}); import a release before querying`)
      }
      if (binding.status === 'invalid') {
        throw new KnowledgeError('project_binding_invalid', `project knowledge binding is not usable: ${binding.detail}`)
      }
      const hint = args.target_hint
      if (hint !== undefined) this.assertTargetHint(hint, binding.binding.target)
      const resolved = resolveManagedAssets(this.store(), this.assetsRoot(), binding.binding.release, binding.binding.assets)
      const { context } = this.contexts.create({
        sessionId,
        source: 'project',
        profile,
        target: binding.binding.target,
        release: binding.binding.release,
        projectRevision: `rev-${binding.binding.revision}`,
        base: binding.binding.base,
        ...(binding.binding.defaults === undefined ? {} : { defaults: binding.binding.defaults }),
        ...(binding.binding.evidence_catalog === undefined ? {} : { evidenceCatalog: binding.binding.evidence_catalog }),
        assets: resolved.assets,
        resolved: resolved.resolved,
        ...(this.options.now === undefined ? {} : { now: this.options.now }),
      })
      return context
    }
    const entry = this.catalogEntry(args.hardware_ref, args.target)
    const resolved = resolveCatalogAssets(entry)
    const { context } = this.contexts.create({
      sessionId,
      source: 'catalog',
      profile,
      target: entry.target,
      release: entry.release,
      projectRevision: null,
      base: entry.base,
      ...(entry.defaults === undefined ? {} : { defaults: entry.defaults }),
      ...(entry.evidence_catalog === undefined ? {} : { evidenceCatalog: entry.evidence_catalog }),
      assets: resolved.assets,
      resolved: resolved.resolved,
      ...(this.options.now === undefined ? {} : { now: this.options.now }),
    })
    return context
  }

  private assertTargetHint(hint: QueryTargetInput, target: QueryTarget): void {
    for (const key of ['vendor', 'family', 'part', 'package_definition_id', 'silicon_revision'] as const) {
      const value = hint[key]
      if (value !== undefined && value !== target[key]) {
        throw new KnowledgeError('target_out_of_scope', `target_hint.${key} is not the host-resolved target`)
      }
    }
  }

  // ------------------------------------------------------- 校验与信封构造 ---

  /** 发布前复核：工程修订、目标、生效资产与当次执行配置。 */
  private revalidate(context: KnowledgeContext, args: RequestArguments): void {
    if (context.source === 'project') {
      const current = readProjectBinding(this.hostRoot(), this.options.workspaceId)
      if (current.status === 'unbound') {
        this.contexts.invalidate(context.contextRef, 'project knowledge binding was removed')
        throw new KnowledgeError('context_stale', 'project knowledge binding was removed while the context was active')
      }
      if (current.status === 'invalid') {
        this.contexts.invalidate(context.contextRef, 'project knowledge binding became invalid')
        throw new KnowledgeError('project_binding_invalid', `project knowledge binding is not usable: ${current.detail}`)
      }
      const revision = `rev-${current.binding.revision}`
      if (context.projectRevision !== revision) {
        this.contexts.invalidate(context.contextRef, `project binding moved to revision ${current.binding.revision}`)
        throw new KnowledgeError('context_stale', `project binding moved to revision ${current.binding.revision}; request a new context`)
      }
      if (contentDigest(current.binding.target) !== contentDigest(context.target)) {
        this.contexts.invalidate(context.contextRef, 'project target changed')
        throw new KnowledgeError('context_stale', 'project target changed; request a new context')
      }
      if (contentDigest(baseSnapshotOfInput(current.binding.base)) !== contentDigest(baseSnapshotOfInput(context.base))) {
        this.contexts.invalidate(context.contextRef, 'project base snapshot changed')
        throw new KnowledgeError('context_stale', 'project base snapshot changed; request a new context')
      }
      // 资产每次重解析：卸载/改写后会得到 release_unavailable，而不是继续使用旧路径。
      resolveManagedAssets(this.store(), this.assetsRoot(), context.release, current.binding.assets)
    } else {
      const entry = this.catalogEntry(args.hardware_ref ?? context.release.package, context.target)
      if (contentDigest(entry.release) !== contentDigest(context.release)) {
        this.contexts.invalidate(context.contextRef, 'catalog registration changed')
        throw new KnowledgeError('context_stale', 'catalog registration changed; request a new context')
      }
      if (contentDigest(baseSnapshotOfInput(entry.base)) !== contentDigest(baseSnapshotOfInput(context.base))) {
        this.contexts.invalidate(context.contextRef, 'catalog base snapshot changed')
        throw new KnowledgeError('context_stale', 'catalog base snapshot changed; request a new context')
      }
      resolveCatalogAssets(entry)
    }
    if (args.instance_ref !== undefined && args.instance_ref !== context.target.instance) {
      throw new KnowledgeError('instance_out_of_scope', 'instance_ref is not the instance bound to this context')
    }
  }

  /** 证据原件：已发布的 knowledge 引用按任务 2 的受管读取判断可用性。 */
  private originalsFor(context: KnowledgeContext): Record<string, string> {
    if (context.source !== 'project') return { ...context.originals }
    let store: KnowledgeAssetStore
    try {
      store = this.store()
    } catch {
      return { ...context.originals }
    }
    for (const ref of context.issuedEvidenceRefs) {
      if (ref.kind !== 'knowledge') continue
      const key = `${ref.kind}:${ref.ref}`
      if (context.originals[key] !== undefined) continue
      try {
        const read = store.readEvidence(context.release.package, ref.ref)
        if (read.status !== 'ok') continue
        if (!read.original.available) continue
        const sourceId = read.source?.id
        if (sourceId === undefined) continue
        const openRef = `kbopen_${sourceId.replace(/[^A-Za-z0-9_.:+-]/gu, '_')}`
        context.originals[key] = openRef
      } catch {
        // 原件登记缺失只影响“可打开”，证据定位仍可返回。
      }
    }
    return { ...context.originals }
  }

  private hostContext(context: KnowledgeContext): Record<string, unknown> {
    const base = baseSnapshotOfInput(context.base)
    return {
      context_ref: context.contextRef,
      source: context.source,
      target: context.target,
      assessment_profile: context.profile,
      release: context.release,
      ...(context.projectRevision === null ? {} : { project_revision: context.projectRevision }),
      base_snapshot: base,
      sections: [...context.sections],
      ...(context.defaults === undefined ? {} : { defaults: context.defaults }),
      issued_evidence_refs: context.issuedEvidenceRefs.map(ref => ({ kind: ref.kind, ref: ref.ref })),
    }
  }

  /** 分页状态：游标由 Host 记账，页大小与偏移必须和下一次请求一致。 */
  private pageState(context: KnowledgeContext, args: RequestArguments): { readonly offset: number; readonly limit: number } | undefined {
    if (args.operation !== 'facts') return undefined
    if (args.cursor === undefined) return { offset: 0, limit: args.limit ?? DEFAULT_PAGE_LIMIT }
    const entry = context.cursors[args.cursor]
    if (entry === undefined) return { offset: 0, limit: args.limit ?? DEFAULT_PAGE_LIMIT }
    const record = entry as { offset?: unknown; limit?: unknown }
    const offset = typeof record.offset === 'number' ? record.offset : 0
    const limit = typeof record.limit === 'number' ? record.limit : (args.limit ?? DEFAULT_PAGE_LIMIT)
    return { offset, limit }
  }

  // --------------------------------------------------------------- 执行 ---

  private async dispatch(
    context: KnowledgeContext,
    args: RequestArguments,
    signal: AbortSignal | undefined,
    turn: { readonly sessionId: string; readonly turnId: string | null },
    existing?: KnowledgeContext,
  ): Promise<AdapterReceipt> {
    const settings = this.options.settings
    if (settings.entryProblem !== undefined || settings.entry === undefined) {
      throw new KnowledgeError('knowledge_unavailable', settings.entryProblem ?? 'knowledge entry is not configured')
    }
    this.requireDistribution()
    if (existing !== undefined) this.revalidate(context, args)
    const assets = context.assets
    const records: RecordedAssetList = context.resolved
    const page = this.pageState(context, args)
    const proposalSnapshotId = args.operation === 'assess' ? this.contexts.nextProposalId(context) : undefined
    const request = {
      contract: LOCAL_QUERY_CONTRACT,
      request_id: `req-${randomUUID()}`,
      arguments: args as unknown as Record<string, unknown>,
    }
    const document = {
      contract: LOCAL_QUERY_CONTRACT,
      request,
      host: {
        context: this.hostContext(context),
        assets,
        cursors: { ...context.cursors },
        originals: this.originalsFor(context),
        ...(context.evidenceCatalog.length === 0 ? {} : { evidence_catalog: context.evidenceCatalog }),
        ...(proposalSnapshotId === undefined ? {} : { proposal_snapshot_id: proposalSnapshotId }),
        timeout_s: Math.max(1, Math.min(600, Math.ceil(settings.timeoutMs / 1000))),
      },
    }
    const outcome = await (this.options.executor ?? runLocalQuery)({
      python: settings.python,
      entry: settings.entry,
      document,
      timeoutMs: settings.timeoutMs + 2_000,
      signal,
      cwd: this.options.workspaceRoot,
    })
    const baseRecord = {
      format: 'mcu-desktop-knowledge-record/0.1' as const,
      record_id: `krec-${randomUUID()}`,
      request_id: request.request_id,
      session_id: turn.sessionId,
      turn_id: turn.turnId,
      operation: args.operation,
      source: context.source,
      context_ref: context.contextRef,
      project_revision: context.projectRevision,
      release: context.release,
      assets: records,
      managed: context.source === 'project' ? this.managedOf(context) : null,
      arguments: args,
      binding: document.host.context,
      host: {
        cursors: { ...context.cursors },
        originals: this.originalsFor(context),
        ...(context.evidenceCatalog.length === 0 ? {} : { evidence_catalog: context.evidenceCatalog }),
        ...(proposalSnapshotId === undefined ? {} : { proposal_snapshot_id: proposalSnapshotId }),
      },
      recorded_at: new Date(this.options.now?.() ?? Date.now()).toISOString(),
    }
    if (outcome.status === 'error') {
      this.record({ ...baseRecord, execution_profile: null, receipt: null, outcome: 'suppressed', reason: outcome.code }, turn.sessionId)
      throw new KnowledgeError(outcome.code, outcome.detail)
    }
    const receipt = outcome.receipt
    try {
      verifyAdapterReceipt(receipt, { requestId: request.request_id, operation: args.operation, contextRef: args.operation === 'context' ? undefined : context.contextRef })
    } catch (error) {
      this.record({ ...baseRecord, execution_profile: this.profileOf(receipt) ?? context.executionProfile, receipt, outcome: 'suppressed', reason: 'receipt_invalid' }, turn.sessionId)
      throw error
    }
    if (receipt.error !== undefined) {
      this.record({ ...baseRecord, execution_profile: this.profileOf(receipt) ?? context.executionProfile, receipt, outcome: 'suppressed', reason: adapterErrorCode(receipt.error.code, outcome.exitCode) }, turn.sessionId)
      const code = adapterErrorCode(receipt.error.code, outcome.exitCode)
      const detail = typeof receipt.error.detail === 'string' ? receipt.error.detail : 'knowledge adapter rejected the request'
      throw new KnowledgeError(code, detail)
    }
    if (args.operation === 'context' && receipt.data?.['context_ref'] !== context.contextRef) {
      this.record({ ...baseRecord, execution_profile: this.profileOf(receipt) ?? context.executionProfile, receipt, outcome: 'suppressed', reason: 'receipt_invalid' }, turn.sessionId)
      throw new KnowledgeError('receipt_invalid', 'context receipt does not echo the host-generated context_ref')
    }
    // “执行器返回后、发布前”的确定性时序点：取消或工程切换必须阻止成功回执。
    await this.options.afterExecutor?.({ operation: args.operation, requestId: request.request_id, aborted: () => signal?.aborted === true })
    try {
      signal?.throwIfAborted()
    } catch {
      this.record({ ...baseRecord, execution_profile: this.profileOf(receipt) ?? context.executionProfile, receipt, outcome: 'suppressed', reason: 'cancelled' }, turn.sessionId)
      throw new KnowledgeError('cancelled', 'the turn was cancelled before the knowledge receipt was published')
    }
    try {
      this.revalidate(context, args)
    } catch (error) {
      const code = error instanceof KnowledgeError ? error.code : 'context_stale'
      this.record({ ...baseRecord, execution_profile: this.profileOf(receipt) ?? context.executionProfile, receipt, outcome: 'suppressed', reason: code }, turn.sessionId)
      throw error
    }
    if (this.options.sessionId() !== turn.sessionId) {
      this.record({ ...baseRecord, execution_profile: this.profileOf(receipt) ?? context.executionProfile, receipt, outcome: 'suppressed', reason: 'context_stale' }, turn.sessionId)
      throw new KnowledgeError('context_stale', 'the active session changed before the knowledge receipt was published')
    }
    const profile = this.profileOf(receipt)
    if (profile !== null && context.executionProfile === null) context.executionProfile = profile
    this.publish(context, args, receipt, page)
    this.record({ ...baseRecord, execution_profile: profile ?? context.executionProfile, receipt, outcome: 'published', reason: null }, turn.sessionId)
    return receipt
  }

  /** 成功回执写入上下文：证据引用与分页游标（游标坐标由 Host 记账）。 */
  private publish(context: KnowledgeContext, args: RequestArguments, receipt: AdapterReceipt, page: { readonly offset: number; readonly limit: number } | undefined): void {
    const evidence = evidenceRefsOf(receipt)
    const nextCursor = args.operation === 'facts' ? cursorOf(receipt) : undefined
    if (nextCursor === undefined || page === undefined) {
      this.contexts.recordIssued(context, evidence)
      return
    }
    this.contexts.recordIssued(context, evidence, {
      token: nextCursor,
      entry: {
        context_ref: context.contextRef,
        instance_ref: args.instance_ref,
        section: args.section,
        offset: page.offset + page.limit,
        limit: page.limit,
      },
    })
  }

  private managedOf(context: KnowledgeContext): ManagedAssets | null {
    const hardware = context.resolved.find(asset => asset.kind === 'hardware')
    if (hardware === undefined) return null
    const ruleset = context.resolved.find(asset => asset.kind === 'ruleset')
    const sdk = context.resolved.find(asset => asset.kind === 'sdk_binding')
    return {
      hardware: hardware.ref,
      ruleset: ruleset === undefined ? null : ruleset.ref,
      sdk_binding: sdk === undefined ? null : sdk.ref,
    }
  }

  private record(record: KnowledgeHistoryRecord, sessionId: string): void {
    try {
      const hostRoot = this.options.settings.hostRoot
      if (hostRoot !== undefined) appendRecord(hostRoot, this.options.workspaceId, record)
    } catch {
      // 历史写入失败不改变本次调用语义；会话元数据仍记录同一次请求。
    }
    try {
      this.options.onRecord?.(record)
    } catch {
      // 会话元数据只是证据投影；失败不影响回执。
    }
    void sessionId
  }

  // ------------------------------------------------------------ 重放核对 ---

  /**
   * 历史重放：先核对原资产仍按固定三元组可解析，再用同一上下文与参数重新执行，
   * 核对原执行环境与结果。执行环境缺失返回 `execution_profile_unavailable`。
   */
  async replay(record: KnowledgeHistoryRecord): Promise<ReplayResult> {
    const settings = this.options.settings
    if (settings.entryProblem !== undefined || settings.entry === undefined) {
      return { status: 'error', code: 'knowledge_unavailable', detail: settings.entryProblem ?? 'knowledge entry is not configured' }
    }
    if (settings.hostRoot === undefined) {
      return { status: 'error', code: 'knowledge_unavailable', detail: settings.hostRootProblem ?? 'knowledge host directory is unavailable' }
    }
    if (settings.distributionProblem !== undefined) {
      return { status: 'error', code: 'knowledge_unavailable', detail: settings.distributionProblem }
    }
    let current: ResolvedHostAssets
    try {
      current = record.source === 'project'
        ? (() => {
            // 历史重放读取记录当时固定的三元组：工程切到 V2 后 V1 记录仍按 V1 解析。
            if (record.managed === null) throw new KnowledgeError('release_unavailable', 'the record carries no managed asset triples')
            return resolveManagedAssets(this.store(), this.assetsRoot(), record.release, record.managed)
          })()
        : (() => {
            const catalog = readCatalog(settings.catalogFile)
            const entry = catalog.status === 'ok'
              ? (matchCatalogEntries(catalog.entries, record.release.package, record.binding['target'] as QueryTarget)[0] ?? undefined)
              : undefined
            return entry === undefined ? { assets: [], resolved: [] } : resolveCatalogAssets(entry)
          })()
    } catch (error) {
      return { status: 'asset_unavailable', detail: error instanceof Error ? error.message : String(error) }
    }
    const missing = missingAssets(record, current.resolved)
    if (missing !== undefined) return { status: 'asset_unavailable', detail: missing }

    const execute = this.options.executor ?? runLocalQuery
    const binding = record.binding
    const boundTarget = binding['target'] as QueryTarget
    const { instance: _boundInstance, ...identityTarget } = boundTarget
    const contextArguments = record.source === 'catalog'
      ? { operation: 'context', source: 'catalog', target: identityTarget, hardware_ref: record.release.package }
      : { operation: 'context', source: 'project' }
    // 先取当前执行环境：context 操作不启动执行器，只重验包与基础快照。
    const probe = await execute({
      python: settings.python,
      entry: settings.entry,
      document: {
        contract: LOCAL_QUERY_CONTRACT,
        request: { contract: LOCAL_QUERY_CONTRACT, request_id: `req-${randomUUID()}`, arguments: contextArguments },
        host: { context: binding, assets: current.assets, timeout_s: Math.max(1, Math.ceil(settings.timeoutMs / 1000)) },
      },
      timeoutMs: settings.timeoutMs,
      cwd: this.options.workspaceRoot,
    })
    if (probe.status === 'error') return { status: 'error', code: probe.code, detail: probe.detail }
    if (probe.receipt.error !== undefined) {
      return {
        status: 'error',
        code: adapterErrorCode(probe.receipt.error.code, 0),
        detail: typeof probe.receipt.error.detail === 'string' ? probe.receipt.error.detail : 'the recorded context cannot be rebuilt from the current assets',
      }
    }
    const profile = this.profileOf(probe.receipt)
    if (record.execution_profile !== null && profile !== null && contentDigest(profile) !== contentDigest(record.execution_profile)) {
      return { status: 'execution_profile_unavailable', detail: 'the executor/interpreter/runtime fingerprint differs from the recorded execution environment' }
    }
    const proposalSnapshotId = record.host.proposal_snapshot_id ?? proposalSnapshotOf(record.receipt)
    const replayed = await execute({
      python: settings.python,
      entry: settings.entry,
      document: {
        contract: LOCAL_QUERY_CONTRACT,
        request: { contract: LOCAL_QUERY_CONTRACT, request_id: `req-${randomUUID()}`, arguments: record.arguments as unknown as Record<string, unknown> },
        host: {
          context: binding,
          assets: current.assets,
          cursors: record.host.cursors,
          originals: record.host.originals,
          ...(record.host.evidence_catalog === undefined ? {} : { evidence_catalog: record.host.evidence_catalog }),
          ...(proposalSnapshotId === undefined ? {} : { proposal_snapshot_id: proposalSnapshotId }),
          timeout_s: Math.max(1, Math.ceil(settings.timeoutMs / 1000)),
        },
      },
      timeoutMs: settings.timeoutMs,
      cwd: this.options.workspaceRoot,
    })
    if (replayed.status === 'error') return { status: 'error', code: replayed.code, detail: replayed.detail }
    if (replayed.receipt.error !== undefined) {
      const code = adapterErrorCode(replayed.receipt.error.code, 0)
      return { status: 'error', code, detail: typeof replayed.receipt.error.detail === 'string' ? replayed.receipt.error.detail : 'replay rejected' }
    }
    const original = record.receipt
    if (original === undefined || original === null) return { status: 'mismatch', detail: 'the record has no original receipt to compare', receipt: replayed.receipt }
    const left = contentDigest(original.data ?? null)
    const right = contentDigest(replayed.receipt.data ?? null)
    if (left !== right) return { status: 'mismatch', detail: 'replayed data differs from the recorded receipt', receipt: replayed.receipt }
    return { status: 'matched', receipt: replayed.receipt }
  }
}

type RecordedAssetList = KnowledgeContext['resolved']

/** 解析目录或工程绑定的 `KnowledgeRelease`（供调用方预校验）。 */
export { parseProtocolRelease }

export type { KnowledgeHistoryRecord, ReplayResult }
export { LOCAL_QUERY_CONTRACT }
