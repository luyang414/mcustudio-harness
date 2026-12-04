import { createHash } from 'node:crypto'
import { codingQueueRecoveryAt, type CodingQueueRecovery } from '@agent-desktop/desktop-protocol'
import type { HostMessageEntry } from '@agent-desktop/runtime-pi'
import { CodingSubmissions } from '../coding-submissions.js'

type QueueItem = { id: string; text: string; lane: 'follow-up' | 'steer' }
type Submission = NonNullable<ReturnType<CodingSubmissions['find']>>

/** Active submission journal plus the live mirrors used by submission delivery and queue editing. */
export class CodingSubmissionQueue {
  private mirrored: QueueItem[] = []
  private journal: CodingSubmissions | undefined
  private unreadableJournal = false
  private operations: Promise<void> = Promise.resolve()
  recovery: CodingQueueRecovery | undefined
  submissionRecovery: CodingQueueRecovery | undefined
  readonly durableQueue = new Map<string, { token: string; text: string }>()
  readonly durableSteering = new Map<string, { token: string; text: string }>()
  readonly dispatched = new Set<string>()
  cancelling = false
  rebuildingQueue = false

  constructor(private readonly stateRoot: string) {}

  get submissions(): CodingSubmissions | undefined { return this.journal }
  get items(): readonly QueueItem[] { return this.mirrored }
  get journalBroken(): boolean { return this.unreadableJournal }

  serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operations.then(operation, operation)
    this.operations = result.then(() => undefined, () => undefined)
    return result
  }

  deliveryPending(): boolean {
    return this.durableQueue.size > 0 || this.mirrored.length > 0 || this.journal?.delivering === true
  }

  /** Check another session's durable queue without switching the active Pi session. */
  pendingFor(sessionId: string, activeSessionId: string): boolean {
    if (sessionId === activeSessionId) return this.journal?.pending === true || this.unreadableJournal
    try { return new CodingSubmissions(this.stateRoot, sessionId).pending }
    catch { return true }
  }

  restoreSubmissions(sessionId: string, history: readonly HostMessageEntry[], beforeReconcile: (row: Submission, entry: HostMessageEntry) => void): void {
    try {
      this.journal = new CodingSubmissions(this.stateRoot, sessionId)
      this.journal.restore(history, beforeReconcile, new Set([...this.durableQueue.keys(), ...this.dispatched]))
      this.submissionRecovery = this.journal.recovery()
      this.unreadableJournal = false
    } catch {
      this.journal = undefined
      this.submissionRecovery = undefined
      this.unreadableJournal = true
    }
  }

  restoreRecovery(savedQueue: unknown): void {
    this.recovery = undefined
    if (savedQueue !== undefined) {
      try {
        const saved = codingQueueRecoveryAt(savedQueue, 'queueRecovery')
        const { acknowledgedAt: _acknowledged, ...savedEvidence } = saved
        this.recovery = saved.status === 'recovered' ? saved : { ...savedEvidence, revision: saved.revision + 1, status: 'failed',
          // An interrupted rebuild has no durable per-item attempt receipts. Even not-restored rows may have run.
          items: saved.items.map(item => ({ ...item, status: saved.status === 'failed' && item.status === 'not-restored' ? 'not-restored' : 'delivery-unknown' })) }
      } catch { /* An invalid journal cannot authorize replay. */ }
    }
  }

  /**
   * Pi 队列字符串 → 稳定 id 的队列镜像（steering 先于 followUp，与 Pi 投递顺序一致）。
   * id 由「通道 + 文本 + 同文本序号」确定性派生，使 clearQueue/重投后的 queue_update 仍得到
   * 相同 id，前端在编辑/删除/插话期间保持稳定定位。
   */
  sync(steering: readonly string[], followUp: readonly string[]): void {
    const next: QueueItem[] = []
    const seen = new Map<string, number>()
    const take = (text: string, lane: QueueItem['lane']) => {
      const key = `${lane}\u0000${text}`
      const occurrence = seen.get(key) ?? 0
      seen.set(key, occurrence + 1)
      const digest = createHash('sha256').update(text).digest('hex').slice(0, 32)
      next.push({ id: `q:${lane}:${occurrence}:${digest}`, text, lane })
    }
    for (const text of steering) take(text, 'steer')
    for (const text of followUp) take(text, 'follow-up')
    this.mirrored = next
  }

  view() {
    const visibleRecovery = this.recovery?.status === 'failed' && this.recovery.acknowledgedAt === undefined
      ? this.recovery : this.submissionRecovery ?? this.recovery
    const visibleQueue = [...[...this.durableSteering].map(([requestId, { token, text }]) => ({ id: 's:' + token, requestId, text, lane: 'steer' as const })),
      ...this.items, ...[...this.durableQueue].map(([requestId, { token, text }]) => ({ id: 's:' + token,
      text, requestId, lane: 'follow-up' as const }))]
    return { items: visibleQueue, recovery: visibleRecovery }
  }

  clearSession(): void {
    this.mirrored = []
    this.recovery = undefined
    this.durableQueue.clear()
    this.dispatched.clear()
    this.durableSteering.clear()
    this.journal = undefined
    this.submissionRecovery = undefined
    this.unreadableJournal = false
    this.cancelling = false
  }
}
