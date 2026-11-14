import { expect, it } from 'vitest'
import { codingQueryAt, codingQueryResultAt, MAX_PROMPT_CHARS } from '@agent-desktop/desktop-protocol'

const context = { hostInstanceId: 'host', workspaceId: 'workspace', sessionId: 'session' }
it('allows only bounded record-content reads identified by a session event, never a file path', () => {
  const query = { kind: 'recordContent', context, seq: 4, recordId: '["user/message","m1",""]', offset: 0, limit: 16_384 }
  expect(codingQueryAt(query)).toEqual(query)
  expect(() => codingQueryAt({ ...query, path: 'C:/private' })).toThrow('unsupported query field')
  expect(() => codingQueryAt({ ...query, limit: 16_385 })).toThrow()
  expect(() => codingQueryAt({ ...query, offset: 1 })).toThrow('revision')
  expect(codingQueryResultAt({ kind: 'recordContent', seq: 4, recordId: query.recordId, revision: 'hash', text: '正文', offset: 0, totalChars: 2, hasMore: false }))
    .toMatchObject({ kind: 'recordContent', text: '正文', totalChars: 2 })
})
it('validates bounded query variants and rejects path-bearing search or invalid refs', () => {
  expect(codingQueryAt({ kind: 'history', context, cursor: 'opaque', limit: 200 })).toEqual({ kind: 'history', context, cursor: 'opaque', limit: 200 })
  expect(codingQueryAt({ kind: 'search', context, query: ' literal [x] ', limit: 5 })).toMatchObject({ kind: 'search', query: 'literal [x]', limit: 5 })
  expect(() => codingQueryAt({ kind: 'search', context, query: 'x', path: 'C:/private' })).toThrow('unsupported query field')
  expect(() => codingQueryAt({ kind: 'search', context, query: 'x'.repeat(257) })).toThrow('expected at most 256')
  expect(() => codingQueryAt({ kind: 'resolveReferences', context, references: [{ workspaceId: 'w', sessionId: 's' }, { workspaceId: 'w', sessionId: 's' }] })).toThrow('unique')
  expect(codingQueryAt({ kind: 'resolveReferences', context, references: [{ workspaceId: 'w', sessionId: 's' }], maxChars: 7000 }))
    .toMatchObject({ kind: 'resolveReferences', maxChars: 7000 })
  expect(() => codingQueryAt({ kind: 'resolveReferences', context, references: [{ workspaceId: 'w', sessionId: 's' }], maxChars: MAX_PROMPT_CHARS + 1 })).toThrow()
})

it('validates query results and enforces visible result bounds', () => {
  expect(codingQueryResultAt({ kind: 'error', code: 'cancelled', message: 'cancelled' })).toEqual({ kind: 'error', code: 'cancelled', message: 'cancelled' })
  expect(() => codingQueryResultAt({ kind: 'referenceCandidates', items: Array.from({ length: 51 }, (_, i) => ({ workspaceId: 'w', sessionId: `s${i}`, workspaceName: 'W', title: 'T', mention: 'mention', createdAt: 1 })), hasMore: false })).toThrow('too large')
  expect(() => codingQueryResultAt({ kind: 'referenceCandidates', items: [{ workspaceId: 'w', sessionId: 's', workspaceName: 'W', title: 'T', mention: 'mention', updatedAt: 10 }], hasMore: false })).toThrow('createdAt')
  expect(codingQueryResultAt({ kind: 'referenceCandidates', items: [{ workspaceId: 'w', sessionId: 's', workspaceName: 'W', title: 'T', mention: 'mention', createdAt: 1 }], hasMore: false })).toMatchObject({ items: [{ createdAt: 1 }] })
  expect(() => codingQueryResultAt({ kind: 'resolveReferences', text: 'x'.repeat(MAX_PROMPT_CHARS + 1), sources: [] })).toThrow('at most 8000')
})
