import { describe, expect, it } from 'vitest'
import { projectJournalMessages, type CodingMessageView, type CodingView } from '@agent-desktop/desktop-protocol'
import { observeToolResult } from '../src/adapters/desktop-client/tool-results'

const coding: CodingView = { workspaceId: 'w', workspaceRoot: 'C:/w', sessionId: 's', permissionMode: 'read-only', toolCalls: [], messages: [
  { id: 'u', turnId: 'u', role: 'user', state: 'complete', timestamp: 1, blocks: [] },
  { id: 'a', turnId: 'u', role: 'assistant', state: 'complete', timestamp: 2, blocks: [
    { id: 'call', toolCallId: 'real', type: 'tool-call', name: 'read_file', args: '{"path":"a"}', status: 'completed', result: '' },
  ] },
] }

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = []
  for await (const item of items) values.push(item)
  return values
}

describe('tool result observation', () => {
  it('uses global Host journal sequences after the message window has been trimmed', async () => {
    const messages = Array.from({ length: 60 }, (_, index): CodingMessageView[] => [
      { ...coding.messages[0]!, id: `u-${index}`, turnId: `t-${index}` },
      { ...coding.messages[1]!, id: `a-${index}`, turnId: `t-${index}`, blocks: [
        { id: `call-${index}`, type: 'tool-call', toolCallId: `real-${index}`, name: 'read_file', args: '{}', status: 'completed', result: `result-${index}` },
      ] },
    ]).flat()
    const records = projectJournalMessages(messages)
    const view = { ...coding, messages: messages.slice(-100), journal: { cursor: records.length - 1, records: records.slice(-100), hasMore: true, createdAt: 1 } }
    async function* views() { yield view }
    const latest = records.filter(row => row.event.type === 'tool/result').at(-1)!
    expect(await collect(observeToolResult(views(), latest.event.seq, new AbortController().signal)))
      .toMatchObject([{ available: true, value: { content: [{ type: 'text', text: 'result-59' }] } }])
    expect(await collect(observeToolResult(views(), 5, new AbortController().signal))).toEqual([{ available: false }])
  })

  it('observes retained results including empty success, without executing anything', async () => {
    async function* views() { yield coding; yield coding }
    const result = await collect(observeToolResult(views(), 5, new AbortController().signal))
    expect(result).toEqual([{ available: true, value: { content: [{ type: 'text', text: '' }], isError: false,
      meta: { localToolName: 'read_file', localToolCallId: 'real', localFailed: false } } }])
  })
  it('publishes unavailable for non-result or missing sequences and respects cancellation', async () => {
    async function* views() { yield coding }
    expect(await collect(observeToolResult(views(), 2, new AbortController().signal))).toEqual([{ available: false }])
    const stop = new AbortController(); stop.abort()
    expect(await collect(observeToolResult(views(), 5, stop.signal))).toEqual([])
  })
})
