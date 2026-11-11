import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, truncateSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { canonicalJson, sha256 } from './canonical.js'
import { CURRENT_EVENT_SCHEMA_VERSION, upgradeStoredEvent, type StoredEvent } from './schema.js'
import {
  EventStoreError,
  SEMANTIC_EVENT_TYPES,
  type EventCursor,
  type SemanticEvent,
  type SemanticEventType,
  type VerifyReport,
} from './types.js'

const SESSION_ID = /^[A-Za-z0-9._-]+$/
const EVENT_TYPES = new Set<string>(SEMANTIC_EVENT_TYPES)

interface IndexRecord {
  sessionId: string
  count: number
  lastSeq: number
  lastHash: string
  updatedAt: string
}

interface RawRead {
  lines: string[]
  truncatedTail: boolean
}

function assertSessionId(sessionId: string): void {
  if (!SESSION_ID.test(sessionId) || sessionId === '.' || sessionId === '..') {
    throw new EventStoreError('invalid-session', `invalid sessionId: ${sessionId}`)
  }
}

/**
 * 每 session 一个只追加 JSONL + 索引；追加走 wx 文件锁（owner/存活校验）与 fsync。
 */
export class SemanticEventStore {
  private readonly cache = new Map<string, { lastSeq: number; lastHash: string; count: number }>()

  private constructor(
    readonly root: string,
    private readonly signingKey?: string,
  ) {}

  static open(root: string, options: { signingKey?: string } = {}): SemanticEventStore {
    mkdirSync(root, { recursive: true })
    return new SemanticEventStore(root, options.signingKey)
  }

  private sign(hash: string): string | undefined {
    return this.signingKey ? createHmac('sha256', this.signingKey).update(hash).digest('hex') : undefined
  }

  /** 跨进程写锁：owner 校验 + 存活检测；deadline(5s) 必须小于 stale(30s)。 */
  private withLock<T>(sessionId: string, action: () => T): T {
    const lock = join(this.sessionDir(sessionId), 'events.lock')
    const deadline = Date.now() + 5000
    for (;;) {
      try {
        const fd = openSync(lock, 'wx')
        writeSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }))
        closeSync(fd)
        break
      } catch {
        try {
          const raw = readFileSync(lock, 'utf8')
          const info = JSON.parse(raw) as { pid?: number; ts?: number }
          let alive = true
          if (typeof info.pid === 'number') {
            try {
              process.kill(info.pid, 0)
            } catch {
              alive = false
            }
          }
          const stale = typeof info.ts === 'number' && Date.now() - info.ts > 30_000
          if (!alive || stale) {
            // 仅当内容未被替换时才删除，避免误删他人的新锁
            if (readFileSync(lock, 'utf8') === raw) unlinkSync(lock)
            continue
          }
        } catch {
          // 非 JSON 锁（半写/旧版本）：按 mtime 判定是否过期
          try {
            if (Date.now() - statSync(lock).mtimeMs > 30_000) unlinkSync(lock)
          } catch {
            // 锁刚释放，重试
          }
        }
        if (Date.now() >= deadline) throw new EventStoreError('index-corrupt', `cannot acquire lock: ${lock}`)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
      }
    }
    try {
      return action()
    } finally {
      try {
        const raw = readFileSync(lock, 'utf8')
        if ((JSON.parse(raw) as { pid?: number }).pid === process.pid) unlinkSync(lock)
      } catch {
        // 已被清理
      }
    }
  }

  private writeDurable(path: string, line: string): void {
    const fd = openSync(path, 'a')
    try {
      writeSync(fd, line)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  }

  private sessionDir(sessionId: string): string {
    assertSessionId(sessionId)
    const dir = join(this.root, sessionId)
    if (!existsSync(dir)) return dir
    // junction / symlink 可能把会话目录指到根外：写入与读取都必须拒绝。
    const realRoot = realpathSync.native(this.root)
    const realDir = realpathSync.native(dir)
    const rel = relative(realRoot, realDir)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new EventStoreError('path-escape', `session directory escapes store root: ${dir}`)
    }
    return dir
  }

  private eventsPath(sessionId: string): string {
    return join(this.sessionDir(sessionId), 'events.jsonl')
  }

  private indexPath(sessionId: string): string {
    return join(this.sessionDir(sessionId), 'index.json')
  }

  private raw(sessionId: string): RawRead {
    const file = this.eventsPath(sessionId)
    if (!existsSync(file)) return { lines: [], truncatedTail: false }
    const text = readFileSync(file, 'utf8')
    if (text.length === 0) return { lines: [], truncatedTail: false }
    const parts = text.split('\n')
    const trailing = parts.pop() ?? ''
    const truncatedTail = trailing.length > 0
    return { lines: parts.filter((line) => line.length > 0), truncatedTail }
  }

  private loadTail(sessionId: string): { lastSeq: number; lastHash: string; count: number } {
    const cached = this.cache.get(sessionId)
    if (cached) return cached
    const { lines } = this.raw(sessionId)
    let lastSeq = 0
    let lastHash = 'genesis'
    for (const line of lines) {
      const event = JSON.parse(line) as SemanticEvent
      lastSeq = event.seq
      lastHash = event.hash
    }
    const tail = { lastSeq, lastHash, count: lines.length }
    this.cache.set(sessionId, tail)
    return tail
  }

  private writeIndex(sessionId: string, tail: { lastSeq: number; lastHash: string; count: number }): void {
    const record: IndexRecord = {
      sessionId,
      count: tail.count,
      lastSeq: tail.lastSeq,
      lastHash: tail.lastHash,
      updatedAt: new Date().toISOString(),
    }
    const target = this.indexPath(sessionId)
    const temp = `${target}.tmp`
    writeFileSync(temp, `${canonicalJson(record)}\n`, 'utf8')
    renameSync(temp, target)
  }

  /** 追加前的版本守卫：读取不写盘，失败时调用方文件保持字节不变。 */
  private assertAppendable(sessionId: string): void {
    const { lines } = this.raw(sessionId)
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]
      if (line === undefined) continue
      let raw: StoredEvent
      try {
        raw = JSON.parse(line) as StoredEvent
      } catch {
        throw new EventStoreError('not-json', `corrupt event at line ${index + 1} in ${sessionId}`)
      }
      upgradeStoredEvent(raw)
    }
  }

  /** 末尾半行修复：只截断未完成的最后一行，避免下一条事件接在半行之后。 */
  private repairTail(sessionId: string): void {
    const file = this.eventsPath(sessionId)
    if (!existsSync(file)) return
    const text = readFileSync(file, 'utf8')
    if (text.length === 0 || text.endsWith('\n')) return
    const cut = text.lastIndexOf('\n')
    truncateSync(file, cut === -1 ? 0 : Buffer.byteLength(text.slice(0, cut + 1), 'utf8'))
    this.cache.delete(sessionId)
  }

  append<T>(
    sessionId: string,
    type: SemanticEventType,
    payload: T,
    options: { ts?: string; ignorable?: readonly string[] } = {},
  ): SemanticEvent<T> {
    assertSessionId(sessionId)
    if (!EVENT_TYPES.has(type)) throw new EventStoreError('invalid-event', `unknown event type: ${type}`)
    if (payload === undefined) throw new EventStoreError('invalid-event', 'payload must not be undefined')
    const ts = options.ts ?? new Date().toISOString()
    if (Number.isNaN(Date.parse(ts))) throw new EventStoreError('invalid-event', `invalid ts: ${ts}`)
    if (options.ignorable !== undefined) {
      if (options.ignorable.length === 0 || options.ignorable.some((item) => item.trim() === '')) {
        throw new EventStoreError('invalid-event', 'ignorable must be a non-empty string array')
      }
      if (new Set(options.ignorable).size !== options.ignorable.length) {
        throw new EventStoreError('invalid-event', 'ignorable must not contain duplicates')
      }
    }

    mkdirSync(this.sessionDir(sessionId), { recursive: true })
    return this.withLock(sessionId, () => {
    // 写入前先校验既有日志的版本/类型：未来版本或未知类型不得被追加掩盖。
    this.assertAppendable(sessionId)
    this.repairTail(sessionId)
    this.cache.delete(sessionId)
    const tail = this.loadTail(sessionId)
    const body = {
      sessionId,
      seq: tail.lastSeq + 1,
      ts,
      schemaVersion: CURRENT_EVENT_SCHEMA_VERSION,
      type,
      payload,
      ...(options.ignorable === undefined ? {} : { ignorable: options.ignorable }),
      prevHash: tail.lastHash,
    }
    const hash = sha256(canonicalJson(body))
    const signed = this.sign(hash)
    const event: SemanticEvent<T> = { ...body, hash, ...(signed === undefined ? {} : { sig: signed }) }
    this.writeDurable(this.eventsPath(sessionId), `${canonicalJson(event)}\n`)

    const next = { lastSeq: event.seq, lastHash: hash, count: tail.count + 1 }
    this.cache.set(sessionId, next)
    this.writeIndex(sessionId, next)
    return event
    })
  }

  read(sessionId: string, cursor?: EventCursor): SemanticEvent[] {
    if (cursor && cursor.sessionId !== sessionId) {
      throw new EventStoreError('invalid-session', 'cursor belongs to another session')
    }
    const { lines } = this.raw(sessionId)
    const events = lines.map((line, index) => {
      let raw: StoredEvent
      try {
        raw = JSON.parse(line) as StoredEvent
      } catch {
        throw new EventStoreError('not-json', `corrupt event at line ${index + 1} in ${sessionId}`)
      }
      return upgradeStoredEvent(raw) as SemanticEvent
    })
    const from = cursor?.seq ?? 0
    return events.filter((event) => event.seq > from)
  }

  last(sessionId: string): SemanticEvent | undefined {
    const events = this.read(sessionId)
    return events.at(-1)
  }

  /** 校验 seq 连续 + 前向哈希链；配置 signingKey 时逐条校验 HMAC，不承诺防篡改。 */
  verify(sessionId: string): VerifyReport {
    const { lines, truncatedTail } = this.raw(sessionId)
    let prevHash = 'genesis'
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]
      if (line === undefined) return { ok: false, count: lines.length, brokenAt: index, reason: 'missing line', truncatedTail }
      let event: SemanticEvent
      try {
        event = JSON.parse(line) as SemanticEvent
      } catch {
        return { ok: false, count: lines.length, brokenAt: index, reason: 'not-json', truncatedTail }
      }
      if (event.seq !== index + 1) {
        return { ok: false, count: lines.length, brokenAt: index, reason: `seq gap: expected ${index + 1}, got ${event.seq}`, truncatedTail }
      }
      if (event.prevHash !== prevHash) {
        return { ok: false, count: lines.length, brokenAt: index, reason: 'prevHash mismatch', truncatedTail }
      }
      const { hash, sig, ...body } = event
      if (sha256(canonicalJson(body)) !== hash) {
        return { ok: false, count: lines.length, brokenAt: index, reason: 'hash mismatch', truncatedTail }
      }
      if (this.signingKey !== undefined) {
        const expected = this.sign(hash)
        const sigBytes = typeof sig === 'string' ? Buffer.from(sig) : undefined
        const expectedBytes = expected === undefined ? undefined : Buffer.from(expected)
        if (!sigBytes || !expectedBytes || sigBytes.length !== expectedBytes.length || !timingSafeEqual(sigBytes, expectedBytes)) {
          return { ok: false, count: lines.length, brokenAt: index, reason: 'signature mismatch', truncatedTail }
        }
      }
      // 完整性通过后再做版本/类型守卫：损坏的事件不能被"升级"掩盖。
      try {
        upgradeStoredEvent(event as unknown as StoredEvent)
      } catch (error) {
        const reason = error instanceof EventStoreError ? `${error.code}: ${error.message}` : String(error)
        return { ok: false, count: lines.length, brokenAt: index, reason, truncatedTail }
      }
      prevHash = hash
    }
    return { ok: true, count: lines.length, truncatedTail }
  }
}
