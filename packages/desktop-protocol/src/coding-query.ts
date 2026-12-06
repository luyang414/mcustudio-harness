import { codingContextAt, type CodingActionContext } from './coding-context.js'
import type { CodingJournalRecord } from './journal.js'
import { MAX_PROMPT_CHARS } from './constants.js'
import { arrayAt, boolAt, child, enumAt, fail, idAt, intAt, optionalAt, pathAt, recordAt, stringAt } from './validation.js'

export interface CodingSessionReference { readonly workspaceId: string; readonly sessionId: string }
export interface CodingRecordContentRef { readonly seq: number; readonly recordId: string }
export const RECORD_CONTENT_PAGE_CHARS = 16_384
export type CodingQuery = { readonly context: CodingActionContext } & (
  | ({ readonly kind: 'recordContent'; readonly offset?: number; readonly limit?: number; readonly revision?: string; readonly userTextOnly?: boolean } & CodingRecordContentRef)
  | { readonly kind: 'history'; readonly workspaceId?: string; readonly sessionId?: string; readonly cursor?: string; readonly generation?: string; readonly beforeSeq?: number; readonly throughSeq?: number; readonly limit?: number }
  | { readonly kind: 'search'; readonly query: string; readonly limit?: number }
  | { readonly kind: 'skills'; readonly refresh?: boolean }
  | { readonly kind: 'referenceCandidates'; readonly query: string; readonly limit?: number }
  | { readonly kind: 'resolveReferences'; readonly references: readonly CodingSessionReference[]; readonly maxChars?: number }
)
export type CodingQueryErrorCode = 'not-found' | 'unreadable' | 'invalid-log' | 'scan-limit' | 'cancelled' | 'cursor-invalid' | 'invalid-query' | 'unavailable'
export interface CodingQueryFailure { readonly kind: 'error'; readonly code: CodingQueryErrorCode; readonly message: string }
export interface CodingQuerySource extends CodingSessionReference { readonly workspaceName: string; readonly title: string }
export interface CodingSkillView {
  readonly name: string; readonly description: string; readonly filePath: string; readonly disableModelInvocation: boolean
  readonly command: string; readonly source: 'project' | 'global' | 'path'
}
export interface CodingPromptTemplateReference {
  readonly name: string
  readonly filePath: string
  readonly revision: string
}

export function codingPromptTemplateReferenceAt(value: unknown, path: string): CodingPromptTemplateReference {
  const row = recordAt(value, path)
  const name = stringAt(row['name'], child(path, 'name'), { min: 1, max: 4096 })
  const revision = stringAt(row['revision'], child(path, 'revision'), { min: 64, max: 64 })
  if (!/^[a-f0-9]{64}$/u.test(revision)) fail(child(path, 'revision'), 'invalid template revision')
  return { name, filePath: pathAt(row['filePath'], child(path, 'filePath')), revision }
}

export interface CodingSkillCatalog {
  readonly version: string; readonly skills: readonly CodingSkillView[]
  readonly diagnostics: readonly { readonly type: 'warning' | 'error' | 'collision'; readonly message: string; readonly path?: string }[]
  readonly promptTemplates?: readonly CodingPromptTemplateReference[]
}
export type CodingQueryResult =
  | CodingQueryFailure
  | ({ readonly kind: 'recordContent'; readonly revision: string; readonly text: string; readonly offset: number; readonly totalChars: number; readonly hasMore: boolean; readonly nextOffset?: number } & CodingRecordContentRef)
  | { readonly kind: 'history'; readonly generation: string; readonly cursor: string; readonly records: readonly CodingJournalRecord[]; readonly hasMore: boolean; readonly throughSeq: number; readonly nextBeforeSeq?: number }
  | { readonly kind: 'search'; readonly items: readonly (CodingQuerySource & { readonly snippet: string })[]; readonly hasMore: boolean; readonly scanLimited?: boolean; readonly readErrors?: boolean; readonly errors: readonly (CodingSessionReference & { readonly code: CodingQueryErrorCode })[] }
  | ({ readonly kind: 'skills' } & CodingSkillCatalog)
  | { readonly kind: 'referenceCandidates'; readonly items: readonly (CodingQuerySource & { readonly mention: string; readonly createdAt: number; readonly updatedAt?: number })[]; readonly hasMore: boolean }
  | { readonly kind: 'resolveReferences'; readonly text: string; readonly sources: readonly (CodingQuerySource & { readonly truncated: boolean })[] }

const optionalId = (row: Record<string, unknown>, name: string, path: string) => optionalAt(row[name], child(path, name), idAt)
const optionalNumber = (row: Record<string, unknown>, name: string, path: string, min = 0, max = Number.MAX_SAFE_INTEGER) => optionalAt(row[name], child(path, name), (value, at) => intAt(value, at, { min, max }))
const referenceAt = (value: unknown, path: string): CodingSessionReference => {
  const row = recordAt(value, path)
  for (const key of Object.keys(row)) if (key !== 'workspaceId' && key !== 'sessionId') fail(child(path, key), 'unsupported reference field')
  return { workspaceId: idAt(row['workspaceId'], child(path, 'workspaceId')), sessionId: idAt(row['sessionId'], child(path, 'sessionId')) }
}
export function codingQueryAt(value: unknown, path = 'query'): CodingQuery {
  const row = recordAt(value, path)
  const kind = enumAt(row['kind'], child(path, 'kind'), ['recordContent', 'history', 'search', 'skills', 'referenceCandidates', 'resolveReferences'])
  const context = codingContextAt(row['context'], child(path, 'context'))
  const fields = { recordContent: ['seq', 'recordId', 'offset', 'limit', 'revision', 'userTextOnly'], history: ['workspaceId', 'sessionId', 'cursor', 'generation', 'beforeSeq', 'throughSeq', 'limit'], search: ['query', 'limit'], skills: ['refresh'], referenceCandidates: ['query', 'limit'], resolveReferences: ['references', 'maxChars'] }[kind]
  for (const key of Object.keys(row)) if (!['kind', 'context', ...fields].includes(key)) fail(child(path, key), 'unsupported query field')
  if (kind === 'recordContent') {
    const seq = intAt(row['seq'], child(path, 'seq'), { min: 0 })
    const recordId = stringAt(row['recordId'], child(path, 'recordId'), { max: 4096 })
    const offset = optionalNumber(row, 'offset', path), limit = optionalNumber(row, 'limit', path, 1, RECORD_CONTENT_PAGE_CHARS)
    const revision = optionalId(row, 'revision', path)
    if ((offset ?? 0) > 0 && revision === undefined) fail(child(path, 'revision'), 'revision required for continuation')
    return { kind, context, seq, recordId, ...(offset === undefined ? {} : { offset }), ...(limit === undefined ? {} : { limit }), ...(revision === undefined ? {} : { revision }),
      ...(row['userTextOnly'] === undefined ? {} : { userTextOnly: boolAt(row['userTextOnly'], child(path, 'userTextOnly')) }) }
  }
  if (kind === 'skills') return { kind, context, ...(row['refresh'] === undefined ? {} : { refresh: boolAt(row['refresh'], child(path, 'refresh')) }) }
  if (kind === 'resolveReferences') {
    const references = arrayAt(row['references'], child(path, 'references'), referenceAt)
    if (references.length < 1 || references.length > 4 || new Set(references.map(item => JSON.stringify(item))).size !== references.length) fail(child(path, 'references'), 'expected 1-4 unique references')
    const maxChars = optionalNumber(row, 'maxChars', path, 0, MAX_PROMPT_CHARS)
    return { kind, context, references, ...(maxChars === undefined ? {} : { maxChars }) }
  }
  if (kind === 'search' || kind === 'referenceCandidates') {
    const query = stringAt(row['query'], child(path, 'query'), { min: 0, max: 256 }).trim()
    const limit = optionalNumber(row, 'limit', path, 1, kind === 'search' ? 100 : 50)
    return { kind, context, query, ...(limit === undefined ? {} : { limit }) }
  }
  const workspaceId = optionalId(row, 'workspaceId', path), sessionId = optionalId(row, 'sessionId', path), generation = optionalId(row, 'generation', path)
  const cursor = optionalAt(row['cursor'], child(path, 'cursor'), (value, at) => stringAt(value, at, { max: 2048 }))
  const beforeSeq = optionalNumber(row, 'beforeSeq', path), throughSeq = optionalNumber(row, 'throughSeq', path, -1), limit = optionalNumber(row, 'limit', path, 1, 200)
  return { kind, context, ...(workspaceId === undefined ? {} : { workspaceId }), ...(sessionId === undefined ? {} : { sessionId }), ...(generation === undefined ? {} : { generation }), ...(cursor === undefined ? {} : { cursor }), ...(beforeSeq === undefined ? {} : { beforeSeq }), ...(throughSeq === undefined ? {} : { throughSeq }), ...(limit === undefined ? {} : { limit }) }
}
const errorCodes = ['not-found', 'unreadable', 'invalid-log', 'scan-limit', 'cancelled', 'cursor-invalid', 'invalid-query', 'unavailable'] as const
const sourceAt = (value: unknown, path: string): CodingQuerySource => {
  const row = recordAt(value, path)
  return { workspaceId: idAt(row['workspaceId'], child(path, 'workspaceId')), sessionId: idAt(row['sessionId'], child(path, 'sessionId')), workspaceName: stringAt(row['workspaceName'], child(path, 'workspaceName'), { max: 4096 }), title: stringAt(row['title'], child(path, 'title'), { max: 256 }) }
}
export function codingQueryResultAt(value: unknown, path = 'result'): CodingQueryResult {
  const row = recordAt(value, path)
  const kind = enumAt(row['kind'], child(path, 'kind'), ['error', 'recordContent', 'history', 'search', 'skills', 'referenceCandidates', 'resolveReferences'])
  if (kind === 'error') return { kind, code: enumAt(row['code'], child(path, 'code'), errorCodes), message: stringAt(row['message'], child(path, 'message'), { max: 2048 }) }
  if (kind === 'recordContent') {
    const seq = intAt(row['seq'], child(path, 'seq'), { min: 0 })
    const recordId = stringAt(row['recordId'], child(path, 'recordId'), { max: 4096 }), revision = idAt(row['revision'], child(path, 'revision'))
    const text = stringAt(row['text'], child(path, 'text'), { min: 0, max: RECORD_CONTENT_PAGE_CHARS })
    const offset = intAt(row['offset'], child(path, 'offset'), { min: 0 }), totalChars = intAt(row['totalChars'], child(path, 'totalChars'), { min: 0 })
    const hasMore = boolAt(row['hasMore'], child(path, 'hasMore')), nextOffset = optionalNumber(row, 'nextOffset', path)
    if (offset + text.length > totalChars || hasMore !== (offset + text.length < totalChars)
      || hasMore && (text.length === 0 || nextOffset !== offset + text.length) || !hasMore && nextOffset !== undefined) fail(path, 'inconsistent content page')
    return { kind, seq, recordId, revision, text, offset, totalChars, hasMore, ...(nextOffset === undefined ? {} : { nextOffset }) }
  }
  if (kind === 'history') {
    const records = arrayAt(row['records'], child(path, 'records'), (value, at) => {
      const record = recordAt(value, at), event = recordAt(record['event'], child(at, 'event'))
      return { type: 'event' as const, event: {
        seq: intAt(event['seq'], child(at + '.event', 'seq'), { min: 0 }),
        type: stringAt(event['type'], child(at + '.event', 'type'), { min: 1, max: 128 }),
        time: intAt(event['time'], child(at + '.event', 'time'), { min: 0 }),
        data: recordAt(event['data'], child(at + '.event', 'data')),
        ...(event['surfaceOp'] === undefined ? {} : { surfaceOp: enumAt(event['surfaceOp'], child(at + '.event', 'surfaceOp'), ['append'] as const) }),
      } }
    })
    if (records.length > 200) fail(path, 'history page too large')
    const nextBeforeSeq = optionalNumber(row, 'nextBeforeSeq', path)
    return { kind, records, generation: idAt(row['generation'], child(path, 'generation')), cursor: stringAt(row['cursor'], child(path, 'cursor'), { max: 2048 }), hasMore: boolAt(row['hasMore'], child(path, 'hasMore')), throughSeq: intAt(row['throughSeq'], child(path, 'throughSeq'), { min: -1 }), ...(nextBeforeSeq === undefined ? {} : { nextBeforeSeq }) }
  }
  if (kind === 'skills') return { kind, version: idAt(row['version'], child(path, 'version')), skills: arrayAt(row['skills'], child(path, 'skills'), (value, at) => {
    const skill = recordAt(value, at)
    return { name: idAt(skill['name'], child(at, 'name')), description: stringAt(skill['description'], child(at, 'description'), { min: 0, max: 8192 }), filePath: pathAt(skill['filePath'], child(at, 'filePath')), disableModelInvocation: boolAt(skill['disableModelInvocation'], child(at, 'disableModelInvocation')), command: stringAt(skill['command'], child(at, 'command'), { max: 256 }), source: enumAt(skill['source'], child(at, 'source'), ['project', 'global', 'path']) }
  }), diagnostics: arrayAt(row['diagnostics'], child(path, 'diagnostics'), (value, at) => { const diagnostic = recordAt(value, at); const file = optionalAt(diagnostic['path'], child(at, 'path'), pathAt); return { type: enumAt(diagnostic['type'], child(at, 'type'), ['warning', 'error', 'collision']), message: stringAt(diagnostic['message'], child(at, 'message'), { max: 8192 }), ...(file === undefined ? {} : { path: file }) } }),
    ...(row['promptTemplates'] === undefined ? {} : { promptTemplates: arrayAt(row['promptTemplates'], child(path, 'promptTemplates'), codingPromptTemplateReferenceAt) }),
  }
  if (kind === 'search') {
    const items = arrayAt(row['items'], child(path, 'items'), (value, at) => ({ ...sourceAt(value, at), snippet: stringAt(recordAt(value, at)['snippet'], child(at, 'snippet'), { min: 0, max: 500 }) }))
    if (items.length > 100) fail(path, 'search result too large')
    const scanLimited = optionalAt(row['scanLimited'], child(path, 'scanLimited'), boolAt)
    const readErrors = optionalAt(row['readErrors'], child(path, 'readErrors'), boolAt)
    return { kind, items, hasMore: boolAt(row['hasMore'], child(path, 'hasMore')), ...(scanLimited === undefined ? {} : { scanLimited }), ...(readErrors === undefined ? {} : { readErrors }),
      errors: arrayAt(row['errors'], child(path, 'errors'), (value, at) => { const error = recordAt(value, at); return { workspaceId: idAt(error['workspaceId'], child(at, 'workspaceId')), sessionId: idAt(error['sessionId'], child(at, 'sessionId')), code: enumAt(error['code'], child(at, 'code'), errorCodes) } }) }
  }
  if (kind === 'referenceCandidates') {
    const items = arrayAt(row['items'], child(path, 'items'), (value, at) => { const item = recordAt(value, at); const createdAt = intAt(item['createdAt'], child(at, 'createdAt'), { min: 0 }); const updatedAt = optionalNumber(item, 'updatedAt', at); return { ...sourceAt(value, at), mention: stringAt(item['mention'], child(at, 'mention'), { max: 2048 }), createdAt, ...(updatedAt === undefined ? {} : { updatedAt }) } })
    if (items.length > 50) fail(path, 'reference result too large')
    return { kind, items, hasMore: boolAt(row['hasMore'], child(path, 'hasMore')) }
  }
  return { kind, text: stringAt(row['text'], child(path, 'text'), { min: 0, max: MAX_PROMPT_CHARS }), sources: arrayAt(row['sources'], child(path, 'sources'), (value, at) => ({ ...sourceAt(value, at), truncated: boolAt(recordAt(value, at)['truncated'], child(at, 'truncated')) })) }
}
