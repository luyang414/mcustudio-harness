import { contentDigest, parseStrictJsonBytes, type JsonValue, type StrictJsonDocument } from './canonical.js'
import { fail, KnowledgeAssetError } from './errors.js'
import { IssueCollector, type ImportIssue } from './issues.js'
import { DEFAULT_ASSET_LIMITS, assertDistinctPaths, validateAssetPath, type AssetLimits } from './paths.js'
import { findHardwareProfile, type AssetSchemaRegistry, type HardwareProfile } from './profiles.js'
import { parseUnifiedManifest, UNIFIED_FORMAT, UNIFIED_PROFILE, UNIFIED_QUERY, type UnifiedManifest } from './unified.js'
import type {
  AssetRecord,
  AssetRef,
  CoverageSummary,
  DistributionRecord,
  EvidenceRecord,
  EvidenceSource,
  ImportIdentity,
  SectionRecord,
} from './types.js'

/**
 * Only these manifest fields participate in the content fingerprint
 * (接入规格 §2.1). `counts`, `generator`, timestamps and
 * `content_fingerprint` itself stay outside the digest.
 */
export const FINGERPRINT_FIELDS = [
  'package',
  'format_version',
  'query_contract',
  'structure_profile',
  'files',
  'sections',
  'inputs',
  'dependencies',
  'distribution',
  'notice',
] as const

export type FingerprintField = (typeof FINGERPRINT_FIELDS)[number]

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const VERSION_PATTERN = /^[0-9][0-9A-Za-z._+-]{0,63}$/
const IDENTIFIER_PATTERN = /^\S{1,200}$/
const SHA256_PATTERN = /^[a-f0-9]{64}$/
const FINGERPRINT_PATTERN = /^sha256:[a-f0-9]{64}$/
const REDISTRIBUTION_VALUES = new Set(['allowed_with_notice', 'not_reviewed', 'unknown', 'prohibited'])

export interface InputDeclaration {
  readonly source_id: string
  readonly version: string
  readonly sha256: string
  /**
   * Optional in the 0.5 contract (`Manifest.inputs` only requires source_id,
   * version and sha256). When absent the source carries no redistribution
   * grant, so a `distributable` package is rejected as inconsistent while a
   * `local_only` package still imports.
   */
  readonly redistribution?: string
}

/**
 * One `files[]` manifest entry. `bytes` is present in the 0.4 sample but not in
 * the 0.5 contract (`AssetFile` only declares `path` and `sha256`); when absent,
 * the importer derives the managed byte count from the staged file itself.
 * The content fingerprint is always computed from the manifest entry as written.
 */
export interface DeclaredAssetFile {
  readonly path: string
  readonly sha256: string
  readonly bytes?: number
}

export interface ParsedHardwareManifest {
  readonly package: { readonly id: string; readonly version: string; readonly title?: string; readonly vendor?: string; readonly family?: string; readonly series?: string }
  readonly identity: ImportIdentity
  readonly format_version: string
  readonly structure_profile: string
  readonly query_contract: string
  readonly profile: HardwareProfile
  readonly files: readonly DeclaredAssetFile[]
  readonly sections: readonly SectionRecord[]
  readonly inputs: readonly InputDeclaration[]
  readonly dependencies: readonly AssetRef[]
  readonly distribution: DistributionRecord
  readonly coverage: CoverageSummary
  readonly notice: string
  readonly content_fingerprint: string
  readonly unified?: UnifiedManifest
}

export interface HardwareManifestInput {
  readonly manifestBytes: Uint8Array
  readonly source: string
  readonly issues: IssueCollector
  readonly registry: AssetSchemaRegistry
  readonly limits?: AssetLimits
  readonly installed: readonly AssetRecord[]
}

function readObject(value: JsonValue | undefined, path: string, issues: IssueCollector): Record<string, JsonValue> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    issues.error('invalid_manifest', `${path} must be an object`, path)
    return undefined
  }
  return value as Record<string, JsonValue>
}

function readString(
  value: JsonValue | undefined,
  path: string,
  issues: IssueCollector,
  options: { readonly pattern?: RegExp; readonly patternMessage?: string; readonly maxLength?: number } = {},
): string | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    issues.error('invalid_manifest', `${path} must be a non-empty string`, path)
    return undefined
  }
  if (options.maxLength !== undefined && value.length > options.maxLength) {
    issues.error('invalid_manifest', `${path} is longer than ${options.maxLength}`, path)
    return undefined
  }
  if (options.pattern !== undefined && !options.pattern.test(value)) {
    issues.error('invalid_manifest', options.patternMessage ?? `${path} has an invalid format`, path)
    return undefined
  }
  return value
}

function readStringArray(value: JsonValue | undefined, path: string, issues: IssueCollector): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    issues.error('invalid_manifest', `${path} must be an array`, path)
    return undefined
  }
  const result: string[] = []
  let valid = true
  value.forEach((item, index) => {
    if (typeof item !== 'string' || !IDENTIFIER_PATTERN.test(item)) {
      issues.error('invalid_manifest', `${path}[${index}] must be a non-empty identifier`, path)
      valid = false
      return
    }
    result.push(item)
  })
  return valid ? result : undefined
}

export function fingerprintInput(manifest: Record<string, JsonValue>): JsonValue {
  const input: Record<string, JsonValue> = {}
  for (const field of FINGERPRINT_FIELDS) {
    const value = manifest[field]
    if (value === undefined) fail('invalid_manifest', `manifest is missing ${field}`, { path: `manifest.json:${field}` })
    input[field] = value
  }
  return input
}

/** Float literals cannot be reproduced byte-for-byte through IEEE-754 doubles. */
function checkFingerprintNumbers(document: StrictJsonDocument, issues: IssueCollector): void {
  for (const segments of document.floatLexemes) {
    const [head] = segments
    if (typeof head !== 'string' || !(FINGERPRINT_FIELDS as readonly string[]).includes(head)) continue
    const path = `manifest.json:${segments.map(segment => (typeof segment === 'number' ? `[${segment}]` : `.${segment}`)).join('')}`
    issues.error('unsupported_number_form', `${path} uses a float literal inside fingerprint input`, path)
  }
}

function validateIdentity(id: unknown, version: unknown, issues: IssueCollector): ImportIdentity | undefined {
  const parsedId = typeof id === 'string' && ID_PATTERN.test(id)
    ? id
    : undefined
  if (parsedId === undefined) {
    issues.error('invalid_manifest', 'package.id must be a stable lowercase-safe identifier', 'manifest.json:package.id')
    return undefined
  }
  const parsedVersion = typeof version === 'string' && VERSION_PATTERN.test(version)
    ? version
    : undefined
  if (parsedVersion === undefined) {
    issues.error('invalid_manifest', 'package.version must be a version segment', 'manifest.json:package.version')
    return undefined
  }
  try {
    validateAssetPath(parsedId)
    validateAssetPath(parsedVersion)
  } catch {
    issues.error('invalid_manifest', 'package identity cannot be used as a directory name', 'manifest.json:package')
    return undefined
  }
  return { id: parsedId, version: parsedVersion }
}

function parseFiles(value: JsonValue, issues: IssueCollector, profile: HardwareProfile | undefined, limits: AssetLimits): readonly DeclaredAssetFile[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    issues.error('invalid_manifest', 'manifest.json:files must be a non-empty array', 'manifest.json:files')
    return undefined
  }
  if (value.length > limits.maxFiles) {
    issues.error('too_many_files', `manifest declares more than ${limits.maxFiles} files`, 'manifest.json:files')
    return undefined
  }
  const files: DeclaredAssetFile[] = []
  const declared: { path: string; label: string }[] = []
  let valid = true
  value.forEach((entry, index) => {
    const path = `manifest.json:files[${index}]`
    const object = readObject(entry, path, issues)
    if (object === undefined) {
      valid = false
      return
    }
    let filePath: string | undefined
    try {
      filePath = validateAssetPath(object['path'], limits)
    } catch {
      issues.error('unsafe_path', `${path}.path must be a safe relative path`, path)
      valid = false
      return
    }
    const sha256 = typeof object['sha256'] === 'string' && SHA256_PATTERN.test(object['sha256']) ? object['sha256'] : undefined
    if (sha256 === undefined) {
      issues.error('invalid_manifest', `${path}.sha256 must be 64 lowercase hex characters`, path)
      valid = false
    }
    // 0.5 `AssetFile` omits `bytes`; only validate it when the manifest declares it.
    const bytes = object['bytes']
    if (bytes !== undefined && (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0)) {
      issues.error('invalid_manifest', `${path}.bytes must be a non-negative integer when present`, path)
      valid = false
    }
    if (filePath === undefined || sha256 === undefined) return
    if (filePath === 'manifest.json') {
      issues.error('invalid_manifest', 'manifest.json must not be listed in its own files array', path)
      valid = false
      return
    }
    if (profile !== undefined) {
      const extension = filePath.slice(filePath.lastIndexOf('.'))
      if (!profile.allowed_extensions.includes(extension.toLowerCase())) {
        issues.error('unsupported_extension', `${filePath} is not one of ${profile.allowed_extensions.join(', ')}`, filePath)
        valid = false
        return
      }
    }
    declared.push({ path: filePath, label: path })
    files.push(typeof bytes === 'number' ? { path: filePath, sha256, bytes } : { path: filePath, sha256 })
  })
  if (!valid) return undefined
  try {
    assertDistinctPaths(declared)
  } catch (error) {
    const issue = error as { code?: string; message?: string }
    issues.error((issue.code ?? 'invalid_manifest') as ImportIssue['code'], issue.message ?? 'duplicate file entry', 'manifest.json:files')
    return undefined
  }
  return files
}

function parseSections(
  value: JsonValue,
  files: readonly DeclaredAssetFile[],
  inputs: readonly InputDeclaration[],
  issues: IssueCollector,
): readonly SectionRecord[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    issues.error('invalid_manifest', 'manifest.json:sections must be a non-empty array', 'manifest.json:sections')
    return undefined
  }
  const filePaths = new Set(files.map(file => file.path))
  const inputIds = new Set(inputs.map(input => input.source_id))
  const seen = new Set<string>()
  const sections: SectionRecord[] = []
  let valid = true
  value.forEach((entry, index) => {
    const path = `manifest.json:sections[${index}]`
    const object = readObject(entry, path, issues)
    if (object === undefined) {
      valid = false
      return
    }
    const id = typeof object['id'] === 'string' && IDENTIFIER_PATTERN.test(object['id']) ? object['id'] : undefined
    if (id === undefined) {
      issues.error('invalid_manifest', `${path}.id must be a non-empty identifier`, path)
      valid = false
      return
    }
    if (seen.has(id)) {
      issues.error('invalid_manifest', `duplicate section id ${id}`, path)
      valid = false
      return
    }
    seen.add(id)
    const kind = object['kind']
    if (kind !== 'system' && kind !== 'peripheral') {
      issues.error('invalid_manifest', `${path}.kind must be "system" or "peripheral"`, path)
      valid = false
      return
    }
    const sectionFiles = readStringArray(object['files'], `${path}.files`, issues)
    if (sectionFiles === undefined || sectionFiles.length === 0) {
      issues.error('invalid_manifest', `${path}.files must list at least one file`, path)
      valid = false
      return
    }
    const sectionFileSet = new Set<string>()
    for (const file of sectionFiles) {
      if (!filePaths.has(file)) {
        issues.error('reference_missing', `${path}.files references undeclared file ${file}`, path)
        valid = false
      }
      if (sectionFileSet.has(file)) {
        issues.error('duplicate_file_entry', `${path}.files lists ${file} twice`, path)
        valid = false
      }
      sectionFileSet.add(file)
    }
    const scopeRefs = readStringArray(object['scope_refs'], `${path}.scope_refs`, issues) ?? []
    const sourceRefs = readStringArray(object['source_refs'], `${path}.source_refs`, issues) ?? []
    for (const sourceRef of sourceRefs) {
      if (!inputIds.has(sourceRef)) {
        issues.error('reference_missing', `${path}.source_refs references unknown input ${sourceRef}`, path)
        valid = false
      }
    }
    const coverage = object['coverage']
    if (coverage !== 'partial' && coverage !== 'complete') {
      issues.error('invalid_manifest', `${path}.coverage must be "partial" or "complete"`, path)
      valid = false
      return
    }
    sections.push({ id, kind, files: sectionFiles, coverage, scope_refs: scopeRefs, source_refs: sourceRefs })
  })
  return valid ? sections : undefined
}

function parseInputs(value: JsonValue, issues: IssueCollector): readonly InputDeclaration[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    issues.error('invalid_manifest', 'manifest.json:inputs must be a non-empty array', 'manifest.json:inputs')
    return undefined
  }
  const seen = new Set<string>()
  const inputs: InputDeclaration[] = []
  let valid = true
  value.forEach((entry, index) => {
    const path = `manifest.json:inputs[${index}]`
    const object = readObject(entry, path, issues)
    if (object === undefined) {
      valid = false
      return
    }
    const sourceId = typeof object['source_id'] === 'string' && IDENTIFIER_PATTERN.test(object['source_id']) ? object['source_id'] : undefined
    if (sourceId === undefined) {
      issues.error('invalid_manifest', `${path}.source_id must be a non-empty identifier`, path)
      valid = false
      return
    }
    if (seen.has(sourceId)) {
      issues.error('invalid_manifest', `duplicate input source ${sourceId}`, path)
      valid = false
      return
    }
    seen.add(sourceId)
    const version = readString(object['version'], `${path}.version`, issues, { maxLength: 200 })
    const sha256 = typeof object['sha256'] === 'string' && SHA256_PATTERN.test(object['sha256']) ? object['sha256'] : undefined
    if (sha256 === undefined) {
      issues.error('invalid_manifest', `${path}.sha256 must be 64 lowercase hex characters`, path)
      valid = false
    }
    const redistribution = object['redistribution']
    if (redistribution !== undefined && (typeof redistribution !== 'string' || !REDISTRIBUTION_VALUES.has(redistribution))) {
      issues.error('license_invalid', `${path}.redistribution must be a known policy when present`, path)
      valid = false
      return
    }
    if (version === undefined || sha256 === undefined) {
      valid = false
      return
    }
    inputs.push({
      source_id: sourceId,
      version,
      sha256,
      ...(typeof redistribution === 'string' ? { redistribution } : {}),
    })
  })
  return valid ? inputs : undefined
}

function parseDependencies(value: JsonValue, identity: ImportIdentity, issues: IssueCollector): readonly AssetRef[] | undefined {
  if (!Array.isArray(value)) {
    issues.error('invalid_manifest', 'manifest.json:dependencies must be an array', 'manifest.json:dependencies')
    return undefined
  }
  const dependencies: AssetRef[] = []
  const seen = new Set<string>()
  let valid = true
  value.forEach((entry, index) => {
    const path = `manifest.json:dependencies[${index}]`
    const ref = parseAssetRef(entry, path, issues)
    if (ref === undefined) {
      valid = false
      return
    }
    if (ref.id === identity.id && ref.version === identity.version) {
      issues.error('invalid_manifest', 'a package must not depend on itself', path)
      valid = false
      return
    }
    const key = `${ref.id}@${ref.version}`
    if (seen.has(key)) {
      issues.error('invalid_manifest', `duplicate dependency ${key}`, path)
      valid = false
      return
    }
    seen.add(key)
    dependencies.push(ref)
  })
  return valid ? dependencies : undefined
}

export function parseAssetRef(value: JsonValue | undefined, path: string, issues: IssueCollector): AssetRef | undefined {
  const object = readObject(value, path, issues)
  if (object === undefined) return undefined
  const id = typeof object['id'] === 'string' && ID_PATTERN.test(object['id']) ? object['id'] : undefined
  if (id === undefined) {
    issues.error('invalid_ref', `${path}.id must be a stable identifier`, path)
    return undefined
  }
  const version = typeof object['version'] === 'string' && VERSION_PATTERN.test(object['version']) ? object['version'] : undefined
  if (version === undefined) {
    issues.error('invalid_ref', `${path}.version must be a version segment`, path)
    return undefined
  }
  const fingerprint = typeof object['content_fingerprint'] === 'string' && FINGERPRINT_PATTERN.test(object['content_fingerprint'])
    ? object['content_fingerprint']
    : undefined
  if (fingerprint === undefined) {
    issues.error('invalid_ref', `${path}.content_fingerprint must be "sha256:<hex>"`, path)
    return undefined
  }
  return { id, version, content_fingerprint: fingerprint }
}

function parseDistribution(value: JsonValue | undefined, issues: IssueCollector): DistributionRecord | undefined {
  if (typeof value === 'string') {
    if (value === 'local_only' || value === 'distributable') return { status: value }
    if (value === 'prohibited') {
      issues.error('license_prohibited', 'distribution status prohibited cannot be installed', 'manifest.json:distribution')
      return undefined
    }
    issues.error('license_invalid', `unknown distribution status ${JSON.stringify(value)}`, 'manifest.json:distribution')
    return undefined
  }
  const object = readObject(value, 'manifest.json:distribution', issues)
  if (object === undefined) return undefined
  const status = object['status']
  if (status === 'prohibited') {
    issues.error('license_prohibited', 'distribution status prohibited cannot be installed', 'manifest.json:distribution')
    return undefined
  }
  if (status !== 'local_only' && status !== 'distributable') {
    issues.error('license_invalid', 'distribution.status must be "distributable" or "local_only"', 'manifest.json:distribution')
    return undefined
  }
  const basis = object['basis']
  if (basis !== undefined && (typeof basis !== 'string' || basis.length === 0)) {
    issues.error('license_invalid', 'distribution.basis must be a non-empty string when present', 'manifest.json:distribution')
    return undefined
  }
  return typeof basis === 'string' ? { status, basis } : { status }
}

function checkLicensePolicy(inputs: readonly InputDeclaration[], distribution: DistributionRecord, issues: IssueCollector): void {
  if (inputs.some(input => input.redistribution === 'prohibited')) {
    issues.error('license_prohibited', 'an input declares prohibited redistribution', 'manifest.json:inputs')
  }
  if (distribution.status === 'distributable') {
    const unreviewed = inputs.filter(input => input.redistribution !== 'allowed_with_notice')
    if (unreviewed.length > 0) {
      issues.error(
        'license_inconsistent',
        `distribution is distributable but ${unreviewed.map(input => input.source_id).join(', ')} has no allowed_with_notice grant`,
        'manifest.json:distribution',
      )
    }
  }
}

export function checkAssetDependencies(
  dependencies: readonly AssetRef[],
  identity: ImportIdentity,
  installed: readonly AssetRecord[],
  issues: IssueCollector,
): void {
  const byKey = new Map<string, AssetRecord>()
  for (const record of installed) byKey.set(`${record.id}@${record.version}`, record)
  const pending: { ref: AssetRef; path: string }[] = dependencies.map((ref, index) => ({
    ref,
    path: `manifest.json:dependencies[${index}]`,
  }))
  const visited = new Set<string>([`${identity.id}@${identity.version}`])
  while (pending.length > 0) {
    const next = pending.shift()
    if (next === undefined) break
    const key = `${next.ref.id}@${next.ref.version}`
    if (visited.has(key)) continue
    visited.add(key)
    const record = byKey.get(key)
    if (record === undefined) {
      issues.error('dependency_missing', `dependency ${key} is not installed`, next.path)
      continue
    }
    if (record.content_fingerprint !== next.ref.content_fingerprint) {
      issues.error('dependency_conflict', `dependency ${key} is installed with a different fingerprint`, next.path)
      continue
    }
    for (const transitive of record.dependencies) {
      pending.push({ ref: transitive, path: `${next.path} -> ${transitive.id}@${transitive.version}` })
    }
  }
}

function coverageOf(sections: readonly SectionRecord[]): CoverageSummary {
  let complete = 0
  let partial = 0
  for (const section of sections) {
    if (section.coverage === 'complete') complete += 1
    else partial += 1
  }
  return { complete, partial }
}

/**
 * Validate a staged `manifest.json` and derive the identity plus managed record
 * description. File bytes are checked by the caller; this function only owns the
 * manifest contract: identity, profile compatibility, references, dependencies,
 * coverage and license.
 */
export function parseHardwareManifest(input: HardwareManifestInput): ParsedHardwareManifest | undefined {
  const { issues, registry, source } = input
  const limits = input.limits ?? DEFAULT_ASSET_LIMITS
  let document: StrictJsonDocument
  try {
    document = parseStrictJsonBytes(input.manifestBytes, source)
  } catch (error) {
    const issue = error as { code?: string; message?: string }
    issues.error((issue.code ?? 'invalid_json') as ImportIssue['code'], issue.message ?? 'manifest is not valid JSON', source)
    return undefined
  }
  const manifest = readObject(document.value, source, issues)
  if (manifest === undefined) return undefined

  if (manifest['format_version'] === UNIFIED_FORMAT || manifest['structure_profile'] === UNIFIED_PROFILE) {
    const profile = findHardwareProfile(registry, UNIFIED_PROFILE)
    if (manifest['structure_profile'] !== UNIFIED_PROFILE || profile === undefined) {
      issues.error('unsupported_structure_profile', 'unified package requires the registered ' + UNIFIED_PROFILE + ' profile', source)
      return undefined
    }
    if (manifest['format_version'] !== UNIFIED_FORMAT || !profile.formats.includes(UNIFIED_FORMAT)) {
      issues.error('unsupported_format', 'series profile requires the ' + UNIFIED_FORMAT + ' format', source)
      return undefined
    }
    const query = manifest['query_contract']
    if (query !== UNIFIED_QUERY || !profile.query_contracts.includes(query)) {
      issues.error('unsupported_query_contract', 'series profile requires ' + UNIFIED_QUERY, source)
      return undefined
    }
    try {
      const unified = parseUnifiedManifest(document.value, document.floatLexemes, limits, input.installed)
      return {
        package: unified.package,
        identity: { id: unified.package.id, version: unified.package.version },
        format_version: UNIFIED_FORMAT,
        structure_profile: UNIFIED_PROFILE,
        query_contract: query,
        files: unified.files,
        sections: unified.sections,
        inputs: [],
        dependencies: [],
        coverage: coverageOf(unified.sections),
        distribution: unified.distribution,
        notice: 'NOTICE.md',
        content_fingerprint: unified.content_fingerprint,
        profile,
        unified,
      }
    } catch (error) {
      if (!(error instanceof KnowledgeAssetError)) throw error
      issues.error(error.code, error.message, error.detail.path ?? source)
      return undefined
    }
  }

  checkFingerprintNumbers(document, issues)

  const packageValue = readObject(manifest['package'], `${source}:package`, issues)
  const identity = packageValue === undefined
    ? undefined
    : validateIdentity(packageValue['id'], packageValue['version'], issues)
  if (packageValue !== undefined) {
    for (const field of ['title', 'vendor', 'family'] as const) {
      const value = packageValue[field]
      if (value !== undefined && (typeof value !== 'string' || value.length === 0)) {
        issues.error('invalid_manifest', `${source}:package.${field} must be a non-empty string`, `${source}:package.${field}`)
      }
    }
  }

  const structureProfileId = typeof manifest['structure_profile'] === 'string' ? manifest['structure_profile'] : undefined
  const profile = structureProfileId === undefined ? undefined : findHardwareProfile(registry, structureProfileId)
  if (profile === undefined) {
    issues.error(
      'unsupported_structure_profile',
      `${source}:structure_profile ${JSON.stringify(manifest['structure_profile'] ?? null)} is not supported`,
      `${source}:structure_profile`,
    )
  } else {
    const format = manifest['format_version']
    if (typeof format !== 'string' || !profile.formats.includes(format)) {
      issues.error(
        'unsupported_format',
        `${source}:format_version ${JSON.stringify(format ?? null)} is not supported by ${profile.id}`,
        `${source}:format_version`,
      )
    }
    const contract = manifest['query_contract']
    if (typeof contract !== 'string' || !profile.query_contracts.includes(contract)) {
      issues.error(
        'unsupported_query_contract',
        `${source}:query_contract ${JSON.stringify(contract ?? null)} is not supported by ${profile.id}`,
        `${source}:query_contract`,
      )
    }
  }

  const files = parseFiles(manifest['files'] as JsonValue, issues, profile, limits)
  const inputs = parseInputs(manifest['inputs'] as JsonValue, issues)
  const sections = files === undefined || inputs === undefined
    ? undefined
    : parseSections(manifest['sections'] as JsonValue, files, inputs, issues)
  const dependencies = identity === undefined
    ? undefined
    : parseDependencies(manifest['dependencies'] as JsonValue, identity, issues)
  const distribution = parseDistribution(manifest['distribution'], issues)
  if (inputs !== undefined && distribution !== undefined) checkLicensePolicy(inputs, distribution, issues)
  if (dependencies !== undefined && identity !== undefined) checkAssetDependencies(dependencies, identity, input.installed, issues)

  const notice = typeof manifest['notice'] === 'string' ? manifest['notice'] : undefined
  if (notice === undefined) {
    issues.error('invalid_manifest', `${source}:notice must be a relative path`, `${source}:notice`)
  }

  const declaredFingerprint = typeof manifest['content_fingerprint'] === 'string' && FINGERPRINT_PATTERN.test(manifest['content_fingerprint'])
    ? manifest['content_fingerprint']
    : undefined
  if (declaredFingerprint === undefined) {
    issues.error('invalid_manifest', `${source}:content_fingerprint must be "sha256:<hex>"`, `${source}:content_fingerprint`)
  } else {
    let computed: string
    try {
      computed = contentDigest(fingerprintInput(manifest))
    } catch (error) {
      const issue = error as { code?: string; message?: string }
      issues.error((issue.code ?? 'invalid_manifest') as ImportIssue['code'], issue.message ?? 'manifest cannot be fingerprinted', source)
      computed = ''
    }
    if (computed !== '' && computed !== declaredFingerprint) {
      issues.error(
        'content_fingerprint_mismatch',
        `${source}:content_fingerprint does not match the declared content (${computed})`,
        `${source}:content_fingerprint`,
      )
    }
  }

  if (files !== undefined && notice !== undefined) {
    let safeNotice: string | undefined
    try {
      safeNotice = validateAssetPath(notice, limits)
    } catch {
      issues.error('unsafe_path', `${source}:notice must be a safe relative path`, `${source}:notice`)
    }
    if (safeNotice !== undefined && !files.some(file => file.path === safeNotice)) {
      issues.error('reference_missing', `${source}:notice file ${safeNotice} is not declared in files`, `${source}:notice`)
    }
    if (profile !== undefined) {
      for (const required of profile.required_files) {
        if (!files.some(file => file.path === required)) {
          issues.error('structure_profile_violation', `${source} is missing required file ${required}`, required)
        }
      }
    }
  }

  if (profile !== undefined && sections !== undefined) {
    for (const required of profile.required_sections) {
      if (!sections.some(section => section.id === required)) {
        issues.error('structure_profile_violation', `${source} is missing required section ${required}`, 'manifest.json:sections')
      }
    }
  }

  if (
    issues.hasErrors
    || identity === undefined
    || profile === undefined
    || files === undefined
    || inputs === undefined
    || sections === undefined
    || dependencies === undefined
    || distribution === undefined
    || notice === undefined
    || declaredFingerprint === undefined
  ) return undefined

  const packageDescriptor: ParsedHardwareManifest['package'] = {
    id: identity.id,
    version: identity.version,
    ...(typeof packageValue?.['title'] === 'string' ? { title: packageValue['title'] } : {}),
    ...(typeof packageValue?.['vendor'] === 'string' ? { vendor: packageValue['vendor'] } : {}),
    ...(typeof packageValue?.['family'] === 'string' ? { family: packageValue['family'] } : {}),
  }

  return {
    package: packageDescriptor,
    identity,
    format_version: manifest['format_version'] as string,
    structure_profile: profile.id,
    query_contract: manifest['query_contract'] as string,
    profile,
    files,
    sections,
    inputs,
    dependencies,
    distribution,
    coverage: coverageOf(sections),
    notice,
    content_fingerprint: declaredFingerprint,
  }
}

export interface ParsedEvidenceIndex {
  readonly sources: ReadonlyMap<string, EvidenceSource>
  readonly evidence: ReadonlyMap<string, EvidenceRecord>
}

function sourceFromValue(id: string, value: JsonValue, path: string, issues: IssueCollector): EvidenceSource | undefined {
  const object = readObject(value, path, issues)
  if (object === undefined) return undefined
  const source: {
    id: string
    kind?: string
    title?: string
    publisher?: string
    version?: string
    sha256?: string
    license?: string
    redistribution?: string
    size_bytes?: number
  } = { id }
  for (const field of ['kind', 'title', 'publisher', 'version'] as const) {
    const fieldValue = object[field]
    if (fieldValue !== undefined) {
      if (typeof fieldValue !== 'string' || fieldValue.length === 0) {
        issues.error('evidence_invalid', `${path}.${field} must be a non-empty string when present`, path)
        return undefined
      }
      source[field] = fieldValue
    }
  }
  const sha256 = object['sha256']
  if (sha256 !== undefined) {
    if (typeof sha256 !== 'string' || !SHA256_PATTERN.test(sha256)) {
      issues.error('evidence_invalid', `${path}.sha256 must be 64 lowercase hex characters`, path)
      return undefined
    }
    source.sha256 = sha256
  }
  const license = object['license']
  if (typeof license === 'string' && license.length > 0) {
    source.license = license
  } else if (license !== undefined) {
    const licenseObject = readObject(license, `${path}.license`, issues)
    if (licenseObject === undefined) return undefined
    const declared = licenseObject['declared']
    if (declared !== undefined && (typeof declared !== 'string' || declared.length === 0)) {
      issues.error('evidence_invalid', `${path}.license.declared must be a non-empty string when present`, path)
      return undefined
    }
    if (typeof declared === 'string') source.license = declared
    const redistribution = licenseObject['redistribution']
    if (redistribution !== undefined) {
      if (typeof redistribution !== 'string' || !REDISTRIBUTION_VALUES.has(redistribution)) {
        issues.error('evidence_invalid', `${path}.license.redistribution has an unknown value`, path)
        return undefined
      }
      source.redistribution = redistribution
    }
  }
  const size = object['size_bytes'] ?? object['bytes']
  if (size !== undefined) {
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
      issues.error('evidence_invalid', `${path}.size_bytes must be a non-negative integer`, path)
      return undefined
    }
    source.size_bytes = size
  }
  return source
}

function evidenceFromValue(
  id: string,
  value: JsonValue,
  path: string,
  sources: ReadonlyMap<string, EvidenceSource>,
  issues: IssueCollector,
): EvidenceRecord | undefined {
  const object = readObject(value, path, issues)
  if (object === undefined) return undefined
  const sourceRef = object['source_ref']
  if (typeof sourceRef !== 'string' || sourceRef.length === 0) {
    issues.error('evidence_invalid', `${path}.source_ref must be a non-empty identifier`, path)
    return undefined
  }
  if (!sources.has(sourceRef)) {
    issues.error('reference_missing', `${path}.source_ref ${sourceRef} is not declared in sources`, path)
    return undefined
  }
  const review = object['review']
  if (review !== undefined && (typeof review !== 'string' || review.length === 0)) {
    issues.error('evidence_invalid', `${path}.review must be a non-empty string when present`, path)
    return undefined
  }
  const anchor = object['anchor']
  if (anchor !== undefined && (typeof anchor !== 'string' || anchor.length === 0)) {
    issues.error('evidence_invalid', `${path}.anchor must be a non-empty string when present`, path)
    return undefined
  }
  const kind = object['kind']
  if (kind !== undefined && (typeof kind !== 'string' || kind.length === 0)) {
    issues.error('evidence_invalid', `${path}.kind must be a non-empty string when present`, path)
    return undefined
  }
  let lines: readonly number[] | undefined
  const rawLines = object['lines']
  if (rawLines !== undefined) {
    if (!Array.isArray(rawLines) || rawLines.length !== 2 || rawLines.some(line => typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1)) {
      issues.error('evidence_invalid', `${path}.lines must be a start/end line pair`, path)
      return undefined
    }
    lines = [rawLines[0] as number, rawLines[1] as number]
  }
  const explicitLocator = object['locator']
  if (explicitLocator !== undefined && (typeof explicitLocator !== 'string' || explicitLocator.length === 0)) {
    issues.error('evidence_invalid', `${path}.locator must be a non-empty string when present`, path)
    return undefined
  }
  const locator = typeof explicitLocator === 'string'
    ? explicitLocator
    : anchor !== undefined
      ? `${anchor}${lines === undefined ? '' : ` L${lines[0]}-L${lines[1]}`}`
      : lines !== undefined
        ? `L${lines[0]}-L${lines[1]}`
        : typeof kind === 'string' ? kind : undefined
  if (locator === undefined) {
    issues.error('evidence_invalid', `${path} has no usable locator`, path)
    return undefined
  }
  const record: {
    id: string
    source_ref: string
    review?: string
    locator: string
    anchor?: string
    lines?: readonly number[]
    kind?: string
  } = { id, source_ref: sourceRef, locator }
  if (typeof review === 'string') record.review = review
  if (typeof anchor === 'string') record.anchor = anchor
  if (lines !== undefined) record.lines = lines
  if (typeof kind === 'string') record.kind = kind
  return record
}

/**
 * Evidence is data, not a second manifest: the resolver only needs stable
 * source/evidence identifiers, one locator per evidence row, and every
 * `source_ref` to resolve. The sample packages use `{anchor, lines, kind}`
 * while the newer schema uses a single `locator` string; both are accepted.
 */
export function parseEvidenceIndex(value: JsonValue, path: string, issues: IssueCollector): ParsedEvidenceIndex | undefined {
  const object = readObject(value, path, issues)
  if (object === undefined) return undefined
  const rawSources = readObject(object['sources'], `${path}.sources`, issues)
  const rawEvidence = readObject(object['evidence'], `${path}.evidence`, issues)
  if (rawSources === undefined || rawEvidence === undefined) return undefined
  const sources = new Map<string, EvidenceSource>()
  for (const [id, sourceValue] of Object.entries(rawSources)) {
    if (!IDENTIFIER_PATTERN.test(id)) {
      issues.error('evidence_invalid', `${path}.sources key ${JSON.stringify(id)} is not a valid identifier`, path)
      continue
    }
    const source = sourceFromValue(id, sourceValue, `${path}.sources.${id}`, issues)
    if (source !== undefined) sources.set(id, source)
  }
  const evidence = new Map<string, EvidenceRecord>()
  for (const [id, evidenceValue] of Object.entries(rawEvidence)) {
    if (!IDENTIFIER_PATTERN.test(id)) {
      issues.error('evidence_invalid', `${path}.evidence key ${JSON.stringify(id)} is not a valid identifier`, path)
      continue
    }
    const record = evidenceFromValue(id, evidenceValue, `${path}.evidence.${id}`, sources, issues)
    if (record !== undefined) evidence.set(id, record)
  }
  if (sources.size === 0) issues.error('evidence_invalid', `${path}.sources must not be empty`, path)
  if (evidence.size === 0) issues.error('evidence_invalid', `${path}.evidence must not be empty`, path)
  return { sources, evidence }
}
