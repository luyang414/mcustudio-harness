import { arrayAt, boolAt, child, enumAt, fail, intAt, pathAt, recordAt, stringAt } from './validation.js'

/** One file changed during a top-level turn, with counts from the Host's comparison. */
export interface CodingTurnChangesFile {
  readonly path: string
  readonly display: string
  readonly added: number
  readonly deleted: number
  readonly binary?: boolean
  readonly oversized?: boolean
}

/** The per-turn changed-file summary served for one `workspace/changes` event. */
export interface CodingTurnChangesSummary {
  readonly turn: number
  readonly cwd: string
  readonly files: readonly CodingTurnChangesFile[]
  readonly total: number
  readonly added: number
  readonly deleted: number
}

/** One announced turn and its summary, for the session-level review page. */
export interface CodingTurnChangesEntry {
  readonly seq: number
  readonly summary: CodingTurnChangesSummary
}

export interface CodingTurnChangesList {
  readonly entries: readonly CodingTurnChangesEntry[]
  readonly hasUnavailable: boolean
  readonly truncated: boolean
}

/** One unified-diff hunk with the old and new line coordinates. */
export interface CodingTurnChangesHunk {
  readonly oldStart: number
  readonly oldLines: number
  readonly newStart: number
  readonly newLines: number
  readonly lines: readonly string[]
}

/** One listed file's turn-start and turn-end comparison. */
export type CodingTurnChangesDiff =
  | {
    readonly kind: 'text'
    readonly path: string
    readonly display: string
    readonly before: boolean
    readonly after: boolean
    readonly hunks: readonly CodingTurnChangesHunk[]
    readonly coarse: boolean
  }
  | { readonly kind: 'binary' | 'oversized'; readonly path: string; readonly display: string }

export interface CodingTurnChangesUnavailable {
  readonly kind: 'unavailable'
  readonly reason: 'snapshot-missing' | 'snapshot-corrupt' | 'write-failed' | 'storage-limit'
}

export type CodingTurnChangesSummaryResult = CodingTurnChangesSummary | CodingTurnChangesUnavailable
export type CodingTurnChangesDiffResult = CodingTurnChangesDiff | CodingTurnChangesUnavailable

function countAt(value: unknown, path: string): number {
  return intAt(value, path, { min: 0 })
}

export function codingTurnChangesFileAt(value: unknown, path: string): CodingTurnChangesFile {
  const row = recordAt(value, path)
  return {
    path: pathAt(row['path'], child(path, 'path')),
    display: pathAt(row['display'], child(path, 'display')),
    added: countAt(row['added'], child(path, 'added')),
    deleted: countAt(row['deleted'], child(path, 'deleted')),
    ...(row['binary'] === undefined ? {} : { binary: boolAt(row['binary'], child(path, 'binary')) }),
    ...(row['oversized'] === undefined ? {} : { oversized: boolAt(row['oversized'], child(path, 'oversized')) }),
  }
}

export function codingTurnChangesSummaryAt(value: unknown, path = 'result'): CodingTurnChangesSummary {
  const row = recordAt(value, path)
  return {
    turn: intAt(row['turn'], child(path, 'turn'), { min: 1 }),
    cwd: stringAt(row['cwd'], child(path, 'cwd'), { min: 1, max: 32 * 1024 }),
    files: arrayAt(row['files'], child(path, 'files'), (entry, at) => codingTurnChangesFileAt(entry, at)),
    total: countAt(row['total'], child(path, 'total')),
    added: countAt(row['added'], child(path, 'added')),
    deleted: countAt(row['deleted'], child(path, 'deleted')),
  }
}

function hunkAt(value: unknown, path: string): CodingTurnChangesHunk {
  const row = recordAt(value, path)
  const lines = arrayAt(row['lines'], child(path, 'lines'), (line, at) => {
    if (typeof line !== 'string' || !/^[+ -]/u.test(line)) fail(at, 'expected a unified-diff line')
    return line
  })
  return {
    oldStart: countAt(row['oldStart'], child(path, 'oldStart')),
    oldLines: countAt(row['oldLines'], child(path, 'oldLines')),
    newStart: countAt(row['newStart'], child(path, 'newStart')),
    newLines: countAt(row['newLines'], child(path, 'newLines')),
    lines,
  }
}

export function codingTurnChangesEntryAt(value: unknown, path: string): CodingTurnChangesEntry {
  const row = recordAt(value, path)
  return { seq: countAt(row['seq'], child(path, 'seq')), summary: codingTurnChangesSummaryAt(row['summary'], child(path, 'summary')) }
}

export function codingTurnChangesListAt(value: unknown, path = 'result'): CodingTurnChangesList {
  const row = recordAt(value, path)
  return {
    entries: arrayAt(row['entries'], child(path, 'entries'), codingTurnChangesEntryAt),
    hasUnavailable: boolAt(row['hasUnavailable'], child(path, 'hasUnavailable')),
    truncated: boolAt(row['truncated'], child(path, 'truncated')),
  }
}

export function codingTurnChangesDiffAt(value: unknown, path = 'result'): CodingTurnChangesDiff {
  const row = recordAt(value, path)
  const kind = enumAt(row['kind'], child(path, 'kind'), ['text', 'binary', 'oversized'] as const)
  const common = { path: pathAt(row['path'], child(path, 'path')), display: pathAt(row['display'], child(path, 'display')) }
  if (kind !== 'text') return { kind, ...common }
  return {
    kind,
    ...common,
    before: boolAt(row['before'], child(path, 'before')),
    after: boolAt(row['after'], child(path, 'after')),
    hunks: arrayAt(row['hunks'], child(path, 'hunks'), (entry, at) => hunkAt(entry, at)),
    coarse: boolAt(row['coarse'], child(path, 'coarse')),
  }
}

function unavailableAt(row: Record<string, unknown>, path: string): CodingTurnChangesUnavailable {
  return { kind: 'unavailable', reason: enumAt(row['reason'], child(path, 'reason'),
    ['snapshot-missing', 'snapshot-corrupt', 'write-failed', 'storage-limit'] as const) }
}

export function codingTurnChangesSummaryResultAt(value: unknown, path = 'result'): CodingTurnChangesSummaryResult {
  const row = recordAt(value, path)
  return row['kind'] === 'unavailable' ? unavailableAt(row, path) : codingTurnChangesSummaryAt(value, path)
}

export function codingTurnChangesDiffResultAt(value: unknown, path = 'result'): CodingTurnChangesDiffResult {
  const row = recordAt(value, path)
  return row['kind'] === 'unavailable' ? unavailableAt(row, path) : codingTurnChangesDiffAt(value, path)
}
