import { journalToolResultPresentation } from '@agent-desktop/desktop-protocol'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { SessionKnowledgeEvidence, readSessionKnowledgeEvidence } from '../src/mcu/SessionKnowledgeEvidence'

const pin = { skillId: 'kb-mcu-puya-py32f072e', version: '0.1.1', contentFingerprint: `sha256:${'a'.repeat(64)}` }
const evidenceRef = { source_id: 'manual', chunk_id: 'original', section_slug: 'usart1' }

it('is hidden from the chat seat', () => {
  const { meta } = journalToolResultPresentation({
    type: 'tool-call', id: 'call-0', toolCallId: 'tool-0', name: 'knowledge_query', args: '{}',
    status: 'completed', result: 'x', knowledgeEvidence: { pin, missing: false, refs: [evidenceRef] },
  })
  const html = renderToStaticMarkup(<SessionKnowledgeEvidence sessionId="workspace:old" meta={meta} />)
  expect(html).toBe('')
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
