import { expect, it } from 'vitest'
import { createRecordContentController, recordContentRef } from '../src/adapters/desktop-client/record-content'
import type { CodingQueryResult } from '@agent-desktop/desktop-protocol'

it('replaces each page and pins subsequent reads to the first revision', async () => {
  const reads: unknown[] = []
  const controller = createRecordContentController(async (ref, offset, revision) => {
    reads.push([ref, offset, revision])
    return { kind: 'recordContent', ...ref, revision: 'r', text: offset === 0 ? '<script>first</script>' : 'last', offset, totalChars: 30, hasMore: offset === 0, ...(offset === 0 ? { nextOffset: 20 } : {}) }
  })
  controller.setContext('one')
  const ref = { seq: 1, recordId: 'a' }
  await controller.open(ref)
  await controller.next()
  expect(controller.getSnapshot().page?.text).toBe('last')
  expect(reads).toEqual([[ref, 0, undefined], [ref, 20, 'r']])
  await controller.previous()
  expect(controller.getSnapshot().page?.offset).toBe(0)
})

it('drops late results when switching session or closing', async () => {
  let finish!: (value: Extract<CodingQueryResult, { kind: 'recordContent' }>) => void
  const controller = createRecordContentController(() => new Promise(resolve => { finish = resolve }))
  controller.setContext('one')
  const pending = controller.open({ seq: 1, recordId: 'a' })
  controller.setContext('two')
  finish({ kind: 'recordContent', seq: 1, recordId: 'a', revision: 'r', text: 'private', offset: 0, totalChars: 7, hasMore: false })
  await pending
  expect(controller.getSnapshot()).toEqual({ open: false, loading: false })
})

it('keeps the current bounded page on failure and allows retry without losing the revision', async () => {
  let fail = true
  const controller = createRecordContentController(async (ref, offset) => {
    if (offset > 0 && fail) throw new Error('内容已改变')
    return { kind: 'recordContent', ...ref, revision: 'r', text: offset === 0 ? 'first' : 'last', offset, totalChars: 9, hasMore: offset === 0, ...(offset === 0 ? { nextOffset: 5 } : {}) }
  })
  controller.setContext('one')
  await controller.open({ seq: 1, recordId: 'a' })
  await controller.next()
  expect(controller.getSnapshot().error).toBe('内容已改变')
  expect(controller.getSnapshot().page?.text).toBe('first')
  fail = false
  await controller.next()
  expect(controller.getSnapshot().page?.text).toBe('last')
  controller.close()
  expect(controller.getSnapshot()).toEqual({ open: false, loading: false })
})

it('finds only bounded known metadata paths, not arbitrary nested objects', () => {
  const ref = { seq: 3, recordId: 'r' }
  expect(recordContentRef({ data: { source: { localContent: ref } } })).toEqual(ref)
  expect(recordContentRef({ data: { root: { kind: 'tool-result', seq: 3, meta: { localContent: ref } } } })).toEqual(ref)
  expect(recordContentRef({ payload: { localContent: ref } })).toBeUndefined()
})

it('a late previous-session page cannot add navigation history to a newly opened record', async () => {
  let finish!: (value: Extract<CodingQueryResult, { kind: 'recordContent' }>) => void
  const bReads: number[] = []
  const controller = createRecordContentController(async (ref, offset) => {
    if (ref.recordId === 'b') bReads.push(offset)
    if (ref.recordId === 'a' && offset > 0) return await new Promise(resolve => { finish = resolve })
    return { kind: 'recordContent', ...ref, revision: 'r', text: 'page', offset, totalChars: 30, hasMore: true, nextOffset: 20 }
  })
  controller.setContext('one')
  await controller.open({ seq: 1, recordId: 'a' })
  const late = controller.next()
  controller.setContext('two')
  await controller.open({ seq: 2, recordId: 'b' })
  await controller.next()
  finish({ kind: 'recordContent', seq: 1, recordId: 'a', revision: 'r', text: 'late', offset: 20, totalChars: 30, hasMore: false })
  await late
  await controller.previous()
  expect(controller.getSnapshot().page?.recordId).toBe('b')
  expect(controller.getSnapshot().page?.offset).toBe(0)
  // At B's first page a second "previous" must do nothing.
  await controller.previous()
  expect(controller.getSnapshot().page?.offset).toBe(0)
  expect(bReads).toEqual([0, 20, 0])
})
