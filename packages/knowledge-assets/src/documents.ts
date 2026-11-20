import { contentDigest, parseStrictJsonBytes, type JsonValue, type StrictJsonDocument } from './canonical.js'
import type { IssueCollector } from './issues.js'
import { parseAssetRef, checkAssetDependencies } from './manifest.js'
import { validateAssetPath } from './paths.js'
import { DEFAULT_SCHEMA_REGISTRY, type AssetSchemaRegistry } from './profiles.js'
import type { AssetRecord, AssetRef, ImportIdentity } from './types.js'

/**
 * SDK bindings and rule sets are single JSON documents locked by their own
 * `{id, version, content_fingerprint}` triple. Unlike the hardware manifest the
 * whole document except `content_fingerprint` participates in the digest, so
 * every field must stay portable: no float literals, no duplicate keys, no
 * non-finite numbers.
 */
export interface SingleAssetDocument {
  readonly identity: ImportIdentity
  readonly format_version: string
  readonly content_fingerprint: string
  readonly dependencies: readonly AssetRef[]
  readonly document: StrictJsonDocument
}

export interface SingleDocumentInput {
  readonly bytes: Uint8Array
  readonly source: string
  readonly issues: IssueCollector
  readonly registry: AssetSchemaRegistry
  readonly installed: readonly AssetRecord[]
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const VERSION_PATTERN = /^[0-9][0-9A-Za-z._+-]{0,63}$/
const FINGERPRINT_PATTERN = /^sha256:[a-f0-9]{64}$/

function objectOf(value: JsonValue | undefined, path: string, issues: IssueCollector): Record<string, JsonValue> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    issues.error('invalid_manifest', `${path} must be a JSON object`, path)
    return undefined
  }
  return value as Record<string, JsonValue>
}

function identityOf(object: Record<string, JsonValue>, source: string, issues: IssueCollector): ImportIdentity | undefined {
  const id = typeof object['id'] === 'string' && ID_PATTERN.test(object['id']) ? object['id'] : undefined
  const version = typeof object['version'] === 'string' && VERSION_PATTERN.test(object['version']) ? object['version'] : undefined
  if (id === undefined || version === undefined) {
    issues.error('invalid_manifest', `${source} needs id and version segments`, `${source}:id`)
    return undefined
  }
  try {
    validateAssetPath(id)
    validateAssetPath(version)
  } catch {
    issues.error('invalid_manifest', `${source} identity cannot be used as a directory name`, `${source}:id`)
    return undefined
  }
  return { id, version }
}

function fingerprintOf(
  object: Record<string, JsonValue>,
  document: StrictJsonDocument,
  source: string,
  issues: IssueCollector,
): string | undefined {
  for (const segments of document.floatLexemes) {
    const path = `${source}:${segments.map(segment => (typeof segment === 'number' ? `[${segment}]` : `.${segment}`)).join('')}`
    issues.error('unsupported_number_form', `${path} uses a float literal inside the fingerprint input`, path)
  }
  const declared = typeof object['content_fingerprint'] === 'string' && FINGERPRINT_PATTERN.test(object['content_fingerprint'])
    ? object['content_fingerprint']
    : undefined
  if (declared === undefined) {
    issues.error('invalid_manifest', `${source}:content_fingerprint must be "sha256:<hex>"`, `${source}:content_fingerprint`)
    return undefined
  }
  const content: Record<string, JsonValue> = {}
  for (const [key, value] of Object.entries(object)) {
    if (key === 'content_fingerprint') continue
    content[key] = value
  }
  const computed = contentDigest(content)
  if (computed !== declared) {
    issues.error(
      'content_fingerprint_mismatch',
      `${source}:content_fingerprint does not match the document content (${computed})`,
      `${source}:content_fingerprint`,
    )
    return undefined
  }
  return declared
}

function readFormatVersion(
  object: Record<string, JsonValue>,
  source: string,
  supported: readonly string[],
  issues: IssueCollector,
): string | undefined {
  if (supported.length === 0) {
    issues.error('unsupported_format', `${source}: no format version is registered`, `${source}:format_version`)
    return undefined
  }
  const value = object['format_version']
  if (value === undefined) return supported[0]
  if (typeof value !== 'string' || !supported.includes(value)) {
    issues.error('unsupported_format', `${source}:format_version ${JSON.stringify(value)} is not supported`, `${source}:format_version`)
    return undefined
  }
  return value
}

/**
 * `sdk-binding.json` locks one hardware triple and may carry SDK symbol
 * mappings. The store checks identity, digest and the hardware dependency; the
 * executor owns the mapping schema.
 */
export function parseSdkBindingDocument(input: SingleDocumentInput): SingleAssetDocument | undefined {
  const { bytes, source, issues, registry } = input
  let document: StrictJsonDocument
  try {
    document = parseStrictJsonBytes(bytes, source)
  } catch (error) {
    const issue = error as { code?: string; message?: string }
    issues.error((issue.code ?? 'invalid_json') as Parameters<IssueCollector['error']>[0], issue.message ?? 'invalid JSON', source)
    return undefined
  }
  const object = objectOf(document.value, source, issues)
  if (object === undefined) return undefined
  const identity = identityOf(object, source, issues)
  const hardwareRef = parseAssetRef(object['hardware_ref'], `${source}:hardware_ref`, issues)
  const formatVersion = readFormatVersion(object, source, registry.sdk_binding_formats, issues)
  const contentFingerprint = fingerprintOf(object, document, source, issues)
  if (identity === undefined || hardwareRef === undefined || formatVersion === undefined || contentFingerprint === undefined) return undefined
  checkAssetDependencies([hardwareRef], identity, input.installed, issues)
  if (issues.hasErrors) return undefined
  return { identity, format_version: formatVersion, content_fingerprint: contentFingerprint, dependencies: [hardwareRef], document }
}

/**
 * `ruleset.json` locks the rule set and the trusted implementation registry it
 * expects through `implementation_registry_ref`. The registry is not a managed
 * asset: only the referenced triple's shape is checked, and it never becomes an
 * install dependency; the executor verifies the registry itself.
 */
export function parseRulesetDocument(input: SingleDocumentInput): SingleAssetDocument | undefined {
  const { bytes, source, issues, registry } = input
  let document: StrictJsonDocument
  try {
    document = parseStrictJsonBytes(bytes, source)
  } catch (error) {
    const issue = error as { code?: string; message?: string }
    issues.error((issue.code ?? 'invalid_json') as Parameters<IssueCollector['error']>[0], issue.message ?? 'invalid JSON', source)
    return undefined
  }
  const object = objectOf(document.value, source, issues)
  if (object === undefined) return undefined
  const identity = identityOf(object, source, issues)
  const registryRef = parseAssetRef(object['implementation_registry_ref'], `${source}:implementation_registry_ref`, issues)
  const formatVersion = readFormatVersion(object, source, registry.ruleset_formats, issues)
  const contentFingerprint = fingerprintOf(object, document, source, issues)
  if (identity === undefined || registryRef === undefined || formatVersion === undefined || contentFingerprint === undefined) return undefined
  if (issues.hasErrors) return undefined
  return { identity, format_version: formatVersion, content_fingerprint: contentFingerprint, dependencies: [], document }
}

export function defaultRegistry(registry?: AssetSchemaRegistry): AssetSchemaRegistry {
  return registry ?? DEFAULT_SCHEMA_REGISTRY
}
