import { randomUUID } from 'node:crypto'
import { codingFeedbackAt, codingFeedbackItemAt, type CodingFeedbackItem, type CodingFeedbackRequest, type CodingFeedbackResult } from '@agent-desktop/desktop-protocol'
import type { HostSessionHandle } from '@agent-desktop/runtime-pi'

const key = 'desktop.feedback'
/** Human annotations live in Pi custom entries, outside model messages. */
export function sessionFeedback(session: HostSessionHandle, input: CodingFeedbackRequest, hasAssistant: (id: string) => boolean): CodingFeedbackResult {
  const request = codingFeedbackAt(input, 'feedback')
  const items = new Map<string, CodingFeedbackItem>()
  for (const value of session.readMetadata(key)) {
    if (typeof value !== 'object' || value === null) continue
    const row = value as { item?: unknown; deleted?: unknown }
    try {
      if (row.item !== undefined) { const item = codingFeedbackItemAt(row.item, key); items.set(item.messageId, item) }
      else if (typeof row.deleted === 'string') items.delete(row.deleted)
    } catch { /* Old malformed annotations never become valid feedback. */ }
  }
  if (request.kind === 'list') return { items: [...items.values()] }
  if (request.kind === 'session') { session.appendMetadata('desktop.session-feedback', { ...request, at: Date.now() }); return {} }
  if (!hasAssistant(request.messageId)) throw new Error('Feedback target is not a committed assistant message')
  const current = items.get(request.messageId)
  if (request.kind === 'delete' && current === undefined) return { item: null }
  if ((current?.version ?? null) !== request.ifVersion) return { item: current ?? null, conflict: true }
  if (request.kind === 'delete') { session.appendMetadata(key, { deleted: request.messageId }); return { item: null } }
  const now = Date.now()
  const item: CodingFeedbackItem = { messageId: request.messageId, rating: request.rating, version: randomUUID(), createdAt: current?.createdAt ?? now, updatedAt: now,
    ...(request.note === undefined ? {} : { note: request.note }), ...(request.category === undefined ? {} : { category: request.category }) }
  session.appendMetadata(key, { item })
  return { item }
}
