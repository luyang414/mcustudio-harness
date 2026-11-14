import { expect, it } from 'vitest'
import { boundJournalRecords, journalRecordIdentity, type CodingQueryResult, type CodingJournalRecord, type DesktopView } from '@agent-desktop/desktop-protocol'
import { createDshTransport } from '../src/adapters/desktop-client/transport'

const row: CodingJournalRecord = { type: 'event', event: { type: 'user/message', seq: 1, time: 1, data: { id: 'u', source: { kind: 'user' }, content: [{ type: 'text', text: 'saved' }] } } }
const ref = { seq: 1, recordId: journalRecordIdentity(row) }
function view(sessionId = 's'): DesktopView {
  return { viewRevision: sessionId === 's' ? 1 : 2, connection: 'connected', hostInstanceId: 'h', snapshot: {
    connected: true, session: { mode: 'coding', status: 'ready' }, runState: 'idle', enforcement: { mode: 'read-only', level: 'denied', reasons: [] },
    transcript: [], pending: [], changedFiles: [], mcp: [], recovery: { orphanRuns: [], unknownExecutions: [] },
    coding: { workspaceId: 'w', workspaceRoot: 'C:/w', sessionId, permissionMode: 'read-only', toolCalls: [], messages: [], journal: { cursor: 1, createdAt: 1, hasMore: false, records: boundJournalRecords([row]) } },
  } }
}

it('reads full content through the current session query without executing actions', async () => {
  const requests: unknown[] = []
  const transport = createDshTransport({ getView: async () => view(), onView: () => () => {}, codingAction: async () => { throw new Error('must not execute') },
    codingQuery: async query => { requests.push(query); return { kind: 'recordContent', ...ref, revision: 'r', offset: 0, text: 'saved', totalChars: 5, hasMore: false } } })
  try {
    await transport.ready
    expect(await transport.resolveRecordContentRef(1)).toEqual(ref)
    expect(await transport.readRecordContent(ref)).toMatchObject({ kind: 'recordContent', text: 'saved' })
    expect(requests).toEqual([{ kind: 'recordContent', context: { hostInstanceId: 'h', workspaceId: 'w', sessionId: 's' }, ...ref, offset: 0, limit: 16_384 }])
  } finally { transport.dispose() }
})

it('rejects a late full-content response when the active session changes', async () => {
  let push!: (value: DesktopView) => void
  let finish!: (value: CodingQueryResult) => void
  const transport = createDshTransport({ getView: async () => view(), onView: listener => { push = listener; return () => {} }, codingAction: async () => { throw new Error('must not execute') },
    codingQuery: () => new Promise(resolve => { finish = resolve }) })
  try {
    await transport.ready
    const pending = transport.readRecordContent(ref)
    await Promise.resolve()
    push(view('different'))
    finish({ kind: 'recordContent', ...ref, revision: 'r', offset: 0, text: 'private', totalChars: 7, hasMore: false })
    await expect(pending).rejects.toThrow()
  } finally { transport.dispose() }
})
