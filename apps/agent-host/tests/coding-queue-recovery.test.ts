import { describe, it, expect } from 'vitest'
import { acknowledgeCodingQueueRecovery, rebuildCodingQueue } from '../src/coding-queue-recovery.js'
import { codingQueueRecoveryAt } from '../../../packages/desktop-protocol/src/coding-queue.js'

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
