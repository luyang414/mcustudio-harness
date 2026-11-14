import { describe, expect, it } from 'vitest'
import type { CodingView } from '@agent-desktop/desktop-protocol'
import { historyPage, SessionJournal } from '../src/adapters/desktop-client/projection'

const coding: CodingView = { workspaceId: 'w', workspaceRoot: 'C:/w', sessionId: 's', permissionMode: 'read-only', toolCalls: [],
  messages: Array.from({ length: 130 }, (_, i) => ({ id: `m${i}`, turnId: `t${i}`, role: 'user', state: 'complete', timestamp: i,
    blocks: [{ id: `b${i}`, type: 'text', text: `message ${i}` }] })) }

describe('DSH history pages', () => {
  it('opens from a Host journal tail while retaining its global event sequence', () => {
    const tail = new SessionJournal().update(coding)[0]
    if (tail?.type !== 'snapshot') throw new Error('missing snapshot')
    const bounded = { ...coding, messages: coding.messages.slice(-2), journal: {
      cursor: tail.cursor, records: tail.records, hasMore: true, createdAt: coding.messages[0]!.timestamp,
    } }
    expect(bounded.messages).toHaveLength(2)
    const opened = new SessionJournal().update(bounded)[0]
    if (opened?.type !== 'snapshot') throw new Error('missing snapshot')
    expect(opened.cursor).toBe(tail.cursor)
    expect(opened.records).toEqual(tail.records)
    expect(opened.hasMore).toBe(true)
  })
  it('initial follow contains only a tail page and older pages recover each record once', () => {
    const initial = new SessionJournal().update(coding)[0]
    if (initial?.type !== 'snapshot') throw new Error('missing snapshot')
    expect(initial.records).toHaveLength(100)
    expect(initial.hasMore).toBe(true)
    let before = initial.records[0]!.event.seq
    const records = [...initial.records]
    while (before > 0) {
      const page = historyPage(coding, { beforeSeq: before, throughSeq: initial.cursor, limit: 100 })
      records.unshift(...page.records)
      before = page.records[0]!.event.seq
      expect(page.hasMore).toBe(before > 0)
    }
    expect(records.map(row => row.event.seq)).toEqual(Array.from({ length: initial.cursor + 1 }, (_, i) => i))
  })

  it('fixed upper bound excludes later appends and validates page sizes', () => {
    const old = historyPage(coding, { limit: 200 })
    const appended = { ...coding, messages: [...coding.messages, { ...coding.messages[0]!, id: 'new', turnId: 'new' }] }
    expect(historyPage(appended, { throughSeq: old.cursor, limit: 200 })).toEqual(old)
    expect(old.generation).toBeTruthy()
    expect(historyPage(appended, { throughSeq: old.cursor }).generation).toBe(old.generation)
    const changed = { ...coding, messages: coding.messages.map((message, index) => index === 0
      ? { ...message, blocks: [{ id: 'changed', type: 'text' as const, text: 'edited prior record' }] } : message) }
    expect(historyPage(changed, { throughSeq: old.cursor }).generation).not.toBe(old.generation)
    const alternateBranch = { ...coding, messages: coding.messages.map((message, index) => index === 0
      ? { ...message, id: 'branch-first', sourceId: 'branch-first' } : message) }
    expect(historyPage(alternateBranch, { throughSeq: old.cursor }).generation).not.toBe(old.generation)
    expect(() => historyPage(coding, { limit: 201 })).toThrow()
    expect(() => historyPage(coding, { beforeSeq: -1 })).toThrow()
  })
})
