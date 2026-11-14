import { arrayAt, child, enumAt, idAt, intAt, recordAt, textAt } from './validation.js'
export interface CodingQueueEntry { readonly id: string; readonly text: string; readonly lane: 'follow-up' | 'steer'; readonly requestId?: string }
export interface CodingQueueRecovery {
  readonly id: string; readonly revision: number; readonly status: 'rebuilding' | 'failed' | 'recovered'; readonly createdAt: number
  readonly acknowledgedAt?: number
  readonly operation: string
  readonly original: readonly CodingQueueEntry[]
  readonly items: readonly (CodingQueueEntry & { readonly status: 'restored' | 'not-restored' | 'delivery-unknown' })[]
}
export function codingQueueEntryAt(value: unknown, path: string): CodingQueueEntry {
  const row = recordAt(value, path)
  return { id: idAt(row['id'], child(path, 'id')), text: textAt(row['text'], child(path, 'text')), lane: enumAt(row['lane'], child(path, 'lane'), ['follow-up', 'steer']),
    ...(row['requestId'] === undefined ? {} : { requestId: idAt(row['requestId'], child(path, 'requestId')) }) }
}
export function codingQueueRecoveryAt(value: unknown, path: string): CodingQueueRecovery {
  const row = recordAt(value, path)
  return { id: idAt(row['id'], child(path, 'id')), revision: row['revision'] === undefined ? 1 : intAt(row['revision'], child(path, 'revision'), { min: 1 }),
    status: enumAt(row['status'], child(path, 'status'), ['rebuilding', 'failed', 'recovered']),
    createdAt: intAt(row['createdAt'], child(path, 'createdAt'), { min: 0 }),
    ...(row['acknowledgedAt'] === undefined ? {} : { acknowledgedAt: intAt(row['acknowledgedAt'], child(path, 'acknowledgedAt'), { min: 0 }) }),
    operation: textAt(row['operation'], child(path, 'operation')), original: arrayAt(row['original'], child(path, 'original'), codingQueueEntryAt),
    items: arrayAt(row['items'], child(path, 'items'), (value, where) => { const item = recordAt(value, where); return { ...codingQueueEntryAt(value, where), status: enumAt(item['status'], child(where, 'status'), ['restored', 'not-restored', 'delivery-unknown']) } }) }
}
