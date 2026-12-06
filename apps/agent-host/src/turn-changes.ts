/**
 * Per-turn workspace changes for the DSH changed-files card and review tab.
 *
 * The shape follows DSH's `workspace-changes` chain: a top-level turn records
 * its changed files and counts, the Session log gets one `workspace/changes`
 * event, and the summary plus comparisons use the Host's existing Git status
 * snapshots. The capture never asks Git to write repository state.
 */
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { diffLines, structuredPatch } from 'diff'
import {
  MAX_PATH_CHARS,
  type CodingTurnChangesDiffResult,
  type CodingTurnChangesSummaryResult,
  type CodingTurnChangesUnavailable,
  type CodingJournalRecord,
  type CodingTurnChangesDiff,
  type CodingTurnChangesFile,
  type CodingTurnChangesHunk,
  type CodingTurnChangesEntry,
  type CodingTurnChangesList,
} from '@mcustudio/desktop-protocol'
import { protectedWorkspaceName } from '@mcustudio/workspace-fs'
import { MAX_TURN_CHANGES_DIFF_BYTES, MAX_TURN_CHANGES_SUMMARY_BYTES, readTurnChangesDiff,
  type TurnChangesRecord, type TurnChangesSaveState, type TurnChangesStore } from './turn-changes-store.js'

/** One side of a changed file as captured for the turn. */
export type TurnChangeCapture =
  | { readonly kind: 'absent' }
  | { readonly kind: 'oversized' }
  | { readonly kind: 'file'; readonly path: string; readonly binary: boolean }

/** The subset of the Host's Git snapshot this recorder needs. */
export interface TurnChangesSnapshot {
  readonly state: 'available' | 'not-repository' | 'unavailable' | 'failed'
  readonly entries: ReadonlyMap<string, string>
  /** Original spelling by normalized entry key, for case-preserving reads on Windows. */
  readonly names?: ReadonlyMap<string, string>
  readonly head?: string
  readonly prefix?: string
  readonly truncated: boolean
  readonly indexTruncated: boolean
  readonly message?: string
}

export interface TurnChangesHost {
  /** Read `rev:path` as a blob without applying filters, or undefined when it is absent. */
  readBlob(rev: string, path: string, prefix: string | undefined): Promise<Buffer | undefined>
  warn(message: string): void
}

interface TurnState {
  readonly turnId: string
  readonly turn: number
  readonly cwd: string
  /** Symlink-resolved workspace root; content outside it is never captured. */
  readonly rootReal: string
  readonly baseline: TurnChangesSnapshot
  readonly captures: Map<string, TurnChangeCapture>
}

interface TurnChangesPublication {
  isCurrent(): boolean
  announce(result: TurnChangesSaveState): void
}

const BINARY_PROBE_BYTES = 8_000
const MAX_FILES = 500
const MAX_LIST_BYTES = 6 * 1024 * 1024
const MIN_DIFF_BYTES = Buffer.byteLength(JSON.stringify({ kind: 'binary', path: '', display: '' }))
/** A turn touching more candidates records nothing rather than scanning the tree indefinitely. */
const MAX_CANDIDATE_FILES = 2_000
const MAX_FILE_BYTES = 2 * 1024 * 1024
/** One comparison may run before falling back to a whole-file replacement. */
const DIFF_TIMEOUT_MS = 100
const CONTEXT_LINES = 3

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
}

function safeRelative(path: string): string | undefined {
  if (path === '' || path.length > MAX_PATH_CHARS || path.includes('\0') || isAbsolute(path)) return undefined
  const segments = path.replaceAll('\\', '/').split('/')
  if (segments.some(segment => segment === '..' || protectedWorkspaceName(segment))) return undefined
  return path
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function toPosix(path: string): string {
  return path.replaceAll('\\', '/')
}

/** Store the current content of one path; directories and non-files are not captured. */
export async function capturePath(absolute: string, directory: string, maxBytes = MAX_FILE_BYTES, root?: string): Promise<TurnChangeCapture | undefined> {
  let handle
  try {
    // A symlink may point outside the workspace; the turn summary only carries
    // files whose own path and canonical target stay inside the workspace.
    if ((await lstat(absolute)).isSymbolicLink()) return undefined
    if (root !== undefined) {
      const canonicalRoot = await realpath(root).catch(() => root)
      const canonical = await realpath(absolute).catch(() => undefined)
      if (canonical !== undefined && (!inside(canonicalRoot, canonical)
        || safeRelative(relative(canonicalRoot, canonical)) === undefined)) return undefined
    }
    handle = await open(absolute, 'r')
  } catch (error) {
    if (!isMissing(error)) throw error
    return { kind: 'absent' }
  }
  let bytes: Buffer
  try {
    if (!(await handle.stat()).isFile()) return undefined
    const buffer = Buffer.allocUnsafe(maxBytes + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (bytesRead === 0) break
      length += bytesRead
    }
    if (length > maxBytes) return { kind: 'oversized' }
    bytes = buffer.subarray(0, length)
  } finally {
    await handle.close()
  }
  return storeBytes(bytes, directory)
}

/** Store known bytes as a content-addressed capture. */
async function storeBytes(bytes: Buffer, directory: string): Promise<TurnChangeCapture> {
  const file = join(directory, createHash('sha1').update(bytes).digest('hex'))
  await mkdir(directory, { recursive: true })
  await writeFile(file, bytes, { flag: 'wx' }).catch((error: unknown) => {
    if ((error as { code?: unknown }).code !== 'EEXIST') throw error
  })
  return { kind: 'file', path: file, binary: bytes.subarray(0, BINARY_PROBE_BYTES).includes(0) }
}

function sameCapture(a: TurnChangeCapture, b: TurnChangeCapture): boolean {
  if (a.kind === 'absent' || b.kind === 'absent') return a.kind === b.kind
  // Two uncaptured sides cannot prove a change; listing every large dirty
  // file on every turn would be worse than omitting an unverified comparison.
  if (a.kind === 'oversized' || b.kind === 'oversized') return a.kind === b.kind
  return a.path === b.path
}

function terminated(text: string): string {
  return text === '' || text.endsWith('\n') ? text : `${text}\n`
}

function lines(text: string): string[] {
  return text === '' ? [] : text.slice(0, -1).split('\n')
}

/** Compare two texts line by line; a timeout degrades to a whole-file replacement. */
export function compareTurnChanges(before: string | null, after: string | null, timeoutMs = DIFF_TIMEOUT_MS): {
  readonly hunks: readonly CodingTurnChangesHunk[]
  readonly coarse: boolean
  readonly added: number
  readonly deleted: number
} {
  const oldText = terminated(before ?? '')
  const newText = terminated(after ?? '')
  const patch = structuredPatch('', '', oldText, newText, undefined, undefined, { context: CONTEXT_LINES, timeout: timeoutMs })
  let hunks: CodingTurnChangesHunk[]
  let coarse = false
  if (patch === undefined) {
    coarse = true
    const oldLines = lines(oldText)
    const newLines = lines(newText)
    hunks = [{ oldStart: 1, oldLines: oldLines.length, newStart: 1, newLines: newLines.length,
      lines: [...oldLines.map(line => `-${line}`), ...newLines.map(line => `+${line}`)] }]
  } else {
    hunks = patch.hunks.map(({ oldStart, oldLines, newStart, newLines, lines: body }) =>
      ({ oldStart, oldLines, newStart, newLines, lines: body }))
  }
  let added = 0
  let deleted = 0
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) added += 1
      else if (line.startsWith('-')) deleted += 1
    }
  }
  return { hunks, coarse, added, deleted }
}

function countTurnChanges(before: string | null, after: string | null): { added: number; deleted: number } {
  const oldText = terminated(before ?? '')
  const newText = terminated(after ?? '')
  const changes = diffLines(oldText, newText, { timeout: DIFF_TIMEOUT_MS })
  if (changes === undefined) return { added: lines(newText).length, deleted: lines(oldText).length }
  let added = 0, deleted = 0
  for (const change of changes) {
    if (change.added) added += change.count
    else if (change.removed) deleted += change.count
  }
  return { added, deleted }
}

function encodeDiff(diff: CodingTurnChangesDiff, bytesAvailable: number): Buffer | undefined {
  if (diff.kind === 'text') {
    // JSON needs at least one byte per UTF-16 code unit plus the quotes.
    // Reject certainly oversized hunks before building the serialized record.
    let minimumBytes = 0
    for (const hunk of diff.hunks) {
      for (const line of hunk.lines) {
        minimumBytes += line.length + 2
        if (minimumBytes > bytesAvailable) return undefined
      }
    }
  }
  const data = Buffer.from(JSON.stringify(diff))
  return data.length <= bytesAvailable ? data : undefined
}

async function readCaptureText(capture: Extract<TurnChangeCapture, { kind: 'file' }>): Promise<string> {
  return readFile(capture.path, 'utf8')
}

/**
 * Records one Session's top-level turns. `start` captures the working-tree
 * content of paths already dirty before the turn; `finish` compares the turn's
 * baseline and end Git status snapshots and serves the resulting summary.
 */
export class TurnChangesRecorder {
  private readonly liveRecords = new Map<string, TurnChangesRecord>()
  private markers = new Map<string, TurnChangesSaveState>()
  private changedTurnIds = new Set<string>()
  private markerFailure: string | undefined
  private readonly sequences = new Map<number, string>()
  private turnState: TurnState | undefined
  private scratch: Promise<string> | undefined
  private revisionValue = 0

  constructor(private readonly host: TurnChangesHost, private readonly persistence?: {
    readonly store: TurnChangesStore; readonly sessionId: string
  }) {}

  get revision(): number {
    return this.revisionValue
  }

  /** Announced turn identities, including those whose snapshots aged out. */
  get changedTurns(): ReadonlySet<string> {
    return this.changedTurnIds
  }

  get markerFailedTurnId(): string | undefined {
    return this.markerFailure
  }

  restoreMarkers(markers: Map<string, TurnChangesSaveState>): void {
    this.markers = markers
    this.changedTurnIds = new Set(markers.keys())
    this.sequences.clear()
    this.revisionValue += 1
  }

  /** Capture the files already dirty at the turn's start. */
  async start(turnId: string, turn: number, cwd: string, baseline: TurnChangesSnapshot): Promise<void> {
    const rootReal = await realpath(cwd).catch(() => cwd)
    this.turnState = { turnId, turn, cwd, rootReal, baseline, captures: new Map() }
    if (baseline.state !== 'available' || baseline.truncated || baseline.indexTruncated) return
    const directory = join(await this.scratchDir(), 'captures')
    const entries = [...baseline.entries.keys()].slice(0, MAX_CANDIDATE_FILES)
    // Capture in small batches; a large dirty tree should not open hundreds of
    // descriptors at once. A failed capture stays oversized and cannot be
    // compared, rather than silently pretending the file was unchanged.
    for (let offset = 0; offset < entries.length; offset += 16) {
      const batch = entries.slice(offset, offset + 16)
      await Promise.all(batch.map(async key => {
        const state = this.turnState
        if (state === undefined || state.turnId !== turnId) return
        const path = this.originalPath(baseline, key)
        const safe = safeRelative(path)
        if (safe === undefined) return
        try {
          const capture = await capturePath(resolve(cwd, safe), directory, MAX_FILE_BYTES, rootReal)
          if (capture === undefined) state.captures.set(key, { kind: 'oversized' })
          else state.captures.set(key, capture)
        } catch {
          state.captures.set(key, { kind: 'oversized' })
        }
      }))
    }
  }

  /**
   * Compare the open turn's baseline and end snapshots.
   * @returns after the summary is ready; a turn with no usable snapshots records nothing.
   */
  async finish(turnId: string, end: TurnChangesSnapshot | undefined, publication?: TurnChangesPublication): Promise<void> {
    const state = this.turnState
    this.turnState = undefined
    const record = await this.finishCapture(end, state).finally(() => this.disposeScratch())
    if (record === undefined || this.markers.has(turnId) || publication?.isCurrent() === false) return
    let result: TurnChangesSaveState | 'marker-failed' | undefined = 'saved'
    if (this.persistence === undefined) {
      publication?.announce('saved')
      this.liveRecords.set(turnId, record)
    } else {
      result = await this.persistence.store.save(this.persistence.sessionId, turnId, record, {
        isCurrent: () => !this.markers.has(turnId) && publication?.isCurrent() !== false,
        announce: state => publication?.announce(state),
        warn: message => this.host.warn(message),
      })
    }
    if (result === undefined || publication?.isCurrent() === false) return
    if (result === 'marker-failed') {
      // A transient notice must not shift the journal coordinates generated from the Pi log.
      this.markerFailure = turnId
      return
    }
    this.markerFailure = undefined
    this.markers.set(turnId, result)
    this.changedTurnIds.add(turnId)
    this.revisionValue += 1
  }

  private async finishCapture(end: TurnChangesSnapshot | undefined, state: TurnState | undefined): Promise<TurnChangesRecord | undefined> {
    if (state === undefined || end === undefined) return
    const { baseline } = state
    if (baseline.state !== 'available' || end.state !== 'available') return
    if (baseline.truncated || baseline.indexTruncated || end.truncated || end.indexTruncated) return
    // A commit changes what the paths mean; a status-only comparison cannot
    // reconstruct it. Record nothing rather than claim a partial list is complete.
    if ((baseline.head ?? null) !== (end.head ?? null)) return
    const root = state.cwd
    const directory = join(await this.scratchDir(), 'captures')
    const keys = [...new Set([...baseline.entries.keys(), ...end.entries.keys()])]
    if (keys.length > MAX_CANDIDATE_FILES) return
    const candidates = keys.flatMap(key => {
      const path = safeRelative(this.originalPath(end.entries.has(key) ? end : baseline, key))
      if (path === undefined) return []
      const absolute = resolve(root, path)
      return inside(root, absolute) ? [{ key, path, absolute, display: toPosix(relative(root, absolute)) }] : []
    }).sort((left, right) => left.display < right.display ? -1 : left.display > right.display ? 1 : 0)
    const files: CodingTurnChangesFile[] = []
    const diffs: (Buffer | undefined)[] = []
    let total = 0, added = 0, deleted = 0, summaryBytes = 0, diffBytes = 0
    for (const { key, path, absolute, display } of candidates) {
      const before = baseline.entries.has(key)
        ? state.captures.get(key) ?? { kind: 'oversized' as const }
        : await this.beforeBlob(baseline, path, directory)
      const after = await capturePath(absolute, directory, MAX_FILE_BYTES, state.rootReal)
        .catch(() => ({ kind: 'oversized' as const }))
      if (after === undefined || sameCapture(before, after)) continue
      const listFile = files.length < MAX_FILES && summaryBytes < MAX_TURN_CHANGES_SUMMARY_BYTES
      const remainingDiffBytes = MAX_TURN_CHANGES_DIFF_BYTES - diffBytes
      const includeDiff = listFile && remainingDiffBytes >= MIN_DIFF_BYTES + Buffer.byteLength(path) + Buffer.byteLength(display)
      const change = await this.changedFile(path, display, before, after, includeDiff)
      if (change === undefined) continue
      const { file, diff } = change
      total += 1
      added += file.added
      deleted += file.deleted
      if (!listFile) continue
      const bytes = Buffer.byteLength(JSON.stringify(file)) + 1
      if (summaryBytes + bytes > MAX_TURN_CHANGES_SUMMARY_BYTES) continue
      files.push(file)
      summaryBytes += bytes
      const stored = diff === undefined ? undefined : encodeDiff(diff, remainingDiffBytes)
      diffs.push(stored)
      diffBytes += stored?.length ?? 0
    }
    return total === 0 ? undefined : { summary: { turn: state.turn + 1, cwd: root, files, total, added, deleted }, diffs }
  }

  /** Remember the event sequence the journal assigned to each announced turn. */
  noteSequences(records: readonly CodingJournalRecord[], replace = false): void {
    if (replace) this.sequences.clear()
    for (const record of records) {
      if (record.event.type !== 'workspace/changes') continue
      const turnId = record.event.data['localTurnId']
      if (typeof turnId === 'string' && turnId !== '') this.sequences.set(record.event.seq, turnId)
    }
  }

  /** Announced turns in newest-first order, for the session-level review page. */
  async list(): Promise<CodingTurnChangesList> {
    const entries: CodingTurnChangesEntry[] = []
    const retained = this.persistence?.store.retainedTurns(this.persistence.sessionId, this.sequences.values())
    let hasUnavailable = false
    let truncated = false
    let bytes = 0
    for (const [seq, turnId] of [...this.sequences].sort(([left], [right]) => right - left)) {
      if (retained !== undefined && !retained.has(turnId)) {
        hasUnavailable = true
        continue
      }
      if (truncated) continue
      const summary = await this.summaryForTurn(turnId)
      if (summary === undefined || 'kind' in summary) {
        hasUnavailable = true
        continue
      }
      const entry = { seq, summary }
      bytes += Buffer.byteLength(JSON.stringify(entry)) + 1
      truncated = bytes > MAX_LIST_BYTES
      if (!truncated) entries.push(entry)
    }
    return { entries, hasUnavailable, truncated }
  }

  async summary(seq: number): Promise<CodingTurnChangesSummaryResult | undefined> {
    return this.summaryForTurn(this.sequences.get(seq))
  }

  private async summaryForTurn(turnId: string | undefined): Promise<CodingTurnChangesSummaryResult | undefined> {
    const turn = this.readableTurn(turnId)
    if (turn === undefined || typeof turn !== 'string') return turn
    return this.persistence === undefined
      ? this.liveRecords.get(turn)?.summary
      : this.persistence.store.readSummary(this.persistence.sessionId, turn)
  }

  async diff(seq: number, index: number): Promise<CodingTurnChangesDiffResult | undefined> {
    const turn = this.readableTurn(this.sequences.get(seq))
    if (turn === undefined || typeof turn !== 'string') return turn
    if (this.persistence !== undefined) return this.persistence.store.readDiff(this.persistence.sessionId, turn, index)
    const record = this.liveRecords.get(turn)
    const file = record?.summary.files[index]
    if (file === undefined) return undefined
    const bytes = record?.diffs[index]
    return bytes === undefined
      ? { kind: 'unavailable', reason: 'storage-limit' }
      : readTurnChangesDiff(JSON.parse(bytes.toString('utf8')), file)
  }

  private readableTurn(turnId: string | undefined): string | CodingTurnChangesUnavailable | undefined {
    const state = turnId === undefined ? undefined : this.markers.get(turnId)
    if (state === undefined) return undefined
    return state === 'write-failed' ? { kind: 'unavailable', reason: state } : turnId
  }

  async dispose(): Promise<void> {
    this.turnState = undefined
    this.liveRecords.clear()
    this.markers.clear()
    this.changedTurnIds.clear()
    this.markerFailure = undefined
    this.sequences.clear()
    await this.disposeScratch()
  }

  private async disposeScratch(): Promise<void> {
    const scratch = this.scratch
    this.scratch = undefined
    if (scratch !== undefined) await scratch.then(path => rm(path, { recursive: true, force: true })).catch(() => undefined)
  }

  private originalPath(snapshot: TurnChangesSnapshot, key: string): string {
    return snapshot.names?.get(key) ?? key
  }

  private async beforeBlob(snapshot: TurnChangesSnapshot, path: string, directory: string): Promise<TurnChangeCapture> {
    if (snapshot.head === undefined) return { kind: 'absent' }
    try {
      const bytes = await this.host.readBlob(snapshot.head, path, snapshot.prefix)
      return bytes === undefined ? { kind: 'absent' } : storeBytes(bytes, directory)
    } catch {
      return { kind: 'oversized' }
    }
  }

  private async changedFile(path: string, display: string, before: TurnChangeCapture, after: TurnChangeCapture,
    includeDiff: boolean): Promise<{ file: CodingTurnChangesFile; diff?: CodingTurnChangesDiff } | undefined> {
    const kind = before.kind === 'oversized' || after.kind === 'oversized' ? 'oversized'
      : (before.kind === 'file' && before.binary) || (after.kind === 'file' && after.binary) ? 'binary' : undefined
    if (kind !== undefined) {
      return { file: { path, display, added: 0, deleted: 0, [kind]: true },
        ...(includeDiff ? { diff: { kind, path, display } } : {}) }
    }
    const beforeText = before.kind === 'file' ? await readCaptureText(before) : null
    const afterText = after.kind === 'file' ? await readCaptureText(after) : null
    const comparison = includeDiff ? compareTurnChanges(beforeText, afterText) : countTurnChanges(beforeText, afterText)
    if (comparison.added === 0 && comparison.deleted === 0 && beforeText !== null && afterText !== null) return undefined
    return {
      file: { path, display, added: comparison.added, deleted: comparison.deleted },
      ...('hunks' in comparison ? { diff: { kind: 'text', path, display, before: beforeText !== null,
        after: afterText !== null, hunks: comparison.hunks, coarse: comparison.coarse } } : {}),
    }
  }

  private scratchDir(): Promise<string> {
    this.scratch ??= mkdtemp(join(tmpdir(), 'mcu-turn-changes-')).then(async directory => {
      // Keep the path canonical for display and outside comparisons, matching
      // the home and workspace roots as the recorder reports them.
      try { return await realpath(directory) } catch { return directory }
    })
    return this.scratch
  }
}
