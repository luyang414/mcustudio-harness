import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DIFF_MAX_LINES,
  diffTotals,
  foldRows,
  longestLineLength,
  parseFrozenDiff,
  rowsToFrozenText,
} from '../diff-rows'

const DIFF = [
  '--- a/src/main.c',
  '+++ b/src/main.c',
  '@@ -1,3 +1,3 @@',
  ' void setup() {',
  '-  delay(100);',
  '+  delay_ms(100);',
  ' }',
  '',
].join('\n')

describe('frozen unified diff parsing (no recomputation)', () => {
  it.each([
    ['with trailing newline', `${DIFF}\n`],
    ['without trailing newline', DIFF],
    ['empty diff', ''],
    ['long line', `--- a/x\n+++ b/x\n@@ -1 +1 @@\n-${'a'.repeat(400)}\n+${'b'.repeat(400)}\n`],
    ['no-newline marker', '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n\\ No newline at end of file\n'],
    ['CRLF line endings', '--- a/x\r\n+++ b/x\r\n@@ -1 +1 @@\r\n-old\r\n+new\r\n'],
  ])('round-trips the exact frozen bytes: %s', (_name, text) => {
    expect(rowsToFrozenText(parseFrozenDiff(text))).toBe(text)
  })

  it('classifies rows and inserts a gap between distant hunks', () => {
    const parsed = parseFrozenDiff(DIFF)
    expect(parsed.rows.map((row) => row.kind)).toEqual([
      'path', 'path', 'hunk', 'context', 'del', 'add', 'context',
    ])
    const twoHunks = [
      '--- a/x', '+++ b/x', '@@ -1 +1 @@', '-a', '+b',
      '@@ -8 +8 @@', '-c', '+d', '',
    ].join('\n')
    expect(parseFrozenDiff(twoHunks).rows.map((row) => row.kind)).toContain('gap')
    expect(rowsToFrozenText(parseFrozenDiff(twoHunks))).toBe(twoHunks)
  })

  it('counts only frozen + and - rows', () => {
    expect(diffTotals(parseFrozenDiff(DIFF).rows)).toEqual({ added: 1, removed: 1 })
    expect(diffTotals(parseFrozenDiff('').rows)).toEqual({ added: 0, removed: 0 })
  })

  it('keeps the longest frozen line intact for horizontal scrolling', () => {
    const long = `+${'x'.repeat(500)}`
    const rows = parseFrozenDiff(`--- a/x\n+++ b/x\n@@ -1 +1 @@\n${long}\n`).rows
    expect(longestLineLength(rows)).toBe(long.length)
    expect(rows.find((row) => row.kind === 'add')?.text).toBe(long)
  })
})

describe('head/tail fold arithmetic', () => {
  it('uses the default 16-line cap', () => {
    expect(DEFAULT_DIFF_MAX_LINES).toBe(16)
  })

  it('collapses the middle and reports the hidden count', () => {
    const rows = parseFrozenDiff(DIFF).rows
    const folded = foldRows(rows, 4, false)
    expect(folded.hidden).toBe(rows.length - 4)
    expect(folded.head).toHaveLength(2)
    expect(folded.tail).toHaveLength(2)
    expect(folded.head[0]?.text).toBe('--- a/src/main.c')
    expect(folded.tail.at(-1)?.text).toBe(' }')
  })

  it('shows the full diff when expanded, with no tail slice', () => {
    const rows = parseFrozenDiff(DIFF).rows
    const folded = foldRows(rows, 4, true)
    expect(folded.head).toEqual(rows)
    expect(folded.tail).toEqual([])
    expect(folded.hidden).toBeGreaterThan(0)
  })

  it('does not fold short diffs', () => {
    const folded = foldRows(parseFrozenDiff(DIFF).rows, 32, false)
    expect(folded.hidden).toBeLessThanOrEqual(0)
    expect(folded.tail).toEqual([])
  })
})
