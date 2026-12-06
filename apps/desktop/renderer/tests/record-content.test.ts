import { expect, it } from 'vitest'
import { createRecordContentController, readPromptTemplateBody, recordContentOmitted, recordContentRef, subagentTaskContent } from '../src/adapters/desktop-client/record-content'
import type { CodingQueryResult } from '@mcustudio/desktop-protocol'

it('reassembles a clipped Prompt body with the same revision and rejects an oversized UTF-8 body', async () => {
  const ref = { seq: 1, recordId: 'user-message' }
  const fetchPage = async (_ref: typeof ref, offset: number, revision?: string) => {
    if (offset === 0) return { kind: 'recordContent', ...ref, revision: 'r', text: '首部\n', offset, totalChars: 6, hasMore: true, nextOffset: 3 } as const
    expect([offset, revision]).toEqual([3, 'r'])
    return { kind: 'recordContent', ...ref, revision: 'r', text: '$1。', offset, totalChars: 6, hasMore: false } as const
  }
  await expect(readPromptTemplateBody(ref, fetchPage)).resolves.toBe('首部\n$1。')
  const text = '中'.repeat(44_000)
  await expect(readPromptTemplateBody(ref, async () => ({
    kind: 'recordContent', ...ref, revision: 'r', text, offset: 0, totalChars: text.length, hasMore: false,
  }))).rejects.toThrow(/128 KiB/u)
})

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

it('reads the task locator from clipped subagent arguments independently of the report locator', () => {
  const taskRef = { seq: 3, recordId: 'call' }
  const reportRef = { seq: 4, recordId: 'result' }
  const args = { localSubagentRole: 'scout', omitted: true, localContent: taskRef }
  const settled = { meta: { localContent: reportRef }, call: { argsRaw: JSON.stringify(args) } }
  expect(recordContentRef(settled)).toEqual(reportRef)
  expect(recordContentRef(subagentTaskContent(settled.call.argsRaw))).toEqual(taskRef)
  expect(subagentTaskContent(JSON.stringify({ ...args, omitted: false }))).toBeUndefined()
  expect(subagentTaskContent(JSON.stringify({ omitted: true, localContent: taskRef }))).toBeUndefined()
})

it('offers the reader only when the displayed record carries the bounded-preview notice', () => {
  expect(recordContentOmitted({ data: { content: [{ type: 'text', text: '部分内容超过显示上限，已省略中间部分；以下为首尾预览' }] } })).toBe(true)
  expect(recordContentOmitted({ kind: 'assistant-step', data: { blocks: [{ kind: 'text', text: '部分内容超过显示上限，已省略中间部分；以下为首尾预览' }] } })).toBe(true)
  expect(recordContentOmitted({ data: { omitted: true } })).toBe(true)
  expect(recordContentOmitted({ data: { content: [{ type: 'text', text: 'v24.22.1' }] } })).toBe(false)
  const cyclic: Record<string, unknown> = { text: 'v24.22.1' }
  cyclic['self'] = cyclic
  expect(recordContentOmitted(cyclic)).toBe(false)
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
