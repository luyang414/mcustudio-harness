import { expect, it } from 'vitest'
import { codingTurnChangesDiffAt, codingTurnChangesSummaryAt, parseHostResult, projectJournalMessages,
  type CodingMessageView } from '@agent-desktop/desktop-protocol'

const summary = {
  turn: 2,
  cwd: 'C:\\workspace',
  files: [
    { path: 'a.ts', display: 'a.ts', added: 2, deleted: 1 },
    { path: 'bin.dat', display: 'bin.dat', added: 0, deleted: 0, binary: true },
  ],
  total: 2,
  added: 2,
  deleted: 1,
}
const diff = {
  kind: 'text' as const,
  path: 'a.ts',
  display: 'a.ts',
  before: true,
  after: true,
  hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', '+new'] }],
  coarse: false,
}

it('accepts summaries and comparisons and rejects malformed fields', () => {
  expect(codingTurnChangesSummaryAt(summary)).toEqual(summary)
  expect(parseHostResult('codingTurnChangesSummary', summary)).toEqual({ ok: true, value: summary })
  expect(codingTurnChangesDiffAt(diff)).toEqual(diff)
  expect(parseHostResult('codingTurnChangesDiff', diff)).toEqual({ ok: true, value: diff })
  expect(parseHostResult('codingTurnChangesDiff', { kind: 'binary', path: 'bin.dat', display: 'bin.dat' }))
    .toEqual({ ok: true, value: { kind: 'binary', path: 'bin.dat', display: 'bin.dat' } })
  expect(parseHostResult('codingTurnChangesSummary', undefined)).toEqual({ ok: true, value: undefined })
  expect(parseHostResult('codingTurnChangesDiff', undefined)).toEqual({ ok: true, value: undefined })
  expect(parseHostResult('codingTurnChangesList', [{ seq: 7, summary }]))
    .toEqual({ ok: true, value: [{ seq: 7, summary }] })
  expect(parseHostResult('codingTurnChangesList', [{ seq: 7, summary: { ...summary, files: 'x' } }]))
    .toMatchObject({ ok: false, error: { path: 'result[0].summary.files' } })
  expect(parseHostResult('codingTurnChangesSummary', { ...summary, turn: 0 }))
    .toMatchObject({ ok: false, error: { path: 'result.turn' } })
  expect(parseHostResult('codingTurnChangesSummary', { ...summary, files: [{ ...summary.files[0], added: -1 }] }))
    .toMatchObject({ ok: false, error: { path: 'result.files[0].added' } })
  expect(parseHostResult('codingTurnChangesDiff', { ...diff, hunks: [{ ...diff.hunks[0], lines: ['old'] }] }))
    .toMatchObject({ ok: false, error: { path: 'result.hunks[0].lines[0]' } })
  expect(parseHostResult('codingTurnChangesDiff', { ...diff, kind: 'unknown' }))
    .toMatchObject({ ok: false, error: { path: 'result.kind' } })
})

it('announces changes inside the turn and before turn/end', () => {
  const messages: CodingMessageView[] = [
    { id: 'u1', turnId: 'turn-1', role: 'user', state: 'complete', timestamp: 1, blocks: [{ id: 'b1', type: 'text', text: 'go' }] },
    { id: 'a1', turnId: 'turn-1', role: 'assistant', state: 'complete', timestamp: 2, blocks: [{ id: 'b2', type: 'text', text: 'done' }] },
    { id: 'u2', turnId: 'turn-2', role: 'user', state: 'complete', timestamp: 3, blocks: [{ id: 'b3', type: 'text', text: 'again' }] },
    { id: 'a2', turnId: 'turn-2', role: 'assistant', state: 'complete', timestamp: 4, blocks: [{ id: 'b4', type: 'text', text: 'done' }] },
  ]
  const records = projectJournalMessages(messages, new Map(), { changesByTurnId: new Set(['turn-1']) })
  const types = records.map(row => row.event.type)
  expect(types.indexOf('workspace/changes')).toBeGreaterThan(types.indexOf('turn/start'))
  expect(types.indexOf('workspace/changes')).toBeLessThan(types.indexOf('turn/end'))
  expect(records.filter(row => row.event.type === 'workspace/changes').map(row => row.event.data)).toEqual([
    { turn: 1, localTurnId: 'turn-1' },
  ])
  // The client rejects a non-surface event carrying a surface marker, so the
  // announcement must stay log-only or Deliverables never observes it.
  expect(records.filter(row => row.event.type === 'workspace/changes').every(row => row.event.surfaceOp === undefined)).toBe(true)
  expect(projectJournalMessages(messages).some(row => row.event.type === 'workspace/changes')).toBe(false)
})

it('keeps the active message turn open while its change scan is pending', () => {
  const messages: CodingMessageView[] = [
    { id: 'u1', turnId: 'turn-1', role: 'user', state: 'complete', timestamp: 1, blocks: [{ id: 'b1', type: 'text', text: 'go' }] },
    { id: 'a1', turnId: 'turn-1', role: 'assistant', state: 'complete', timestamp: 2, blocks: [{ id: 'b2', type: 'text', text: 'done' }] },
  ]
  const records = projectJournalMessages(messages, new Map(), {
    activeMessageTurnId: 'turn-1', changesByTurnId: new Set(['turn-1']),
  })
  const types = records.map(row => row.event.type)
  expect(types).not.toContain('turn/end')
  expect(types).not.toContain('workspace/changes')
})
