import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { MAX_PROMPT_CHARS, type CodingQueueRecovery } from '@agent-desktop/desktop-protocol'
import type { HostMessageEntry } from '@agent-desktop/runtime-pi'
import type { PreparedAttachments } from './coding-attachments.js'

export const SUBMISSION_LIMIT = 16
const RECEIPT_LIMIT = 1024
const RECEIPT_TTL = 7 * 24 * 60 * 60_000
const ASSET_TTL = 15 * 60_000
const ASSET_LIMIT = 12 * 1024 * 1024
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

export interface CodingSubmission {
  readonly requestId: string
  readonly text: string
  readonly boardImportPath?: string
  readonly receipts?: readonly string[]
  readonly delivery?: 'queue' | 'steer'
}
export type SubmissionPayload = { text: string; boardImportPath?: string; attachment?: PreparedAttachments; attachmentExpired?: boolean }
type Receipt = {
  requestId: string; inputDigest: string; token: string; createdAt: number
  lane: 'follow-up' | 'steer'; state: 'accepted' | 'consumed' | 'recovery_required'
  payloadDigest?: string; messageId?: string; acknowledgedAt?: number; attempted?: boolean
}
type Journal = { revision: number; receipts: Receipt[] }

function atomicWrite(path: string, data: string) {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = path + '.' + randomUUID() + '.tmp'
  try {
    const fd = openSync(temporary, 'wx', 0o600)
    try { writeFileSync(fd, data, 'utf8'); fsyncSync(fd) }
    finally { closeSync(fd) }
    renameSync(temporary, path)
  } finally { try { rmSync(temporary, { force: true }) } catch { /* Ignore leftover temporary files. */ } }
}

function readBounded(path: string, max: number) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size > max) throw new Error('Invalid Coding submission data')
  return readFileSync(path, 'utf8')
}

function validReceipt(value: Receipt): boolean {
  return value !== null && typeof value === 'object' && typeof value.requestId === 'string'
    && value.requestId.length > 0 && value.requestId.length <= 200 && /^[\da-f]{64}$/u.test(value.inputDigest)
    && /^[\da-f-]{36}$/u.test(value.token) && Number.isSafeInteger(value.createdAt)
    && ['steer', 'follow-up'].includes(value.lane) && ['accepted', 'consumed', 'recovery_required'].includes(value.state)
    && (value.payloadDigest === undefined || /^[\da-f]{64}$/u.test(value.payloadDigest))
    && (value.messageId === undefined || typeof value.messageId === 'string')
    && (value.acknowledgedAt === undefined || Number.isSafeInteger(value.acknowledgedAt))
    && (value.attempted === undefined || typeof value.attempted === 'boolean')
}

export const submissionDigest = (input: CodingSubmission) => digest(JSON.stringify([
  input.text, input.receipts ?? [], input.delivery ?? 'queue',
  ...(input.boardImportPath === undefined ? [] : [input.boardImportPath]),
]))

/** A single Host owns writes to the active workspace. This journal is independent
 * of Pi's lazy session creation and never authorizes replay on startup. */
export class CodingSubmissions {
  private readonly folder: string
  private journal: Journal

  constructor(stateRoot: string, readonly sessionId: string) {
    this.folder = join(stateRoot, 'submissions', digest(sessionId))
    for (const path of [stateRoot, dirname(this.folder), this.folder]) {
      try {
        const stat = lstatSync(path)
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid Coding submission directory')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    try {
      const loaded = JSON.parse(readBounded(this.journalPath, 512 * 1024)) as Journal
      if (!Number.isSafeInteger(loaded.revision) || loaded.revision < 1 || !Array.isArray(loaded.receipts)
        || loaded.receipts.length > RECEIPT_LIMIT || !loaded.receipts.every(validReceipt)
        || new Set(loaded.receipts.map(row => row.requestId)).size !== loaded.receipts.length) throw new Error('Invalid Coding submission journal')
      this.journal = loaded
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.journal = { revision: 1, receipts: [] }
    }
    this.pruneAssets()
  }

  private get journalPath() { return join(this.folder, 'receipts.json') }
  private path(row: Receipt) { return join(this.folder, `${row.token}-${row.payloadDigest}.json`) }
  private commit(rows: Receipt[]) {
    const journal = { revision: this.journal.revision + 1, receipts: rows }
    atomicWrite(this.journalPath, JSON.stringify(journal))
    this.journal = journal
  }
  private update(row: Receipt) {
    this.commit(this.journal.receipts.map(previous => previous.requestId === row.requestId ? row : previous))
  }
  private forgetPayload(row: Receipt) {
    if (row.payloadDigest !== undefined) {
      try { rmSync(this.path(row), { force: true }) } catch { /* A stale asset cannot be dispatched. */ }
    }
  }
  private pruneAssets() {
    try {
      const now = Date.now()
      // 正文是恢复凭据，必须保留到回执过期/确认；15 分钟只限制附件投递。
      const referenced = new Set(this.journal.receipts.filter(row => row.payloadDigest !== undefined).map(row => this.path(row)))
      for (const name of readdirSync(this.folder)) {
        if (!/^[\da-f-]{36}-[\da-f]{64}\.json(?:\.[\da-f-]{36}\.tmp)?$/u.test(name)) continue
        const path = join(this.folder, name)
        if (!referenced.has(path) && now - lstatSync(path).mtimeMs > ASSET_TTL) rmSync(path, { force: true })
      }
    } catch { /* Expired files are never eligible for delivery. */ }
  }
  find(requestId: string) { return this.journal.receipts.find(row => row.requestId === requestId) }
  get awaitingRecovery() {
    return this.journal.receipts.some(row => row.state === 'recovery_required' && row.acknowledgedAt === undefined)
  }
  /** Accepted but not yet reconciled to a persisted Pi message; changes must wait. */
  get pending() {
    return this.journal.receipts.some(row => row.state !== 'consumed' && row.acknowledgedAt === undefined)
  }
  get delivering() {
    return this.journal.receipts.some(row => row.state === 'accepted')
  }
  accept(input: CodingSubmission, payload: SubmissionPayload, lane: Receipt['lane']): Receipt | undefined {
    this.pruneAssets()
    const now = Date.now()
    const retained = this.journal.receipts.filter(row => row.state !== 'consumed' && row.acknowledgedAt === undefined
      || now - (row.acknowledgedAt ?? row.createdAt) <= RECEIPT_TTL)
    if (retained.length >= RECEIPT_LIMIT || retained.filter(row => row.state !== 'consumed' && row.acknowledgedAt === undefined).length >= SUBMISSION_LIMIT) return undefined
    const serialized = JSON.stringify(payload)
    if (Buffer.byteLength(serialized) > ASSET_LIMIT) return undefined
    const row: Receipt = { requestId: input.requestId, inputDigest: submissionDigest(input), token: randomUUID(), state: 'accepted',
      createdAt: now, lane, payloadDigest: digest(serialized) }
    atomicWrite(this.path(row), serialized)
    try { this.commit([...retained, row]) }
    catch (error) { this.forgetPayload(row); throw error }
    return row
  }

  payload(row: Receipt, now = Date.now(), options: { allowExpiredAttachment?: boolean } = {}): SubmissionPayload {
    if (row.payloadDigest === undefined) throw new Error('Coding submission asset missing')
    const serialized = readBounded(this.path(row), ASSET_LIMIT)
    if (digest(serialized) !== row.payloadDigest) throw new Error('Coding submission asset changed')
    const payload = JSON.parse(serialized) as SubmissionPayload
    if (typeof payload.text !== 'string' || payload.text.length > MAX_PROMPT_CHARS) throw new Error('Invalid Coding submission')
    // 附件 15 分钟后不可投递；纯文本正文在回执保留期内始终可恢复。
    // 过期附件不能静默降级为纯正文：投递路径必须失败并留下恢复项，
    // 只有恢复展示允许读取正文并标记附件已过期。
    if (payload.attachment !== undefined && now - row.createdAt > ASSET_TTL) {
      if (options.allowExpiredAttachment !== true) throw new Error('Coding submission attachment expired')
      // 只保留展示元数据供恢复项说明附件曾存在；正文与图片不再进入投递。
      return { text: payload.text, attachment: { text: '', images: [], display: payload.attachment.display }, attachmentExpired: true }
    }
    return payload
  }
  edit(row: Receipt, payload: SubmissionPayload) {
    const serialized = JSON.stringify(payload)
    if (Buffer.byteLength(serialized) > ASSET_LIMIT) throw new Error('Coding submission too large')
    const next = { ...row, payloadDigest: digest(serialized) }
    if (next.payloadDigest === row.payloadDigest) return
    atomicWrite(this.path(next), serialized)
    try { this.update(next) } catch (error) { this.forgetPayload(next); throw error }
    this.forgetPayload(row)
  }
  reconcile(row: Receipt, entry: HostMessageEntry): boolean {
    if (entry.message.role !== 'user' || entry.submission?.sessionId !== this.sessionId
      || entry.submission.token !== row.token || entry.submission.requestId !== row.requestId) return false
    if (row.state === 'consumed') return row.messageId === entry.id
    const { payloadDigest: _asset, ...saved } = row
    this.update({ ...saved, state: 'consumed', messageId: entry.id })
    this.forgetPayload(row)
    return true
  }
  restore(history: readonly HostMessageEntry[], beforeReconcile: (row: Receipt, entry: HostMessageEntry) => void, live: ReadonlySet<string>) {
    const known = new Map(history.filter(entry => entry.submission?.sessionId === this.sessionId).map(entry => [entry.submission!.token, entry]))
    for (const row of this.journal.receipts) {
      if (row.state === 'consumed' || row.acknowledgedAt !== undefined) continue
      const entry = known.get(row.token)
      if (entry?.submission?.requestId === row.requestId) {
        beforeReconcile(row, entry)
        this.reconcile(row, entry)
      } else if (row.state === 'accepted' && !live.has(row.requestId)) this.requireRecovery(row, row.attempted !== false)
    }
  }
  requireRecovery(row: Receipt, attempted = true) {
    if (row.state === 'accepted') this.update({ ...row, state: 'recovery_required', attempted })
  }
  markAttempted(row: Receipt): void {
    if (row.attempted === true) return
    this.update({ ...row, attempted: true })
  }
  discard(row: Receipt) {
    const { payloadDigest: _asset, ...saved } = row
    this.update({ ...saved, state: 'recovery_required', acknowledgedAt: Date.now() })
    this.forgetPayload(row)
  }
  recovery(): CodingQueueRecovery | undefined {
    const rows = this.journal.receipts.filter(row => row.state === 'recovery_required' && row.acknowledgedAt === undefined)
    if (rows.length === 0) return undefined
    const items = rows.map(row => {
      let text = '原消息已过期或无法读取，请检查会话记录后重新编写。'
      try {
        const payload = this.payload(row, Date.now(), { allowExpiredAttachment: true })
        text = payload.attachment?.display.text || payload.text
          || (payload.attachmentExpired === true ? '附件已过期，请重新添加附件。' : '[附件消息]')
      } catch { /* Do not reconstruct from an unverified asset. */ }
      return { id: row.token, text, lane: row.lane, status: row.attempted === false ? 'not-restored' as const : 'delivery-unknown' as const }
    })
    return { id: 'submissions:' + digest(this.sessionId).slice(0, 32), revision: this.journal.revision, status: 'failed',
      createdAt: rows[0]!.createdAt, operation: 'submit', original: items.map(({ status: _status, ...item }) => item), items }
  }
  acknowledge(input: { recoveryId: string; revision: number }) {
    const current = this.recovery()
    if (current?.id !== input.recoveryId || current.revision !== input.revision) return false
    const removed = this.journal.receipts.filter(row => row.state === 'recovery_required' && row.acknowledgedAt === undefined)
    const now = Date.now()
    this.commit(this.journal.receipts.map(row => {
      if (!removed.includes(row)) return row
      const { payloadDigest: _asset, ...saved } = row
      return { ...saved, acknowledgedAt: now }
    }))
    for (const row of removed) this.forgetPayload(row)
    return true
  }
}
