import { describe, expect, it } from 'vitest'
import type { CodingQueueRecovery, CodingView, DesktopView } from '@agent-desktop/desktop-protocol'
import { sessionProjection, SessionJournal } from '../src/adapters/desktop-client/projection'
import { acknowledgeQueueRecovery, copyQueueRecoveryOriginal, queueRecoveryLocksQueue, queueRecoveryPanelView } from '../../../../vendor/dsh-frontend/source/packages/client/ui-conversation/src/client/queue/queue-recovery.ts'

const recovery: CodingQueueRecovery = {
  id: 'recovery-1', revision: 1, status: 'failed', operation: 'edit', createdAt: 10,
  original: [{ id: 'one', text: 'original\nmessage', lane: 'follow-up' }, { id: 'two', text: 'second original', lane: 'steer' }],
  items: [{ id: 'one', text: 'edited message', lane: 'follow-up', status: 'restored' },
    { id: 'two', text: 'second original', lane: 'steer', status: 'delivery-unknown' },
    { id: 'three', text: 'never attempted', lane: 'follow-up', status: 'not-restored' }],
}
const coding: CodingView = { workspaceRoot: 'C:/a', workspaceId: 'w', sessionId: 's', messages: [], toolCalls: [], permissionMode: 'read-only', queue: { items: [], recovery } }

describe('DSH queue recovery', () => {
  it('retains the durable record and original texts on both live projection and fresh journal snapshots', () => {
    expect(sessionProjection(coding).values.inbox).toMatchObject({ localQueueRecovery: recovery })
    for (let reconnect = 0; reconnect < 2; reconnect++) {
      const frame = new SessionJournal().update(JSON.parse(JSON.stringify(coding)) as CodingView)[0]
      expect(frame?.type === 'snapshot' && frame.projections.values.inbox).toMatchObject({ localQueueRecovery: recovery })
    }
    expect(sessionProjection({ ...coding, queue: { items: [] } }).values.inbox).not.toHaveProperty('localQueueRecovery')
  })
  it('labels queue presence separately from delivery certainty and keeps unknown rows non-replayable', () => {
    expect(queueRecoveryLocksQueue(recovery)).toBe(true)
    expect(queueRecoveryLocksQueue({ ...recovery, acknowledgedAt: 20 })).toBe(false)
    expect(queueRecoveryLocksQueue({ ...recovery, status: 'recovered' })).toBe(false)
    expect(queueRecoveryLocksQueue({ ...recovery, status: 'rebuilding' })).toBe(true)
  })
  it('provides the panel with original and attempted text, all statuses, and only the safe actions', () => {
    const panel = queueRecoveryPanelView(recovery)
    expect(panel).toMatchObject({ heading: '队列操作已锁定', locked: true, canAcknowledge: true, canCopy: true })
    expect(panel.deliveryNotice).toContain('不代表已送达')
    expect(panel.entries.map(row => [row.originalText, row.attemptedText, row.label, row.deliveryKnown])).toEqual([
      ['original\nmessage', 'edited message', '已恢复到队列', false],
      ['second original', 'second original', '送达状态未知', false],
      [undefined, 'never attempted', '未恢复', false],
    ])
    expect(queueRecoveryPanelView({ ...recovery, acknowledgedAt: 20 })).toMatchObject({ locked: false, canAcknowledge: false, canCopy: true })
    expect(queueRecoveryPanelView({ ...recovery, status: 'rebuilding' })).toMatchObject({ locked: true, canAcknowledge: false })
  })
  it('acknowledges only the active session recovery id and revision', async () => {
    const codingView = { hostInstanceId: 'host', snapshot: { coding: { workspaceId: 'w', sessionId: 's', queue: { items: [], recovery } } } } as unknown as DesktopView
    const codingAction = async (input: unknown) => { calls.push(input); return { sessionId: 's' } }
    const calls: unknown[] = []
    await acknowledgeQueueRecovery({ getView: async () => codingView, codingAction }, 'w:s', recovery)
    expect(calls).toEqual([{ kind: 'acknowledgeQueueRecovery', context: { hostInstanceId: 'host', workspaceId: 'w', sessionId: 's' }, recoveryId: 'recovery-1', revision: 1 }])
    await expect(acknowledgeQueueRecovery({ getView: async () => ({ ...codingView, snapshot: { coding: { workspaceId: 'w', sessionId: 's', queue: { items: [], recovery: { ...recovery, revision: 2 } } } } } as unknown as DesktopView), codingAction }, 'w:s', recovery)).rejects.toThrow(/记录已变化/u)
    expect(calls).toHaveLength(1)
  })
  it('copies original text only through Host clipboard acceptance and rejects oversized writes', async () => {
    const copies: string[] = []
    await copyQueueRecoveryOriginal({ writeClipboard: async text => { copies.push(text); return true } }, recovery)
    expect(copies).toEqual(['original\nmessage\n\nsecond original'])
    await expect(copyQueueRecoveryOriginal({ writeClipboard: async () => false }, recovery)).rejects.toThrow()
    await expect(copyQueueRecoveryOriginal({ writeClipboard: async text => { copies.push(text); return true } }, {
      ...recovery, original: [{ id: 'oversized', lane: 'follow-up', text: 'x'.repeat(256 * 1024 + 1) }],
    })).rejects.toThrow()
    expect(copies).toHaveLength(1)
  })
})
