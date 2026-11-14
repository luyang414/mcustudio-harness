import { randomUUID } from 'node:crypto'
import type { CodingQueueEntry, CodingQueueRecovery } from '@agent-desktop/desktop-protocol'
import type { CodingQueueAction } from '@agent-desktop/desktop-protocol'
export const QUEUE_RECOVERY_METADATA = 'desktop.queue-recovery'

/** Pi has no atomic replacement or delivery receipts. Never roll back by replaying uncertain writes. */
export async function rebuildCodingQueue(original: readonly CodingQueueEntry[], operation: { itemId: string; action: CodingQueueAction }, adapter: {
  persist: (record: CodingQueueRecovery) => void
  clear: () => void
  enqueue: (entry: CodingQueueEntry) => Promise<unknown>
  actual: () => { steering: readonly string[]; followUp: readonly string[] }
}): Promise<{ accepted: boolean; recovery: CodingQueueRecovery }> {
  const target = original.find(item => item.id === operation.itemId)!
  const editText = operation.action.type === 'edit' ? operation.action.text : undefined
  let desired = original.map(item => ({ ...item }))
  if (operation.action.type === 'remove') desired = desired.filter(item => item.id !== operation.itemId)
  if (editText !== undefined) desired = desired.map(item => item.id === operation.itemId ? { ...target, text: editText } : item)
  if (operation.action.type === 'steer') {
    desired = desired.filter(item => item.id !== operation.itemId)
    desired.push({ ...target, lane: 'steer' })
    desired.sort((left, right) => Number(right.lane === 'steer') - Number(left.lane === 'steer'))
  }
  const journal: CodingQueueRecovery = { id: randomUUID(), revision: 1, status: 'rebuilding', createdAt: Date.now(), operation: operation.action.type, original: original.map(row => ({ ...row })), items: desired.map(row => ({ ...row, status: 'not-restored' })) }
  adapter.persist(journal)
  const attempted = new Set<number>()
  let failed = false
  try {
    adapter.clear()
    for (let index = 0; index < desired.length; index++) {
      const row = desired[index]!
      const snapshot = adapter.actual()
      const before = { steering: [...snapshot.steering], followUp: [...snapshot.followUp] }
      attempted.add(index)
      await adapter.enqueue(row)
      const after = adapter.actual()
      const previousLane = row.lane === 'steer' ? before.steering : before.followUp
      const currentLane = row.lane === 'steer' ? after.steering : after.followUp
      const otherBefore = row.lane === 'steer' ? before.followUp : before.steering
      const otherAfter = row.lane === 'steer' ? after.followUp : after.steering
      if (currentLane.length !== previousLane.length + 1 || previousLane.some((text, at) => text !== currentLane[at]) || JSON.stringify(otherBefore) !== JSON.stringify(otherAfter)) { failed = true; break }
      // Pi may expand a prompt template; acknowledge the actual newly appended text, not our input spelling.
      desired[index] = { ...row, text: currentLane.at(-1)! }
    }
  } catch { failed = true }
  const actual = adapter.actual()
  const remaining = new Map<string, number>()
  for (const [lane, texts] of [['steer', actual.steering], ['follow-up', actual.followUp]] as const) for (const text of texts) { const key = lane + '\0' + text; remaining.set(key, (remaining.get(key) ?? 0) + 1) }
  const items = desired.map((row, index) => {
    const key = row.lane + '\0' + row.text
    const count = remaining.get(key) ?? 0
    if (count > 0) { remaining.set(key, count - 1); return { ...row, status: 'restored' as const } }
    return { ...row, status: attempted.has(index) ? 'delivery-unknown' as const : 'not-restored' as const }
  })
  // Expansion or concurrent consumption means the replacement cannot be confirmed, even without a thrown error.
  const accepted = !failed && items.every(item => item.status === 'restored') && [...remaining.values()].every(count => count === 0)
  const recovery: CodingQueueRecovery = { ...journal, revision: journal.revision + 1, status: accepted ? 'recovered' : 'failed', items }
  try { adapter.persist(recovery) }
  catch {
    // Pi has already changed. Keep the actual delivery evidence available for an explicit durable acknowledgment.
    return { accepted: false, recovery: { ...recovery, status: 'failed' } }
  }
  return { accepted, recovery }
}

export function acknowledgeCodingQueueRecovery(current: CodingQueueRecovery | undefined, input: { recoveryId: string; revision: number }, acknowledgedAt: number): CodingQueueRecovery | undefined {
  if (current === undefined || current.id !== input.recoveryId || current.revision !== input.revision
    || current.status !== 'failed' || current.acknowledgedAt !== undefined) return undefined
  return { ...current, revision: current.revision + 1, acknowledgedAt }
}
