/**
 * 上下文句柄：按发起会话保存不可变记录，并校验跨会话、跨实例与失效。
 *
 * 记录绑定工程修订、目标、Profile、生效的 `KnowledgeRelease`、基础快照、已发出的证据
 * 引用与游标坐标。句柄只对发起会话有效；工程切换、绑定修订变化或轮次取消后标记失效。
 */
import { randomBytes } from 'node:crypto'
import type { HostAsset } from './assets.js'
import { baseSnapshotOfInput } from './binding.js'
import type { BaseSnapshotInput, EvidenceCatalogEntry, ProtocolRelease } from './binding.js'
import type { EvidenceRefValue, KnowledgeProfile, KnowledgeSection, QueryTarget } from './protocol.js'
import { KNOWLEDGE_SECTIONS, KnowledgeError } from './protocol.js'
import type { RecordedAsset } from './history.js'

export const MAX_CONTEXTS_PER_SESSION = 32
export const MAX_CONTEXTS = 256

export interface KnowledgeContext {
  readonly contextRef: string
  /** 复用判定用的稳定键；不进入协议。 */
  readonly cacheKey: string
  readonly sessionId: string
  readonly source: 'project' | 'catalog'
  readonly profile: KnowledgeProfile
  readonly target: QueryTarget
  readonly release: ProtocolRelease
  /** `rev-<n>`：工程绑定修订；目录模式为 null。 */
  readonly projectRevision: string | null
  readonly base: BaseSnapshotInput
  readonly sections: readonly KnowledgeSection[]
  readonly defaults: { readonly max_abs_baud_error_ppm?: number; readonly baud_tolerance_source_ref?: string } | undefined
  readonly evidenceCatalog: readonly EvidenceCatalogEntry[]
  readonly assets: readonly HostAsset[]
  readonly resolved: readonly RecordedAsset[]
  readonly createdAt: number
  issuedEvidenceRefs: EvidenceRefValue[]
  cursors: Record<string, unknown>
  /** 证据原件受管打开引用：`kind:ref` → `open_ref`。 */
  originals: Record<string, string>
  /** 每个配置提议一个独立 `snapshot_ref`；这里给出下一个提议序号。 */
  proposals: number
  /** 建立该上下文时的执行环境档案；历史记录在没有自身档案时引用它。 */
  executionProfile: Record<string, unknown> | null
  stale: boolean
  staleReason: string | undefined
}

export interface CreateContextInput {
  readonly sessionId: string
  readonly source: 'project' | 'catalog'
  readonly profile: KnowledgeProfile
  readonly target: QueryTarget
  readonly release: ProtocolRelease
  readonly projectRevision: string | null
  readonly base: BaseSnapshotInput
  readonly defaults?: { readonly max_abs_baud_error_ppm?: number; readonly baud_tolerance_source_ref?: string }
  readonly evidenceCatalog?: readonly EvidenceCatalogEntry[]
  readonly assets: readonly HostAsset[]
  readonly resolved: readonly RecordedAsset[]
  readonly now?: () => number
}

function newContextRef(): string {
  return `ctx_${randomBytes(16).toString('hex')}`
}

function cacheKeyOf(input: CreateContextInput): string {
  const target = input.target
  return [
    input.sessionId,
    input.source,
    input.profile,
    input.projectRevision ?? '-',
    input.release.id,
    input.release.package.id,
    input.release.package.version,
    input.release.package.content_fingerprint,
    input.release.ruleset_ref.id,
    input.release.ruleset_ref.version,
    target.vendor,
    target.family,
    target.part,
    target.package_definition_id,
    target.instance,
    target.silicon_revision ?? '-',
    input.base.id,
    // The base snapshot's clock/board/project inputs are part of the context
    // identity: a catalog entry may keep the same release and snapshot id
    // while dropping or replacing those inputs.
    baseSnapshotOfInput(input.base).content_fingerprint,
  ].join('\u0000')
}

/**
 * 会话上下文注册表。
 *
 * 同一会话、同一 release/目标/修订/Profile 的建立请求复用仍有效的句柄（热路径不重复
 * 生成句柄）；否则新建。相同上下文可提交多组提议，各自得到独立 `snapshot_ref`。
 */
export class KnowledgeContexts {
  private readonly byRef = new Map<string, KnowledgeContext>()
  private readonly liveKey = new Map<string, string>()
  private readonly order: string[] = []
  private readonly now: () => number

  constructor(now: () => number = () => Date.now()) {
    this.now = now
  }

  get size(): number {
    return this.byRef.size
  }

  /** 建立或复用上下文；返回记录与是否为复用。 */
  create(input: CreateContextInput): { context: KnowledgeContext; reused: boolean } {
    const cacheKey = cacheKeyOf(input)
    const existingRef = this.liveKey.get(cacheKey)
    const existing = existingRef === undefined ? undefined : this.byRef.get(existingRef)
    if (existing !== undefined && !existing.stale) return { context: existing, reused: true }
    const context: KnowledgeContext = {
      contextRef: newContextRef(),
      cacheKey,
      sessionId: input.sessionId,
      source: input.source,
      profile: input.profile,
      target: input.target,
      release: input.release,
      projectRevision: input.projectRevision,
      base: input.base,
      sections: [...KNOWLEDGE_SECTIONS],
      defaults: input.defaults,
      evidenceCatalog: input.evidenceCatalog ?? [],
      assets: input.assets,
      resolved: input.resolved,
      createdAt: this.now(),
      issuedEvidenceRefs: [],
      cursors: {},
      originals: {},
      proposals: 0,
      executionProfile: null,
      stale: false,
      staleReason: undefined,
    }
    this.byRef.set(context.contextRef, context)
    this.liveKey.set(cacheKey, context.contextRef)
    this.order.push(context.contextRef)
    this.prune()
    return { context, reused: false }
  }

  /** 按会话取句柄：跨会话或未登记返回 `context_unavailable`，失效返回 `context_stale`。 */
  get(sessionId: string, contextRef: string): KnowledgeContext {
    const context = this.byRef.get(contextRef)
    if (context === undefined || context.sessionId !== sessionId) {
      throw new KnowledgeError('context_unavailable', 'context_ref is not registered for this session; request a new context')
    }
    if (context.stale) throw new KnowledgeError('context_stale', context.staleReason ?? 'the bound context is no longer valid')
    return context
  }

  /** 标记该会话全部句柄失效；返回受影响数量。 */
  invalidateSession(sessionId: string, reason: string): number {
    let affected = 0
    for (const context of this.byRef.values()) {
      if (context.sessionId !== sessionId || context.stale) continue
      context.stale = true
      context.staleReason = reason
      affected += 1
    }
    if (affected > 0) this.rebuildLiveKeys()
    return affected
  }

  /** 标记单个句柄失效。 */
  invalidate(contextRef: string, reason: string): void {
    const context = this.byRef.get(contextRef)
    if (context === undefined || context.stale) return
    context.stale = true
    context.staleReason = reason
    this.rebuildLiveKeys()
  }

  invalidateAll(reason: string): void {
    for (const context of this.byRef.values()) {
      if (context.stale) continue
      context.stale = true
      context.staleReason = reason
    }
    this.liveKey.clear()
  }

  /** 记录已发出的证据引用与游标；`evidence` 只解析这个集合。 */
  recordIssued(context: KnowledgeContext, refs: readonly EvidenceRefValue[], cursor?: { readonly token: string; readonly entry: unknown }): void {
    for (const ref of refs) {
      if (context.issuedEvidenceRefs.length >= 64) break
      if (context.issuedEvidenceRefs.some(item => item.kind === ref.kind && item.ref === ref.ref)) continue
      context.issuedEvidenceRefs.push({ kind: ref.kind, ref: ref.ref })
    }
    if (cursor !== undefined) context.cursors[cursor.token] = cursor.entry
  }

  /** 每个配置提议一个序号，用于 `proposal_snapshot_id`；不同提议得到不同快照 ID。 */
  nextProposalId(context: KnowledgeContext): string {
    context.proposals += 1
    return `snap:${context.contextRef.slice(4, 16)}:p${context.proposals}`
  }

  private rebuildLiveKeys(): void {
    this.liveKey.clear()
    for (const context of this.byRef.values()) {
      if (context.stale) continue
      if (!this.liveKey.has(context.cacheKey)) this.liveKey.set(context.cacheKey, context.contextRef)
    }
  }

  private prune(): void {
    while (this.order.length > MAX_CONTEXTS) {
      const oldest = this.order.shift()
      if (oldest === undefined) break
      this.byRef.delete(oldest)
      this.rebuildLiveKeys()
    }
    const perSession = new Map<string, string[]>()
    for (const ref of this.order) {
      const context = this.byRef.get(ref)
      if (context === undefined) continue
      const list = perSession.get(context.sessionId) ?? []
      list.push(ref)
      perSession.set(context.sessionId, list)
    }
    for (const refs of perSession.values()) {
      while (refs.length > MAX_CONTEXTS_PER_SESSION) {
        const removed = refs.shift()
        if (removed === undefined) break
        this.byRef.delete(removed)
        this.rebuildLiveKeys()
      }
    }
  }
}
