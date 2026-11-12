/**
 * Partly ported from DSH (deepseek-harness), MIT-licensed.
 * sourceCommit: fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159
 * sourcePath: packages/client/ui-primitives/src/DiffBlock.tsx
 * targetPath: apps/desktop/renderer/src/components/diff/diff-rows.ts
 * Copyright (c) 2026 DeepSeek. Full license: THIRD_PARTY_NOTICES.md.
 * Local changes: `structuredPatch` recomputation is removed. Batch 1 renders the
 * Host's frozen unified diff verbatim (no disk reads, no before/after stitching);
 * only the head/tail fold arithmetic, gap rows, totals and copy text are ported.
 */

/** Output lines shown before the height cap collapses the middle. */
export const DEFAULT_DIFF_MAX_LINES = 16

export type DiffRowKind = 'path' | 'hunk' | 'meta' | 'add' | 'del' | 'context' | 'gap'

export interface DiffRow {
  readonly kind: DiffRowKind
  /** The frozen diff line, verbatim — including its `+`/`-`/space marker. */
  readonly text: string
}

export interface ParsedDiff {
  readonly rows: readonly DiffRow[]
  readonly trailingNewline: boolean
}

export interface FoldedRows {
  readonly head: readonly DiffRow[]
  readonly tail: readonly DiffRow[]
  readonly hidden: number
}

function kindOf(line: string): DiffRowKind {
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('--- ') || line.startsWith('+++ ')) return 'path'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  if (line.startsWith(' ')) return 'context'
  if (line.startsWith('\\')) return 'meta'
  return 'meta'
}

/**
 * Parse the frozen unified diff without changing a single byte. A `⋯` gap row
 * separates consecutive hunks; it is display-only and dropped by `rowsToFrozenText`.
 */
export function parseFrozenDiff(text: string): ParsedDiff {
  if (text === '') return { rows: [], trailingNewline: false }
  const trailingNewline = text.endsWith('\n')
  const lines = text.split('\n')
  if (trailingNewline) lines.pop()
  const rows: DiffRow[] = []
  let sawHunkBody = false
  for (const line of lines) {
    const kind = kindOf(line)
    if (kind === 'hunk') {
      if (sawHunkBody) rows.push({ kind: 'gap', text: '⋯' })
      sawHunkBody = false
    } else if (kind === 'add' || kind === 'del' || kind === 'context') {
      sawHunkBody = true
    }
    rows.push({ kind, text: line })
  }
  return { rows, trailingNewline }
}

/** Restore exactly the frozen text (folded rows included; gap rows excluded). */
export function rowsToFrozenText(parsed: ParsedDiff): string {
  const body = parsed.rows
    .filter((row) => row.kind !== 'gap')
    .map((row) => row.text)
    .join('\n')
  return parsed.trailingNewline ? `${body}\n` : body
}

/** Same head/tail split arithmetic as the source component. */
export function foldRows(
  rows: readonly DiffRow[],
  maxLines = DEFAULT_DIFF_MAX_LINES,
  expanded = false,
): FoldedRows {
  const hidden = rows.length - maxLines
  const capped = hidden > 0 && !expanded
  const headLines = Math.ceil(maxLines / 2)
  const tailLines = maxLines - headLines
  return {
    head: capped ? rows.slice(0, headLines) : rows,
    tail: capped ? rows.slice(rows.length - tailLines) : [],
    hidden,
  }
}

/** Count displayed additions and deletions of the frozen diff. */
export function diffTotals(rows: readonly DiffRow[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const row of rows) {
    if (row.kind === 'add') added += 1
    if (row.kind === 'del') removed += 1
  }
  return { added, removed }
}

/** Longest frozen line; the diff surface keeps it on one line and scrolls horizontally. */
export function longestLineLength(rows: readonly DiffRow[]): number {
  let longest = 0
  for (const row of rows) longest = Math.max(longest, row.text.length)
  return longest
}
