import { codingContextAt, type CodingActionContext } from './coding-context.js'
import { arrayAt, boolAt, enumAt, fail, intAt, optionalAt, recordAt, stringAt, textAt } from './validation.js'

export interface CodingKnowledgePin {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
}

export type KnowledgeEvidenceRef = { readonly source_id: string } & (
  | { readonly sdk_path: string; readonly line: number }
  | { readonly chunk_id: string; readonly section_slug?: string }
  | { readonly section_slug: string }
)

export type CodingKnowledgeAction = { readonly pin: CodingKnowledgePin } & (
  | { readonly kind: 'preview'; readonly request: Record<string, unknown> }
  | { readonly kind: 'source'; readonly binding: 'project' | 'session'; readonly evidenceRef: KnowledgeEvidenceRef; readonly offset?: number }
)
export type CodingKnowledgeRequest = CodingKnowledgeAction & { readonly context: CodingActionContext }

export type CodingKnowledgeResult = { readonly pin: CodingKnowledgePin } & (
  | { readonly kind: 'preview'; readonly matchesSession: boolean; readonly receipt: Record<string, unknown> }
  | { readonly kind: 'source'; readonly label: string; readonly text: string; readonly nextOffset?: number }
)

export function knowledgePinAt(value: unknown, path: string): CodingKnowledgePin {
  const pin = recordAt(value, path)
  const contentFingerprint = stringAt(pin['contentFingerprint'], `${path}.contentFingerprint`)
  if (!/^sha256:[\da-f]{64}$/u.test(contentFingerprint)) fail(`${path}.contentFingerprint`, 'expected a SHA-256 fingerprint')
  return { contentFingerprint, skillId: stringAt(pin['skillId'], `${path}.skillId`, { max: 128 }), version: stringAt(pin['version'], `${path}.version`, { max: 80 }) }
}

export function knowledgeEvidenceAt(value: unknown, path = 'evidenceRef'): KnowledgeEvidenceRef {
  const row = recordAt(value, path)
  const source_id = stringAt(row['source_id'], `${path}.source_id`, { max: 256 })
  const sdk_path = optionalAt(row['sdk_path'], `${path}.sdk_path`, (v, p) => stringAt(v, p, { max: 512 }))
  const chunk_id = optionalAt(row['chunk_id'], `${path}.chunk_id`, (v, p) => stringAt(v, p, { max: 128 }))
  const section_slug = optionalAt(row['section_slug'], `${path}.section_slug`, (v, p) => stringAt(v, p, { max: 256 }))
  if (sdk_path !== undefined) {
    if (chunk_id !== undefined || section_slug !== undefined) fail(path, 'expected a single source locator')
    return { source_id, sdk_path, line: intAt(row['line'], `${path}.line`, { min: 1, max: 10_000_000 }) }
  }
  if (row['line'] !== undefined) fail(path, 'line requires an SDK path')
  if (chunk_id !== undefined) return { source_id, chunk_id, ...(section_slug === undefined ? {} : { section_slug }) }
  if (section_slug !== undefined) return { source_id, section_slug }
  fail(path, 'expected a chunk, section, or SDK locator')
}

export interface KnowledgeEvidence {
  readonly refs: readonly KnowledgeEvidenceRef[]
  readonly missing: boolean
}

export interface KnowledgeQueryEvidence extends KnowledgeEvidence {
  readonly pin: CodingKnowledgePin
}

export function knowledgeQueryEvidenceAt(value: unknown, path: string): KnowledgeQueryEvidence {
  const row = recordAt(value, path)
  const refs = arrayAt(row['refs'], `${path}.refs`, knowledgeEvidenceAt)
  if (refs.length > 32) fail(path, 'too many evidence references')
  return { refs, missing: boolAt(row['missing'], `${path}.missing`), pin: knowledgePinAt(row['pin'], `${path}.pin`) }
}

export function collectKnowledgeEvidence(receipt: Record<string, unknown>): KnowledgeEvidence {
  const refs = new Map<string, KnowledgeEvidenceRef>()
  let missing = false
  let remaining = 20_000
  function visit(value: unknown, depth: number): void {
    if (depth > 24 || --remaining < 0 || typeof value !== 'object' || value === null) return
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1)
      return
    }
    const row = value as Record<string, unknown>
    const status = row['evidence_status']
    if (status === 'missing' || (typeof status === 'object' && status !== null
      && Object.values(status).includes('missing'))) missing = true
    const locators = row['evidence_refs']
    const groups = Array.isArray(locators) ? [locators] : typeof locators === 'object' && locators !== null
      ? Object.values(locators).filter(Array.isArray) : []
    for (const group of groups) {
      for (const raw of group) {
        if (refs.size === 32 || --remaining < 0) break
        try {
          const ref = knowledgeEvidenceAt(raw)
          refs.set(JSON.stringify(ref), ref)
        } catch { /* An unrecognized locator cannot open a source. */ }
      }
    }
    for (const [key, item] of Object.entries(row)) if (key !== 'evidence_refs' && key !== 'evidence_status') visit(item, depth + 1)
  }
  visit(receipt, 0)
  return { refs: [...refs.values()], missing }
}

export function codingKnowledgeRequestAt(value: unknown): CodingKnowledgeRequest {
  const row = recordAt(value, 'params')
  const context = codingContextAt(row['context'], 'params.context')
  const kind = enumAt(row['kind'], 'params.kind', ['preview', 'source'])
  const pin = knowledgePinAt(row['pin'], 'params.pin')
  if (kind === 'preview') return { kind, context, pin, request: recordAt(row['request'], 'params.request') }
  const offset = optionalAt(row['offset'], 'params.offset', (v, p) => intAt(v, p, { min: 0, max: 10_000_000 }))
  return { kind, context, pin, binding: enumAt(row['binding'], 'params.binding', ['project', 'session']),
    evidenceRef: knowledgeEvidenceAt(row['evidenceRef'], 'params.evidenceRef'), ...(offset === undefined ? {} : { offset }) }
}

export function codingKnowledgeResultAt(value: unknown): CodingKnowledgeResult {
  const row = recordAt(value, 'result')
  const kind = enumAt(row['kind'], 'result.kind', ['preview', 'source'])
  const pin = knowledgePinAt(row['pin'], 'result.pin')
  if (kind === 'preview') return { kind, pin, matchesSession: boolAt(row['matchesSession'], 'result.matchesSession'), receipt: recordAt(row['receipt'], 'result.receipt') }
  const nextOffset = optionalAt(row['nextOffset'], 'result.nextOffset', (v, p) => intAt(v, p, { min: 1, max: 10_000_000 }))
  return { kind, pin, label: stringAt(row['label'], 'result.label', { max: 1024 }), text: textAt(row['text'], 'result.text'),
    ...(nextOffset === undefined ? {} : { nextOffset }) }
}
