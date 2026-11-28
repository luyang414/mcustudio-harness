import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
// @ts-expect-error Build overlays are plain JavaScript.
import { localRecordContentChatSource, localRecordContentTrajectorySource } from '../vendor/dsh-frontend/record-content.mjs'

it('adds recovery actions to the original Chat and Trajectory seats without replacing rendering', () => {
  const base = 'vendor/dsh-frontend/source/packages/client/'
  const chat = localRecordContentChatSource(readFileSync(`${base}ui-chat/src/client/chat/ChatNodeSeat.tsx`, 'utf8'))
  const trajectory = localRecordContentTrajectorySource(readFileSync(`${base}ui-trajectory/src/client/TrajectoryTable.tsx`, 'utf8'))
  expect(chat).toContain('查看完整内容')
  expect(chat).toContain('<Button')
  expect(chat).toContain('visible?.(')
  expect(chat).toContain("renderSlot('conversation.chat.node', routedOwner")
  expect(chat).toContain('{row.result} · <small>{row.basis}</small>')
  expect(trajectory).toContain('selected.cell.resultSeq ?? selected.cell.sourceSeq')
  expect(() => localRecordContentChatSource('changed upstream')).toThrow('no longer matches')
})

/** Exercise the actual injected click expression against upstream's TableRecord/ChatNode shapes. */
function runInjectedOpen(source: string, variable: string, value: unknown, action = 0) {
  const expression = Array.from(source.matchAll(/__DSH_RECORD_CONTENT__\.open\((.*?)\) \}\}/g))[action]?.[1]
  if (!expression) throw new Error('Missing full-content click action')
  const javascript = ts.transpile(`return [${expression}]`, { target: ts.ScriptTarget.ES2022 })
  return new Function(variable, javascript)(value)
}

it('the Trajectory TableRecord wrapper opens the durable result, with source fallback', () => {
  const source = localRecordContentTrajectorySource(readFileSync('vendor/dsh-frontend/source/packages/client/ui-trajectory/src/client/TrajectoryTable.tsx', 'utf8'))
  const selected = { cell: { index: 1, kind: 'tool', text: 'read', resultSeq: 12, sourceSeq: 9, timeSeconds: 1 }, group: 0, section: 0, turn: 1 }
  expect(runInjectedOpen(source, 'selected', selected)).toEqual([selected.cell, 12])
  expect(runInjectedOpen(source, 'selected', { ...selected, cell: { sourceSeq: 9 } })).toEqual([{ sourceSeq: 9 }, 9])
})

it('Chat opens assistant finalNode and tool root results rather than their earlier anchors', () => {
  const source = localRecordContentChatSource(readFileSync('vendor/dsh-frontend/source/packages/client/ui-chat/src/client/chat/ChatNodeSeat.tsx', 'utf8'))
  const assistant = { kind: 'assistant-step', anchorSeq: 4, data: { finalNode: { seq: 10 } } }
  const tool = { kind: 'tool-call', anchorSeq: 11, data: { root: { kind: 'tool-result', seq: 12 } } }
  expect(runInjectedOpen(source, 'routedNode', assistant)).toEqual([assistant, 10])
  expect(runInjectedOpen(source, 'routedNode', tool)).toEqual([tool, 12])
})

it('keeps the clipped subagent task action separate from the result action in Chat and Trajectory', () => {
  const task = { localContent: { seq: 11, recordId: 'task-record' }, omitted: true }
  const base = 'vendor/dsh-frontend/source/packages/client/'
  const chat = localRecordContentChatSource(readFileSync(`${base}ui-chat/src/client/chat/ChatNodeSeat.tsx`, 'utf8'))
  const trajectory = localRecordContentTrajectorySource(readFileSync(`${base}ui-trajectory/src/client/TrajectoryTable.tsx`, 'utf8'))
  for (const source of [chat, trajectory]) expect(runInjectedOpen(source, 'subagentTask', task, 1)).toEqual([task, undefined])
})
