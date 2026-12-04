import { describe, it, expect, vi } from 'vitest'
import { acknowledgeCodingQueueRecovery, rebuildCodingQueue } from '../src/coding-queue-recovery.js'
import { codingQueueRecoveryAt } from '../../../packages/desktop-protocol/src/coding-queue.js'
import { codingFixture } from './coding-fixture.ts'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CodingSubmissions } from '../src/coding-submissions.js'
import { persistCodingSessions, readCodingSessionEntries, sessionFileFor } from '../src/coding-session-catalog.js'

const fixture = codingFixture()

it.each(['switch', 'delete'] as const)('preserves an accepted queue item during a blocked drain on session %s', async operation => {
  const root = fixture.temp()
  const stateRoot = join(root, '.mcu-desktop')
  const origin = 'test-session'
  const target = 'another-session'
  persistCodingSessions(stateRoot, [{ id: origin, name: 'Source' }, { id: target, name: 'Target', blank: true }])
  const file = sessionFileFor(join(stateRoot, 'agent'), origin)
  mkdirSync(join(stateRoot, 'agent', 'sessions'), { recursive: true })
  const timestamp = '2026-11-13T00:00:00Z'
  writeFileSync(file, [
    { type: 'session', version: 3, id: origin, timestamp, cwd: root },
    { type: 'message', id: 'm1', parentId: null, timestamp, message: { role: 'user', content: 'previous prompt', timestamp: 1 } },
    { type: 'custom', id: 'recovery-entry', parentId: 'm1', timestamp, customType: 'desktop.queue-recovery', data: {
      id: 'failed-rebuild', revision: 3, status: 'failed', createdAt: 1, operation: 'edit', original: [], items: [],
    } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n')
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const requests: unknown[] = []
  const service = await fixture.open(root, [{ text: 'first', waitBeforeFinish: gate }, { text: 'queued' }], { requests })
  await service.start()
  try {
    expect(await service.submitRequest({ requestId: 'first', text: 'start' })).toMatchObject({ accepted: true })
    await expect.poll(() => requests).toHaveLength(1)
    expect(await service.submitRequest({ requestId: 'queued', text: 'keep me' })).toMatchObject({ accepted: true })
    release()
    await expect.poll(() => service.snapshot().coding?.activeTurnId).toBeUndefined()
    await expect.poll(() => service.snapshot().runState).toBe('idle')
    const recovery = service.snapshot().coding!.queue!.recovery!
    if (operation === 'delete') {
      const index = readCodingSessionEntries(stateRoot)
      const history = readFileSync(file, 'utf8')
      expect(await service.removeSession(origin)).toBe(false)
      expect(readCodingSessionEntries(stateRoot)).toEqual(index)
      expect(readFileSync(file, 'utf8')).toBe(history)
      expect(new CodingSubmissions(stateRoot, origin).find('queued')).toMatchObject({ state: 'accepted' })
    } else {
      expect(await service.switchSessionDetailed(target)).toMatchObject({ ok: false, code: 'agent-preset/busy' })
      expect(await service.configureModel({ providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' })).toBe(false)
    }
    expect(service.snapshot().coding).toMatchObject({ sessionId: origin, queue: { items: [expect.objectContaining({ requestId: 'queued' })] } })
    expect(await service.acknowledgeQueueRecovery!({ recoveryId: recovery.id, revision: recovery.revision })).toBe(true)
    await expect.poll(() => service.activeTasks()).toEqual([])
    expect(service.snapshot().coding?.messages.filter(row => row.requestId === 'queued')).toHaveLength(1)
    if (operation === 'delete') {
      expect(await service.removeSession(origin)).toBe(true)
      expect(readCodingSessionEntries(stateRoot).map(row => row.id)).toEqual([target])
      expect(service.snapshot().coding?.sessionId).toBe(target)
    } else {
      expect(await service.switchSession(target)).toBe(true)
    }
  } finally { release() }
})

it('同一会话重开后重送原请求不再消费，同文本异 ID 独立入历史', async () => {
  const root = fixture.temp()
  const first = await fixture.open(root, [{ text: 'first' }])
  await first.start()
  expect(await first.submitRequest({ requestId: 'request-a', text: 'same text' })).toMatchObject({ accepted: true })
  await expect.poll(() => first.snapshot().runState).toBe('idle')
  await first.dispose()
  // Model the crash after the Pi user entry was written but before the receipt
  // journal could record consumption. The body need not be available to reconcile.
  const file = join(root, '.mcu-desktop', 'submissions', createHash('sha256').update('test-session').digest('hex'), 'receipts.json')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  expect(saved.receipts[0]).toMatchObject({ state: 'consumed', messageId: expect.any(String) })
  delete saved.receipts[0].messageId
  saved.receipts[0].state = 'accepted'
  writeFileSync(file, JSON.stringify(saved))
  const second = await fixture.open(root, [{ text: 'second' }])
  await second.start()
  expect(await second.submitRequest({ requestId: 'request-a', text: 'same text' })).toMatchObject({ accepted: true, duplicate: true })
  expect(await second.submitRequest({ requestId: 'request-a', text: 'changed text' })).toMatchObject({ accepted: false, submissionError: 'request-conflict' })
  expect(await second.submitRequest({ requestId: 'request-b', text: 'same text' })).toMatchObject({ accepted: true })
  await expect.poll(() => second.snapshot().runState).toBe('idle')
  expect(second.snapshot().coding?.messages.filter(message => message.role === 'user').map(message => message.requestId)).toEqual(['request-a', 'request-b'])
  expect(second.snapshot().coding?.messages.filter(message => message.role === 'user').map(row => row.blocks.find(block => block.type === 'text')))
    .toEqual([expect.objectContaining({ text: 'same text' }), expect.objectContaining({ text: 'same text' })])
})

it('已受理未写入历史时显示恢复记录，确认不会重发原提交', async () => {
  const root = fixture.temp()
  const stateRoot = join(root, '.mcu-desktop')
  persistCodingSessions(stateRoot, [
    { id: 'test-session', name: 'Source', blank: true },
    { id: 'another-session', name: 'Target', blank: true },
  ])
  const pending = { requestId: 'accepted-before-crash', text: 'same text' }
  const first = new CodingSubmissions(stateRoot, 'test-session')
  expect(first.accept(pending, { text: pending.text }, 'follow-up')).toBeDefined()
  const requests: unknown[] = []
  const second = await fixture.open(root, [{ text: 'new' }], { requests })
  await second.start()
  expect(second.snapshot().coding?.queue?.recovery).toMatchObject({
    operation: 'submit', status: 'failed', items: [expect.objectContaining({ text: pending.text, status: 'delivery-unknown' })],
  })
  expect(await second.submitRequest(pending)).toEqual({ accepted: false, submissionError: 'recovery-required' })
  const recovery = second.snapshot().coding!.queue!.recovery!
  expect(await second.removeSession('test-session')).toBe(false)
  expect(readCodingSessionEntries(stateRoot).map(row => row.id)).toEqual(['test-session', 'another-session'])
  expect(second.snapshot().coding?.queue?.recovery).toEqual(recovery)
  expect(await second.acknowledgeQueueRecovery!({ recoveryId: recovery.id, revision: recovery.revision })).toBe(true)
  expect(requests).toHaveLength(0)
  expect(await second.submitRequest({ ...pending, requestId: 'explicit-new-send' })).toMatchObject({ accepted: true })
  await expect.poll(() => second.activeTasks()).toHaveLength(0)
  expect(requests).toHaveLength(1)
  expect(await second.createSession()).toBeTruthy()
  expect(second.snapshot().coding?.queue?.recovery).toBeUndefined()
  expect(await second.submitRequest({ ...pending, requestId: 'explicit-new-send' })).toEqual({ accepted: true })
  await expect.poll(() => second.activeTasks()).toHaveLength(0)
  expect(requests).toHaveLength(2)
})

it('同文的插话和下一轮排队保留各自标识，并关联到模型尝试', async () => {
  const root = fixture.temp()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const requests: unknown[] = []
  const service = await fixture.open(root, [{ text: 'first', waitBeforeFinish: gate }, { text: 'steered' }, { text: 'queued' }], { requests })
  await service.start()
  await service.submitRequest({ requestId: 'first', text: 'start' })
  try {
    await expect.poll(() => requests).toHaveLength(1)
    expect(await service.submitRequest({ requestId: 'later', text: 'same' })).toEqual({ accepted: true })
    expect(await service.submitRequest({ requestId: 'steer', text: 'same', delivery: 'steer' })).toEqual({ accepted: true })
    expect(service.snapshot().coding?.queue?.items.map(item => item.requestId)).toEqual(['steer', 'later'])
  } finally { release() }
  await expect.poll(() => requests).toHaveLength(3)
  await expect.poll(() => service.activeTasks()).toHaveLength(0)
  expect(service.snapshot().coding?.messages.filter(row => row.role === 'user').map(row => row.requestId)).toEqual(['first', 'steer', 'later'])
  const trace = readFileSync(join(root, '.mcu-desktop', 'events', 'test-session', 'events.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line)).filter(row => row.type === 'model.attempt.started')
  expect(trace.map(row => row.payload.requestId)).toEqual(['first', 'steer', 'later'])
  expect(trace[0]?.payload.request).toMatchObject({ version: 2, configuredRoute: { model: 'fake-model', api: 'anthropic-messages' },
    roles: { system: 1, user: 1 }, toolCount: expect.any(Number), historyLeaf: expect.any(String) })
  expect(trace[0]?.payload.request.toolCount).toBeGreaterThan(0)
  expect(trace[1]?.payload.turnId).toBe(trace[0]?.payload.turnId)
  expect(trace[2]?.payload.turnId).not.toBe(trace[0]?.payload.turnId)
})

it('排队正文不随附件 15 分钟过期：恢复项仍提供原文', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const root = fixture.temp()
    const submissions = new CodingSubmissions(join(root, '.mcu-desktop'), 'test-session')
    const row = submissions.accept({ requestId: 'long-turn', text: '正文仍在' }, { text: '正文仍在' }, 'follow-up')!
    vi.setSystemTime(new Date('2026-01-01T00:16:00Z'))
    expect(submissions.payload(row).text).toBe('正文仍在')
    submissions.requireRecovery(row, false)
    expect(submissions.recovery()?.items[0]?.text).toBe('正文仍在')
  } finally { vi.useRealTimers() }
})

it('过期附件不会静默降级为纯正文：投递失败并留下可读恢复项', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const root = fixture.temp()
    const submissions = new CodingSubmissions(join(root, '.mcu-desktop'), 'test-session')
    const display = { text: '附件正文', attachments: [{ kind: 'file' as const,
      attachment: { attachmentId: 'a', name: 'a.txt', bytes: 1 } }] }
    const row = submissions.accept({ requestId: 'attachment-expired', text: '' },
      { text: '', attachment: { text: '', images: [], display } }, 'follow-up')!
    vi.setSystemTime(new Date('2026-01-01T00:16:00Z'))
    expect(() => submissions.payload(row)).toThrow(/expired/u)
    submissions.requireRecovery(row, true)
    expect(submissions.recovery()?.items[0]?.text).toBe('附件正文')
  } finally { vi.useRealTimers() }
})

describe('queue recovery journal', () => {
  it('acknowledges only the current failed recovery without changing its delivery evidence', () => {
    const recovery = {
      id: 'recovery-1', revision: 3, status: 'failed' as const, createdAt: 10, operation: 'edit',
      original: [{ id: 'a', text: 'old', lane: 'follow-up' as const }],
      items: [{ id: 'a', text: 'new', lane: 'follow-up' as const, status: 'delivery-unknown' as const }],
    }
    expect(acknowledgeCodingQueueRecovery(recovery, { recoveryId: 'stale', revision: 3 }, 20)).toBeUndefined()
    expect(acknowledgeCodingQueueRecovery(recovery, { recoveryId: 'recovery-1', revision: 2 }, 20)).toBeUndefined()
    expect(acknowledgeCodingQueueRecovery({ ...recovery, status: 'rebuilding' }, { recoveryId: 'recovery-1', revision: 3 }, 20)).toBeUndefined()
    expect(acknowledgeCodingQueueRecovery(recovery, { recoveryId: 'recovery-1', revision: 3 }, 20)).toEqual({
      ...recovery, revision: 4, acknowledgedAt: 20,
    })
  })

  it('retains older recovery journals that predate acknowledgment revisions', () => {
    const legacy = { id: 'recovery-old', status: 'failed', createdAt: 1, operation: 'edit', original: [], items: [] }
    expect(codingQueueRecoveryAt(legacy, 'recovery')).toEqual({ ...legacy, revision: 1 })
  })

  it('keeps an edited item in its original lane position', async () => {
    const queue = ['first', 'second', 'third']
    const result = await rebuildCodingQueue([
      { id: 'a', text: 'first', lane: 'follow-up' }, { id: 'b', text: 'second', lane: 'follow-up' }, { id: 'c', text: 'third', lane: 'follow-up' },
    ], { itemId: 'b', action: { type: 'edit', text: 'updated' } }, {
      persist: () => undefined, clear: () => { queue.length = 0 },
      enqueue: async item => { queue.push(item.text) }, actual: () => ({ steering: [], followUp: queue }),
    })
    expect(result.accepted).toBe(true)
    expect(queue).toEqual(['first', 'updated', 'third'])
  })

  it('persists before clearing and never replays a possibly delivered entry after failure', async () => {
    const queue = ['one', 'two', 'three']
    const delivered: string[] = []
    const writes: unknown[] = []
    const result = await rebuildCodingQueue([
      { id: 'a', text: 'one', lane: 'follow-up' }, { id: 'b', text: 'two', lane: 'follow-up' }, { id: 'c', text: 'three', lane: 'follow-up' },
    ], { itemId: 'b', action: { type: 'edit', text: 'edited' } }, {
      persist: record => { writes.push(record) },
      clear: () => { expect(writes).toHaveLength(1); queue.length = 0 },
      enqueue: async item => { delivered.push(item.text); if (item.text === 'three') throw new Error('transport lost'); queue.push(item.text) },
      actual: () => ({ steering: [], followUp: queue }),
    })
    expect(result.accepted).toBe(false)
    expect(delivered).toEqual(['one', 'edited', 'three'])
    expect(queue).toEqual(['one', 'edited'])
    expect(result.recovery.items.map(item => [item.text, item.status])).toEqual([['one', 'restored'], ['edited', 'restored'], ['three', 'delivery-unknown']])
    expect(result.recovery.original.map(item => item.text)).toEqual(['one', 'two', 'three'])
  })
  it('does not mutate Pi if the durable journal cannot be written', async () => {
    let cleared = false
    await expect(rebuildCodingQueue([{ id: 'a', text: 'one', lane: 'follow-up' }], { itemId: 'a', action: { type: 'remove' } }, {
      persist: () => { throw new Error('disk full') }, clear: () => { cleared = true }, enqueue: async () => undefined, actual: () => ({ steering: [], followUp: ['one'] }),
    })).rejects.toThrow('disk full')
    expect(cleared).toBe(false)
  })

  it('reports a failed recovery with actual delivery evidence when the final journal write fails', async () => {
    const queue = ['one']
    let writes = 0
    const result = await rebuildCodingQueue([{ id: 'a', text: 'one', lane: 'follow-up' }], { itemId: 'a', action: { type: 'edit', text: 'edited' } }, {
      persist: () => { if (++writes === 2) throw new Error('ENOSPC') },
      clear: () => { queue.length = 0 }, enqueue: async item => { queue.push(item.text) },
      actual: () => ({ steering: [], followUp: queue }),
    })
    expect(result).toMatchObject({ accepted: false, recovery: { status: 'failed', items: [{ text: 'edited', status: 'restored' }] } })
    expect(queue).toEqual(['edited'])
  })
})
