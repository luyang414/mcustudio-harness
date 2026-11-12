import { arrayAt, boolAt, child, enumAt, idAt, intAt, recordAt, stringAt } from './validation.js'

const categories = ['task-result', 'instruction-following', 'product-interaction', 'service-stability', 'resource-cost', 'security-privacy-permission', 'other'] as const
export interface CodingFeedbackItem {
  readonly messageId: string
  readonly rating: 'positive' | 'negative'
  readonly note?: string
  readonly category?: string
  readonly version: string
  readonly createdAt: number
  readonly updatedAt: number
}
export type CodingFeedbackRequest =
  | { readonly kind: 'list' }
  | { readonly kind: 'session'; readonly note?: string; readonly category?: string }
  | { readonly kind: 'put'; readonly messageId: string; readonly rating: 'positive' | 'negative'; readonly ifVersion: string | null; readonly note?: string; readonly category?: string }
  | { readonly kind: 'delete'; readonly messageId: string; readonly ifVersion: string }
export interface CodingFeedbackResult {
  readonly items?: readonly CodingFeedbackItem[]
  readonly item?: CodingFeedbackItem | null
  readonly conflict?: boolean
}
function optionalText(row: Record<string, unknown>, path: string) {
  return {
    ...(row['note'] === undefined ? {} : { note: stringAt(row['note'], child(path, 'note'), { min: 1, max: 8000 }) }),
    ...(row['category'] === undefined ? {} : { category: enumAt(row['category'], child(path, 'category'), categories) }),
  }
}
export function codingFeedbackAt(value: unknown, path: string): CodingFeedbackRequest {
  const row = recordAt(value, path)
  const kind = enumAt(row['kind'], child(path, 'kind'), ['list', 'session', 'put', 'delete'])
  if (kind === 'list') return { kind }
  if (kind === 'session') return { kind, ...optionalText(row, path) }
  const messageId = idAt(row['messageId'], child(path, 'messageId'))
  if (kind === 'delete') return { kind, messageId, ifVersion: idAt(row['ifVersion'], child(path, 'ifVersion')) }
  return { kind, messageId, rating: enumAt(row['rating'], child(path, 'rating'), ['positive', 'negative']),
    ifVersion: row['ifVersion'] === null ? null : idAt(row['ifVersion'], child(path, 'ifVersion')), ...optionalText(row, path) }
}
export function codingFeedbackItemAt(value: unknown, path: string): CodingFeedbackItem {
  const row = recordAt(value, path)
  return { messageId: idAt(row['messageId'], child(path, 'messageId')), rating: enumAt(row['rating'], child(path, 'rating'), ['positive', 'negative']),
    version: idAt(row['version'], child(path, 'version')), createdAt: intAt(row['createdAt'], child(path, 'createdAt'), { min: 0 }), updatedAt: intAt(row['updatedAt'], child(path, 'updatedAt'), { min: 0 }), ...optionalText(row, path) }
}
export function codingFeedbackResultAt(value: unknown, path: string): CodingFeedbackResult {
  const row = recordAt(value, path)
  return { ...(row['items'] === undefined ? {} : { items: arrayAt(row['items'], child(path, 'items'), codingFeedbackItemAt) }),
    ...(row['item'] === undefined ? {} : { item: row['item'] === null ? null : codingFeedbackItemAt(row['item'], child(path, 'item')) }),
    ...(row['conflict'] === undefined ? {} : { conflict: boolAt(row['conflict'], child(path, 'conflict')) }) }
}
