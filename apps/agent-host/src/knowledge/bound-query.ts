import { readProjectClockInputs, type KnowledgeSkillPin, type KnowledgeSnapshot } from './project-lock.js'
import { buildKnowledgeQueryBundle, runKnowledgeQuery, type KnowledgeQueryReceipt } from './query-executor.js'
import { readKnowledgeReviews, reviewedForQuery } from './review.js'
import type { KnowledgeSkillStore } from './skill-store.js'

export function sameKnowledgePin(left: KnowledgeSkillPin | undefined, right: KnowledgeSkillPin): boolean {
  return left?.skillId === right.skillId && left.version === right.version && left.contentFingerprint === right.contentFingerprint
}

export function installedKnowledgePin(store: KnowledgeSkillStore, pin: KnowledgeSkillPin) {
  const entry = store.get(pin.skillId, pin.version)
  if (entry === undefined || entry.contentFingerprint !== pin.contentFingerprint) {
    throw new Error(`knowledge_skill_unavailable: ${pin.skillId}@${pin.version}`)
  }
  return entry
}

interface BoundQuery {
  readonly store: KnowledgeSkillStore
  readonly reviewFile: string
  readonly workspaceRoot: string
  readonly binding: KnowledgeSnapshot
  readonly pin: KnowledgeSkillPin
  readonly request: Record<string, unknown>
  readonly preview?: boolean
  readonly signal?: AbortSignal
  readonly allowed: () => boolean
}

function withProjectClock(request: Record<string, unknown>, workspaceRoot: string, part: string, packageName: string): Record<string, unknown> {
  const action = request['action']
  if (action !== 'rcc' && action !== 'resolve' && action !== 'verify') return request
  const clock = request['clock']
  if (clock === undefined && action === 'rcc' && request['includeFrequency'] === false) return request
  if (clock !== undefined && (clock === null || typeof clock !== 'object' || Array.isArray(clock) || Object.hasOwn(clock, 'values'))) {
    return request
  }
  const inputs = readProjectClockInputs(workspaceRoot, part, packageName)
  if (inputs === undefined || Object.keys(inputs.values).length === 0) return request
  return { ...request, clock: { ...clock, values: inputs.values } }
}

export async function executeBoundKnowledgeQuery({ store, reviewFile, workspaceRoot, binding, pin, request, preview, signal, allowed }: BoundQuery): Promise<KnowledgeQueryReceipt> {
  signal?.throwIfAborted()
  if (!allowed()) throw new Error('knowledge_query_permission: a writable MCU session is required')
  const entry = installedKnowledgePin(store, pin)
  if (!entry.authorization.execute) throw new Error(`knowledge_query_not_authorized: ${pin.skillId}@${pin.version}`)
  const reviews = readKnowledgeReviews(reviewFile)
  if (reviews.problem !== undefined) throw new Error(`knowledge_query_review_unavailable: ${reviews.problem}`)
  if (reviewedForQuery(reviews, entry) === undefined) throw new Error(`knowledge_query_not_reviewed: ${pin.skillId}@${pin.version}`)
  if (binding.part === undefined || binding.packageName === undefined) {
    throw new Error('knowledge_query_target_missing: project part and package are required')
  }
  const manifest = store.manifest(entry)
  const expected = { packageId: manifest.package_id, packageVersion: entry.version, device: binding.part, package: binding.packageName }
  for (const [field, value] of Object.entries(expected)) {
    if (request[field] !== value && !(preview === true && !Object.hasOwn(request, field))) {
      throw new Error(`knowledge_query_target_mismatch: ${field}`)
    }
  }
  const query = manifest.domain === 'mcu' ? withProjectClock(request, workspaceRoot, binding.part, binding.packageName) : request
  const startedRevision = store.revision()
  const release = store.acquireQueryReference(pin)
  const controller = new AbortController()
  const abort = () => controller.abort()
  const revocation = `knowledge_query_revoked: ${pin.skillId}@${pin.version}`
  const current = () => {
    try {
      const latest = store.get(pin.skillId, pin.version)
      return allowed() && latest?.contentFingerprint === pin.contentFingerprint
        && latest.authorization.execute && store.revision() === startedRevision
    } catch { return false }
  }
  let poll: ReturnType<typeof setInterval> | undefined
  try {
    const bundle = buildKnowledgeQueryBundle(store, entry)
    if (!current()) throw new Error(revocation)
    signal?.throwIfAborted()
    signal?.addEventListener('abort', abort, { once: true })
    poll = setInterval(() => { if (!current()) abort() }, 200)
    const result = await runKnowledgeQuery(bundle, { request: { ...query, ...expected }, signal: controller.signal })
    signal?.throwIfAborted()
    if (controller.signal.aborted || !current() || reviewedForQuery(readKnowledgeReviews(reviewFile), entry) === undefined) {
      throw new Error(revocation)
    }
    if (result.status !== 'ok') throw new Error(`knowledge_query_failed (${result.code}): ${result.message}`)
    for (const [field, value] of Object.entries(expected)) {
      if (result.receipt[field] !== value) throw new Error(`knowledge_query_receipt_invalid: ${field}`)
    }
    return result.receipt
  } finally {
    if (poll !== undefined) clearInterval(poll)
    signal?.removeEventListener('abort', abort)
    release()
  }
}
