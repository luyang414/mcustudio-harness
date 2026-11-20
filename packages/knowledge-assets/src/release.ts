import { contentDigest, parseStrictJsonBytes, type JsonValue } from './canonical.js'
import { fail } from './errors.js'
import { sameRef } from './layout.js'
import type { AssetRef, CreateKnowledgeReleaseInput, KnowledgeRelease } from './types.js'

export const RELEASE_FORMAT = 'mcu-kb-release/0.1'

const FINGERPRINT_PATTERN = /^sha256:[a-f0-9]{64}$/
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const VERSION_PATTERN = /^[0-9][0-9A-Za-z._+-]{0,63}$/

export function isAssetRef(value: unknown): value is AssetRef {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return typeof record['id'] === 'string' && ID_PATTERN.test(record['id'])
    && typeof record['version'] === 'string' && VERSION_PATTERN.test(record['version'])
    && typeof record['content_fingerprint'] === 'string' && FINGERPRINT_PATTERN.test(record['content_fingerprint'])
}

export function assertAssetRef(value: unknown, label: string): AssetRef {
  if (!isAssetRef(value)) fail('invalid_ref', `${label} must be an {id, version, content_fingerprint} triple`)
  return { id: value.id, version: value.version, content_fingerprint: value.content_fingerprint }
}

function refValue(ref: AssetRef): JsonValue {
  return { id: ref.id, version: ref.version, content_fingerprint: ref.content_fingerprint }
}

/** `release_id` is content-derived: rewriting a project reference is detectable. */
export function releaseIdOf(hardware: AssetRef, sdkBinding: AssetRef | null, ruleset: AssetRef | null): string {
  return contentDigest({
    format: RELEASE_FORMAT,
    hardware: refValue(hardware),
    sdk_binding: sdkBinding === null ? null : refValue(sdkBinding),
    ruleset: ruleset === null ? null : refValue(ruleset),
  })
}

export function createKnowledgeRelease(input: CreateKnowledgeReleaseInput): KnowledgeRelease {
  const hardware = assertAssetRef(input.hardware, 'hardware')
  const sdkBinding = input.sdkBinding === undefined || input.sdkBinding === null ? null : assertAssetRef(input.sdkBinding, 'sdk_binding')
  const ruleset = input.ruleset === undefined || input.ruleset === null ? null : assertAssetRef(input.ruleset, 'ruleset')
  const createdAt = input.createdAt ?? new Date().toISOString()
  if (Number.isNaN(Date.parse(createdAt))) fail('invalid_release', 'created_at must be an ISO timestamp')
  return {
    format: RELEASE_FORMAT,
    release_id: releaseIdOf(hardware, sdkBinding, ruleset),
    hardware,
    sdk_binding: sdkBinding,
    ruleset,
    created_at: createdAt,
  }
}

function objectOf(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('invalid_release', `${label} must be an object`)
  return value as Record<string, unknown>
}

/**
 * Parse a persisted project/history binding. The referenced versions stay
 * exactly as recorded; this never "upgrades" a project to the newest install.
 */
export function parseKnowledgeRelease(value: unknown): KnowledgeRelease {
  const object = objectOf(value, 'knowledge release')
  if (object['format'] !== RELEASE_FORMAT) fail('invalid_release', `unsupported knowledge release format ${JSON.stringify(object['format'] ?? null)}`)
  const hardware = assertAssetRef(object['hardware'], 'release.hardware')
  const parsedSdk = object['sdk_binding'] === undefined || object['sdk_binding'] === null
    ? null
    : assertAssetRef(object['sdk_binding'], 'release.sdk_binding')
  const ruleset = object['ruleset'] === undefined || object['ruleset'] === null
    ? null
    : assertAssetRef(object['ruleset'], 'release.ruleset')
  const createdAt = object['created_at']
  if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) fail('invalid_release', 'release.created_at must be an ISO timestamp')
  const releaseId = object['release_id']
  if (typeof releaseId !== 'string' || !FINGERPRINT_PATTERN.test(releaseId)) fail('invalid_release', 'release.release_id must be "sha256:<hex>"')
  const expected = releaseIdOf(hardware, parsedSdk, ruleset)
  if (releaseId !== expected) fail('invalid_release', 'release.release_id does not match its asset references')
  return {
    format: RELEASE_FORMAT,
    release_id: releaseId,
    hardware,
    sdk_binding: parsedSdk,
    ruleset,
    created_at: createdAt,
  }
}

export function parseKnowledgeReleaseBytes(bytes: Uint8Array, source = 'knowledge-release.json'): KnowledgeRelease {
  return parseKnowledgeRelease(parseStrictJsonBytes(bytes, source).value)
}

export function sameRelease(left: KnowledgeRelease, right: KnowledgeRelease): boolean {
  return left.release_id === right.release_id
    && sameRef(left.hardware, right.hardware)
    && (left.sdk_binding === null ? right.sdk_binding === null : right.sdk_binding !== null && sameRef(left.sdk_binding, right.sdk_binding))
    && (left.ruleset === null ? right.ruleset === null : right.ruleset !== null && sameRef(left.ruleset, right.ruleset))
}
