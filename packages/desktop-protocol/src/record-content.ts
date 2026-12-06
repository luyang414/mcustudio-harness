import type { CodingJournalRecord } from './journal.js'
import type { CodingRecordContentRef } from './coding-query.js'

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Identity excludes display content and timing, which can differ in a live snapshot. */
export function journalRecordIdentity(row: CodingJournalRecord): string {
  const data = row.event.data, message = object(data['message']) ? data['message'] : undefined
  return JSON.stringify([row.event.type, data['id'] ?? message?.['id'] ?? data['callId'] ?? row.event.seq,
    message?.['toolCallId'] ?? data['callId'] ?? ''])
}

/** Restore a user bubble's text without serializing attached files or image metadata. */
export function journalUserText(row: CodingJournalRecord): string | undefined {
  if (row.event.type !== 'user/message') return undefined
  const data = row.event.data
  const message = object(data['message']) ? data['message'] : undefined
  const rawSource = message?.['source'] ?? data['source']
  if (!object(rawSource) || rawSource['kind'] !== 'user') return undefined
  const content = message?.['content'] ?? data['content']
  if (!Array.isArray(content)) return undefined
  return content.flatMap(block => object(block) && block['type'] === 'text' && block['localAttachmentPlaceholder'] !== true
    && typeof block['text'] === 'string' ? [block['text']] : []).join('')
}

/** Read the actual saved text, independent of the preview representation. */
export function journalRecordText(row: CodingJournalRecord): string {
  const data = row.event.data
  if (row.event.type === 'tool/call') return typeof data['arguments'] === 'string' ? data['arguments'] : JSON.stringify(data['arguments'], null, 2) ?? ''
  const message = object(data['message']) ? data['message'] : undefined
  const content = message?.['content'] ?? data['content']
  if (Array.isArray(content)) return content.map(block => {
    if (!object(block)) return JSON.stringify(block)
    if (typeof block['text'] === 'string') return block['text']
    if (typeof block['arguments'] === 'string') return `[${String(block['name'] ?? 'tool')}]\n${block['arguments']}`
    return JSON.stringify(block, null, 2)
  }).join('\n\n')
  const { stream: _stream, localContent: _localContent, ...rest } = data
  return JSON.stringify(rest, null, 2)
}

/** Add a read-only locator at the seams the original DSH node builders preserve. */
export function withJournalContentRef(row: CodingJournalRecord): CodingJournalRecord {
  if (!['user/message', 'assistant/message', 'tool/call', 'tool/result'].includes(row.event.type)) return row
  const localContent: CodingRecordContentRef = { seq: row.event.seq, recordId: journalRecordIdentity(row) }
  const data = row.event.data
  const source = object(data['source']) ? { ...data['source'], localContent } : undefined
  const message = object(data['message']) ? { ...data['message'],
    source: { ...(object(data['message']['source']) ? data['message']['source'] : {}), localContent } } : undefined
  return { ...row, event: { ...row.event, data: { ...data, localContent,
    ...(source === undefined ? {} : { source }), ...(message === undefined ? {} : { message }),
    meta: { ...(object(data['meta']) ? data['meta'] : {}), localContent } } } }
}
