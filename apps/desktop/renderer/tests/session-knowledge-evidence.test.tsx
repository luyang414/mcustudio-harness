import { boundJournalRecords, journalToolResultPresentation, type CodingJournalRecord } from '@agent-desktop/desktop-protocol'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { SessionKnowledgeEvidence, readSessionKnowledgeEvidence } from '../src/mcu/SessionKnowledgeEvidence'

const pin = { skillId: 'kb-mcu-puya-py32f072e', version: '0.1.1', contentFingerprint: `sha256:${'a'.repeat(64)}` }
const evidenceRef = { source_id: 'manual', chunk_id: 'original', section_slug: 'usart1' }

it('renders evidence on the oldest query result when a restored conversation has more than ten', () => {
  const history = Array.from({ length: 11 }, (_, seq): CodingJournalRecord => {
    const { meta, ...message } = journalToolResultPresentation({
      type: 'tool-call', id: `call-${seq}`, toolCallId: `tool-${seq}`, name: 'knowledge_query', args: '{}',
      status: 'completed', result: 'x'.repeat(28_000), knowledgeEvidence: {
        pin, missing: false, refs: [{ ...evidenceRef, section_slug: `usart-${seq}` }],
      },
    })
    return { type: 'event', event: { type: 'tool/result', seq, time: seq, data: { meta, message } } }
  })
  const meta = boundJournalRecords(history)[0]?.event.data['meta']
  const html = renderToStaticMarkup(<SessionKnowledgeEvidence sessionId="workspace:old" meta={meta} />)
  expect(html).toContain('手册与 SDK 证据')
  expect(html).toContain('usart-0')
  expect(html).not.toContain('usart-10')
})

it('reads the recorded pin through the active session context and refuses a different session', async () => {
  const getView = vi.fn(async () => ({ hostInstanceId: 'host', snapshot: { coding: { workspaceId: 'workspace', sessionId: 'old' } } }))
  const read = vi.fn(async () => ({ kind: 'source' as const, pin, label: 'USART1', text: '原文' }))
  await expect(readSessionKnowledgeEvidence('workspace:old', pin, evidenceRef, 12, getView, read))
    .resolves.toMatchObject({ text: '原文' })
  expect(read).toHaveBeenCalledWith({ kind: 'source', binding: 'session', pin, evidenceRef, offset: 12,
    context: { hostInstanceId: 'host', workspaceId: 'workspace', sessionId: 'old' } })
  await expect(readSessionKnowledgeEvidence('workspace:other', pin, evidenceRef, undefined, getView, read))
    .rejects.toThrow('请先打开此会话')
  expect(read).toHaveBeenCalledTimes(1)
})
