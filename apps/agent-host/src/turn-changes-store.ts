import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { lstat, open, rm, writeFile, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { codingTurnChangesDiffResultAt, codingTurnChangesSummaryAt, type CodingTurnChangesDiffResult,
  type CodingTurnChangesSummary, type CodingTurnChangesUnavailable } from '@mcustudio/desktop-protocol'
import { acquireDirectoryLock, assertStateRootPath, canonicalWorkspaceRoot, processAlive } from '@mcustudio/workspace-fs'

export const TURN_CHANGES_METADATA = 'desktop.workspace-changes'
const MAX_RECORD_BYTES = 8 * 1024 * 1024
const MAX_WORKSPACE_BYTES = 64 * 1024 * 1024
const MAX_WORKSPACE_RECORDS = 100
const recordName = /^[a-f\d]{64}-[a-f\d]{64}\.json$/u
const temporaryName = /^\.pending-(?:(\d+)-)?[a-f\d-]{36}$/u
const magic = Buffer.from('MCUCHG2\n')
const prefixBytes = magic.length + 4
export const MAX_TURN_CHANGES_SUMMARY_BYTES = 1024 * 1024
const MAX_INDEX_BYTES = MAX_TURN_CHANGES_SUMMARY_BYTES + 64 * 1024
export const MAX_TURN_CHANGES_DIFF_BYTES = MAX_RECORD_BYTES - MAX_INDEX_BYTES - prefixBytes
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

export type TurnChangesSaveState = 'saved' | 'write-failed'
type TurnChangesPublicationResult = TurnChangesSaveState | 'marker-failed'
export interface TurnChangesRecord {
  readonly summary: CodingTurnChangesSummary
  /** Each buffer holds one comparison. An absent buffer marks exhausted storage budget. */
  readonly diffs: readonly (Buffer | undefined)[]
}

type ComparisonIndex = { legacy: unknown[] } | { ranges: { offset: number; size: number }[] }
type ReadSnapshot<T> = (file: FileHandle, summary: CodingTurnChangesSummary, comparisons: ComparisonIndex) => T | Promise<T>

interface TurnChangesPublication {
  isCurrent?(): boolean
  announce?(state: TurnChangesSaveState): void
  warn?(message: string): void
}

export function turnChangesOwner(workspaceId: string, workspaceRoot: string): string {
  return hash(JSON.stringify([workspaceId, canonicalWorkspaceRoot(workspaceRoot)]))
}

/** A small session-log marker keeps journal coordinates stable when comparison data expires. */
export function readTurnChangesMarkers(rows: readonly unknown[], owner: string, sessionId: string): Map<string, TurnChangesSaveState> {
  const markers = new Map<string, TurnChangesSaveState>()
  for (const raw of rows) {
    if (typeof raw !== 'object' || raw === null) continue
    const row = raw as Record<string, unknown>
    if (row['version'] !== 1 || row['owner'] !== owner || row['sessionId'] !== sessionId
      || typeof row['turnId'] !== 'string' || row['turnId'] === ''
      || (row['state'] !== 'saved' && row['state'] !== 'write-failed')) continue
    markers.set(row['turnId'], row['state'])
  }
  return markers
}

async function readBytes(file: FileHandle, position: number, size: number): Promise<Buffer> {
  const data = Buffer.alloc(size)
  let offset = 0
  while (offset < data.length) {
    const { bytesRead } = await file.read(data, offset, data.length - offset, position + offset)
    if (bytesRead === 0) throw new Error('workspace-change record truncated')
    offset += bytesRead
  }
  return data
}

export function readTurnChangesDiff(raw: unknown, file: CodingTurnChangesSummary['files'][number]): CodingTurnChangesDiffResult {
  const diff = codingTurnChangesDiffResultAt(raw)
  if (diff.kind !== 'unavailable' && (diff.path !== file.path || diff.display !== file.display)) throw new Error('invalid workspace-change comparison')
  return diff
}

export class TurnChangesStore {
  private readonly base: string
  private readonly directory: string

  constructor(private readonly stateRoot: string, readonly owner: string) {
    this.base = join(stateRoot, 'turn-changes')
    this.directory = join(this.base, owner)
  }

  marker(sessionId: string, turnId: string, state: TurnChangesSaveState) {
    return { version: 1, owner: this.owner, sessionId, turnId, state }
  }

  async save(sessionId: string, turnId: string, record: TurnChangesRecord, publication?: TurnChangesPublication): Promise<TurnChangesPublicationResult | undefined> {
    const name = this.name(sessionId, turnId)
    const destination = join(this.directory, name)
    const pending = join(this.directory, '.pending-' + process.pid + '-' + randomUUID())
    const warn = (message: string) => publication?.warn?.(message)
    const announce = (state: TurnChangesSaveState): boolean => {
      try {
        publication?.announce?.(state)
        return true
      } catch {
        warn('workspace changes: failed to write the session marker')
        return false
      }
    }
    let staged = false
    try {
      this.prepare(true)
      const data = this.encode(sessionId, turnId, record)
      staged = true
      await writeFile(pending, data, { flag: 'wx', mode: 0o600, flush: true })
      // Hold the cross-process lock only for metadata operations. In particular
      // the lock waits synchronously, so nothing under it may await the event loop.
      const release = this.lock()
      try {
        if (publication?.isCurrent?.() === false) return undefined
        renameSync(pending, destination)
        staged = false
        if (!announce('saved')) {
          this.maintain(() => rmSync(destination, { force: true }), warn, 'remove an unannounced snapshot')
          return 'marker-failed'
        }
        this.maintain(() => this.prune(name, warn), warn, 'scan older turn snapshots for pruning')
        this.maintain(() => this.removeAbandonedWrites(warn), warn, 'remove abandoned turn snapshots')
        return 'saved'
      } finally {
        this.maintain(release, warn, 'release the turn snapshot lock')
      }
    } catch {
      if (publication?.isCurrent?.() === false) return undefined
      warn('workspace changes: failed to save a turn snapshot')
      return announce('write-failed') ? 'write-failed' : 'marker-failed'
    } finally {
      if (staged) await rm(pending, { force: true }).catch(() => warn('workspace changes: failed to remove a staged snapshot'))
    }
  }

  async readSummary(sessionId: string, turnId: string): Promise<CodingTurnChangesSummary | CodingTurnChangesUnavailable> {
    return this.read(sessionId, turnId, (_file, summary) => summary)
  }

  async readDiff(sessionId: string, turnId: string, index: number): Promise<CodingTurnChangesDiffResult | undefined> {
    return this.read<CodingTurnChangesDiffResult | undefined>(sessionId, turnId, async (file, summary, comparisons) => {
      const entry = summary.files[index]
      if (entry === undefined) return undefined
      if ('legacy' in comparisons) return readTurnChangesDiff(comparisons.legacy[index], entry)
      const { offset, size } = comparisons.ranges[index]!
      if (size === 0) return { kind: 'unavailable', reason: 'storage-limit' }
      return readTurnChangesDiff(JSON.parse((await readBytes(file, offset, size)).toString('utf8')), entry)
    })
  }

  private encode(sessionId: string, turnId: string, record: TurnChangesRecord): Buffer {
    const lengths = record.diffs.map(diff => diff?.length ?? 0)
    const index = Buffer.from(JSON.stringify({ owner: this.owner, sessionId, turnId, summary: record.summary, lengths }))
    const bytes = prefixBytes + index.length + lengths.reduce((total, length) => total + length, 0)
    if (index.length > MAX_INDEX_BYTES || bytes > MAX_RECORD_BYTES || lengths.length !== record.summary.files.length) {
      throw new Error('workspace-change record exceeds its budget')
    }
    const prefix = Buffer.alloc(prefixBytes)
    magic.copy(prefix)
    prefix.writeUInt32LE(index.length, magic.length)
    return Buffer.concat([prefix, index, ...record.diffs.filter(diff => diff !== undefined)], bytes)
  }

  private async readSummaryFrom<T>(file: FileHandle, size: number, sessionId: string, turnId: string,
    read: ReadSnapshot<T>): Promise<T> {
    if (size < prefixBytes) throw new Error('workspace-change record truncated')
    const prefix = await readBytes(file, 0, prefixBytes)
    const indexed = prefix.subarray(0, magic.length).equals(magic)
    const indexSize = indexed ? prefix.readUInt32LE(magic.length) : size
    if (indexed && (indexSize > MAX_INDEX_BYTES || prefixBytes + indexSize > size)) throw new Error('invalid workspace-change index')
    const index = await readBytes(file, indexed ? prefixBytes : 0, indexSize)
    const row = JSON.parse(index.toString('utf8')) as Record<string, unknown>
    if (row['owner'] !== this.owner || row['sessionId'] !== sessionId || row['turnId'] !== turnId) throw new Error('invalid workspace-change ownership')
    const summary = codingTurnChangesSummaryAt(row['summary'])
    const values = row[indexed ? 'lengths' : 'diffs']
    if (!Array.isArray(values) || values.length !== summary.files.length || values.length > summary.total) throw new Error('invalid workspace-change file count')

    // Previously saved records still open. The old layout needs a full parse,
    // but only the requested comparison is decoded and checked against its path.
    if (!indexed) {
      if (row['version'] !== 1) throw new Error('invalid workspace-change version')
      return read(file, summary, { legacy: values })
    }
    let offset = prefixBytes + indexSize
    const ranges = values.map((length: unknown) => {
      if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0 || length > size - offset) {
        throw new Error('invalid workspace-change comparison range')
      }
      const range = { offset, size: length }
      offset += length
      return range
    })
    if (offset !== size) throw new Error('invalid workspace-change record length')
    return read(file, summary, { ranges })
  }

  private async read<T>(sessionId: string, turnId: string, read: ReadSnapshot<T>): Promise<T | CodingTurnChangesUnavailable> {
    try {
      this.prepare(false)
      const path = join(this.directory, this.name(sessionId, turnId))
      const info = await lstat(path)
      if (!info.isFile() || info.nlink !== 1 || info.size > MAX_RECORD_BYTES) throw new Error('invalid workspace-change record')
      const file = await open(path, 'r')
      try {
        const stat = await file.stat()
        if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== info.ino || stat.dev !== info.dev || stat.size !== info.size) {
          throw new Error('workspace-change record moved')
        }
        return await this.readSummaryFrom<T>(file, stat.size, sessionId, turnId, read)
      } finally { await file.close() }
    } catch (error) {
      return { kind: 'unavailable', reason: missing(error) ? 'snapshot-missing' : 'snapshot-corrupt' }
    }
  }

  retainedTurns(sessionId: string, turnIds: Iterable<string>): ReadonlySet<string> {
    const retained = new Set<string>()
    try {
      this.prepare(false)
      const names = new Set(readdirSync(this.directory))
      for (const turnId of turnIds) {
        if (names.has(this.name(sessionId, turnId))) retained.add(turnId)
      }
    } catch { /* An absent or unreadable directory has no list entries. */ }
    return retained
  }

  removeSession(sessionId: string, warn: (message: string) => void = console.warn): void {
    try { this.prepare(false) } catch (error) { if (missing(error)) return; throw error }
    const prefix = hash(sessionId) + '-'
    const release = this.lock()
    try {
      for (const entry of this.entries()) {
        if (entry.name.startsWith(prefix)) {
          this.maintain(() => rmSync(join(this.directory, entry.name), { force: true }), warn, 'remove a session snapshot')
        }
      }
    } finally { release() }
  }

  private prune(latest: string, warn: (message: string) => void): void {
    const entries = this.entries().sort((left, right) => left.mtime - right.mtime || left.name.localeCompare(right.name))
    let total = entries.reduce((bytes, entry) => bytes + entry.size, 0)
    let count = entries.length
    for (const entry of entries) {
      if (count <= MAX_WORKSPACE_RECORDS && total <= MAX_WORKSPACE_BYTES) break
      if (entry.name === latest) continue
      const removed = this.maintain(() => rmSync(join(this.directory, entry.name), { force: true }), warn, 'prune an older turn snapshot')
      if (!removed) continue
      total -= entry.size
      count--
    }
  }

  private removeAbandonedWrites(warn: (message: string) => void): void {
    for (const entry of readdirSync(this.directory, { withFileTypes: true })) {
      const pending = temporaryName.exec(entry.name)
      if (pending === null || !entry.isFile()) continue
      const pid = Number(pending[1])
      if (pending[1] === undefined || (pid > 0 && pid <= 0x7fffffff && !processAlive(pid))) {
        this.maintain(() => rmSync(join(this.directory, entry.name), { force: true }), warn, 'remove an abandoned pending snapshot')
      }
    }
  }

  private maintain(operation: () => void, warn: (message: string) => void, description: string): boolean {
    try {
      operation()
      return true
    } catch {
      warn('workspace changes: failed to ' + description)
      return false
    }
  }

  private lock(): () => void {
    return acquireDirectoryLock(join(this.directory, '.write-lock'), Date.now() + 500, message => { throw new Error(message) })
  }

  private prepare(create: boolean): void {
    assertStateRootPath(this.stateRoot)
    for (const path of [this.base, this.directory]) {
      if (create && lstatSync(path, { throwIfNoEntry: false }) === undefined) mkdirSync(path, { recursive: true, mode: 0o700 })
      if (!lstatSync(path).isDirectory()) throw new Error('invalid workspace-change directory')
    }
  }

  private name(sessionId: string, turnId: string): string {
    return hash(sessionId) + '-' + hash(turnId) + '.json'
  }

  private entries() {
    return readdirSync(this.directory, { withFileTypes: true }).flatMap(entry => {
      if (!recordName.test(entry.name) || !entry.isFile()) return []
      const stat = lstatSync(join(this.directory, entry.name))
      return [{ name: entry.name, size: stat.size, mtime: stat.mtimeMs }]
    })
  }
}
