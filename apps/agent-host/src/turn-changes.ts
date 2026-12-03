/**
 * Per-turn workspace changes for the DSH changed-files card and review tab.
 *
 * The shape follows DSH's `workspace-changes` chain: a top-level turn records
 * its changed files and counts, the Session log gets one `workspace/changes`
 * event, and the summary plus per-file comparisons are served while the
 * Session lives. This implementation uses the Host's existing Git status
 * snapshots and whole-file captures instead of a private snapshot object store,
 * so it never asks Git to add files, apply filters, or write repository state.
 */
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { structuredPatch } from 'diff'
import type {
  CodingJournalRecord,
  CodingTurnChangesDiff,
  CodingTurnChangesFile,
  CodingTurnChangesHunk,
  CodingTurnChangesSummary,
} from '@agent-desktop/desktop-protocol'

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

interface TurnRecord {
  readonly summary: CodingTurnChangesSummary
  readonly sources: readonly { readonly before: TurnChangeCapture; readonly after: TurnChangeCapture }[]
}

const BINARY_PROBE_BYTES = 8_000
const MAX_FILES = 500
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
  if (path === '' || isAbsolute(path)) return undefined
  const segments = path.replaceAll('\\', '/').split('/')
  if (segments.some(segment => segment === '..')) return undefined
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
      if (canonical !== undefined && !inside(canonicalRoot, canonical)) return undefined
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

async function readCaptureText(capture: Extract<TurnChangeCapture, { kind: 'file' }>): Promise<string> {
  return readFile(capture.path, 'utf8')
}

/**
 * Records one Session's top-level turns. `start` captures the working-tree
 * content of paths already dirty before the turn; `finish` compares the turn's
 * baseline and end Git status snapshots and serves the resulting summary.
 */
export class TurnChangesRecorder {
  private readonly records = new Map<string, TurnRecord>()
  private readonly sequences = new Map<number, string>()
  private turnState: TurnState | undefined
  private scratch: Promise<string> | undefined
  private revisionValue = 0

  constructor(private readonly host: TurnChangesHost) {}

  get revision(): number {
    return this.revisionValue
  }

  /** Turn identities whose summaries are ready, for the journal projection. */
  get changedTurns(): ReadonlySet<string> {
    return new Set(this.records.keys())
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
  async finish(turnId: string, end: TurnChangesSnapshot | undefined): Promise<void> {
    const state = this.turnState
    this.turnState = undefined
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
    const listed: Array<{ file: CodingTurnChangesFile; before: TurnChangeCapture; after: TurnChangeCapture }> = []
    for (const key of keys) {
      const baselinePath = baseline.entries.has(key) ? this.originalPath(baseline, key) : undefined
      const endPath = end.entries.has(key) ? this.originalPath(end, key) : undefined
      const path = endPath ?? baselinePath
      if (path === undefined) continue
      const safe = safeRelative(path)
      if (safe === undefined) continue
      const before = baseline.entries.has(key)
        ? state.captures.get(key) ?? { kind: 'oversized' as const }
        : await this.beforeBlob(baseline, safe, directory)
      const after = await capturePath(resolve(root, safe), directory, MAX_FILE_BYTES, state.rootReal)
        .catch(() => ({ kind: 'oversized' as const }))
      if (after === undefined || sameCapture(before, after)) continue
      const file = await this.changedFile(root, path, before, after)
      if (file === undefined) continue
      listed.push({ file, before, after })
    }
    listed.sort((left, right) => left.file.display < right.file.display ? -1 : left.file.display > right.file.display ? 1 : 0)
    if (listed.length === 0 && !this.records.has(turnId)) return
    const totals = listed.reduce((sum, entry) => ({ added: sum.added + entry.file.added, deleted: sum.deleted + entry.file.deleted }),
      { added: 0, deleted: 0 })
    const kept = listed.slice(0, MAX_FILES)
    this.records.set(turnId, {
      summary: {
        // `state.turn` is the zero-based completed-turn offset; the card and
        // review title use the one-based turn number.
        turn: state.turn + 1,
        cwd: root,
        files: kept.map(entry => entry.file),
        total: listed.length,
        added: totals.added,
        deleted: totals.deleted,
      },
      sources: kept.map(entry => ({ before: entry.before, after: entry.after })),
    })
    this.revisionValue += 1
  }

  /** Remember the event sequence the journal assigned to each announced turn. */
  noteSequences(records: readonly CodingJournalRecord[]): void {
    for (const record of records) {
      if (record.event.type !== 'workspace/changes') continue
      const turnId = record.event.data['localTurnId']
      if (typeof turnId === 'string' && turnId !== '') this.sequences.set(record.event.seq, turnId)
    }
  }

  /** Announced turns in newest-first order, for the session-level review page. */
  list(): readonly { readonly seq: number; readonly summary: CodingTurnChangesSummary }[] {
    return [...this.sequences].flatMap(([seq, turnId]) => {
      const record = this.records.get(turnId)
      return record === undefined ? [] : [{ seq, summary: record.summary }]
    }).sort((left, right) => right.summary.turn - left.summary.turn || right.seq - left.seq)
  }

  summary(seq: number): CodingTurnChangesSummary | undefined {
    const turnId = this.sequences.get(seq)
    return turnId === undefined ? undefined : this.records.get(turnId)?.summary
  }

  async diff(seq: number, index: number): Promise<CodingTurnChangesDiff | undefined> {
    const turnId = this.sequences.get(seq)
    const record = turnId === undefined ? undefined : this.records.get(turnId)
    const file = record?.summary.files[index]
    const sources = record?.sources[index]
    if (file === undefined || sources === undefined) return undefined
    if (sources.before.kind === 'oversized' || sources.after.kind === 'oversized') {
      return { kind: 'oversized', path: file.path, display: file.display }
    }
    if ((sources.before.kind === 'file' && sources.before.binary) || (sources.after.kind === 'file' && sources.after.binary)) {
      return { kind: 'binary', path: file.path, display: file.display }
    }
    const before = sources.before.kind === 'file' ? await readCaptureText(sources.before) : null
    const after = sources.after.kind === 'file' ? await readCaptureText(sources.after) : null
    const comparison = compareTurnChanges(before, after)
    return { kind: 'text', path: file.path, display: file.display, before: before !== null, after: after !== null,
      hunks: comparison.hunks, coarse: comparison.coarse }
  }

  async dispose(): Promise<void> {
    this.turnState = undefined
    this.records.clear()
    this.sequences.clear()
    if (this.scratch !== undefined) {
      await rm(await this.scratch, { recursive: true, force: true }).catch(() => undefined)
      this.scratch = undefined
    }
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

  private async changedFile(root: string, path: string, before: TurnChangeCapture, after: TurnChangeCapture): Promise<CodingTurnChangesFile | undefined> {
    const display = toPosix(inside(root, resolve(root, path)) ? relative(root, resolve(root, path)) : path)
    if (before.kind === 'oversized' || after.kind === 'oversized') {
      return { path, display, added: 0, deleted: 0, oversized: true }
    }
    if ((before.kind === 'file' && before.binary) || (after.kind === 'file' && after.binary)) {
      return { path, display, added: 0, deleted: 0, binary: true }
    }
    const beforeText = before.kind === 'file' ? await readCaptureText(before) : null
    const afterText = after.kind === 'file' ? await readCaptureText(after) : null
    const comparison = compareTurnChanges(beforeText, afterText)
    if (comparison.hunks.length === 0) return undefined
    return { path, display, added: comparison.added, deleted: comparison.deleted }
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
