import { expect, it } from 'vitest'
import { boundJournalRecords, journalRecordIdentity, journalRecordText, projectJournalMessages, type CodingJournalRecord, type CodingMessageView } from '../src/index.js'

it('keeps the subagent card and its recovery locators when the task and report exceed the byte cap', () => {
  const task = '任务开头\n' + '证据'.repeat(5000) + '\n任务末尾'
  const report = '报告开头\n' + '结论'.repeat(6000) + '\n报告末尾'
  const assistant = (status: 'queued' | 'running' | 'completed'): CodingMessageView => ({
    id: 'assistant', turnId: 'turn', role: 'assistant', state: 'complete', timestamp: 1,
    blocks: [{ id: 'card', type: 'tool-call', name: 'Agent', toolCallId: 'pi-call', status,
      args: JSON.stringify({ subagent_type: 'reviewer', task }), ...(status === 'completed' ? { result: report } : {}),
      subagent: { childSessionId: 'child', roleName: 'reviewer', status, task,
        activity: '\u0001'.repeat(2048), abortReason: '\u0001'.repeat(2048),
        durationMs: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0, cost: 0, contextTokens: 0 } },
    }],
  })
  for (const status of ['queued', 'running', 'completed'] as const) {
    const rows = projectJournalMessages([assistant(status)])
    const bounded = boundJournalRecords(rows)
    for (const row of bounded) expect(Buffer.byteLength(JSON.stringify(row))).toBeLessThanOrEqual(24 * 1024)
    const check = (type: string) => {
      const row = rows.find(row => row.event.type === type)!
      const preview = bounded.find(row => row.event.type === type)!
      expect(preview.event.data).toMatchObject({
        status, subagent: { childSessionId: 'child', roleName: 'reviewer', status }, omitted: true,
        localContent: { seq: row.event.seq, recordId: journalRecordIdentity(row) },
      })
      return { row, preview }
    }
    const call = check('tool/call')
    expect(call.preview.event.data['callId']).toBe('card')
    const previewArgs = JSON.parse(journalRecordText(call.preview))
    expect({ ...previewArgs, prompt: undefined }).toMatchObject({
      description: '任务开头', localSubagentRole: 'reviewer', omitted: true,
      localContent: { seq: call.row.event.seq, recordId: journalRecordIdentity(call.row) },
    })
    expect(previewArgs.prompt.endsWith('任务末尾')).toBe(true)
    expect(JSON.parse(journalRecordText(call.row)).prompt).toBe(task)
    if (status === 'completed') {
      const result = check('tool/result')
      expect(result.preview.event.data).toMatchObject({
        message: { toolCallId: 'card' }, meta: { localSubagentStatus: 'completed' },
      })
      expect(journalRecordText(result.preview)).toContain('报告末尾')
      expect(journalRecordText(result.row)).toBe(report)
    }
  }
})

it('keeps a recoverable head/tail preview under the wire cap even with a huge structured source', () => {
  const text = '首部\n' + '中间😀'.repeat(40_000) + '\n尾部'
  const record: CodingJournalRecord = { type: 'event', event: { seq: 8, type: 'user/message', time: 1, data: {
    id: 'context', source: { kind: 'skill-catalog', form: 'catalog', entries: Array.from({ length: 3000 }, (_, i) => ({ name: 's' + i, description: '简介'.repeat(100) })) },
    content: [{ type: 'text', text }],
  } } }
  const preview = boundJournalRecords([record])[0]!
  expect(Buffer.byteLength(JSON.stringify(preview))).toBeLessThanOrEqual(24 * 1024)
  expect(JSON.stringify(preview)).toContain('首部')
  expect(JSON.stringify(preview)).toContain('尾部')
  expect(preview.event.data['localContent']).toEqual({ seq: 8, recordId: journalRecordIdentity(record) })
  expect(journalRecordText(record)).toBe(text)
  expect(record.event.data['localContent']).toBeUndefined()
})
