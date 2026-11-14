import { expect, it } from 'vitest'
import { boundJournalRecords, journalRecordIdentity, journalRecordText, type CodingJournalRecord } from '../src/index.js'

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
