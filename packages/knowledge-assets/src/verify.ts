import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { contentDigest, decodePackageText, parseStrictJsonBytes, sha256Hex, type JsonValue } from './canonical.js'
import { KnowledgeAssetError } from './errors.js'
import { IssueCollector } from './issues.js'
import { KIND_DOCUMENTS, locationOf, refOf } from './layout.js'
import type { KnowledgeAssetCode } from './errors.js'
import { fingerprintInput, parseEvidenceIndex, parseHardwareManifest, type ParsedEvidenceIndex, type ParsedHardwareManifest } from './manifest.js'
import { parseRulesetDocument, parseSdkBindingDocument, type SingleAssetDocument } from './documents.js'
import { DEFAULT_ASSET_LIMITS, ensureDirectoryChain, scanSourceDirectory, type AssetLimits, type SourceFile } from './paths.js'
import type { AssetSchemaRegistry } from './profiles.js'
import type { AssetIssue } from './issues.js'
import type { AssetFileRecord, AssetKind, AssetRecord, VerifyReport } from './types.js'
import { opaqueUnifiedFile, seriesLimits, unifiedFingerprint, UNIFIED_FORMAT, UNIFIED_MAX_FILES, validateUnifiedPayload } from './unified.js'

export interface StagedHardwareResult {
  readonly record: AssetRecord
  readonly manifest: ParsedHardwareManifest
}

export interface StagedSingleResult {
  readonly record: AssetRecord
  readonly document: SingleAssetDocument
}

export interface StagedVerifyInput {
  readonly directory: string
  readonly registry: AssetSchemaRegistry
  readonly limits?: AssetLimits
  readonly allowSeriesFileLimit?: boolean
  readonly installed: readonly AssetRecord[]
  readonly now: () => Date
  readonly installId: string
  readonly issues: IssueCollector
  /** Full Schema/reference gate; defaults to on. Test fixtures opt out explicitly. */
  readonly validateDataSchema?: boolean
}

type ErrorSink = (code: KnowledgeAssetCode, message: string, path?: string) => void

function readStagedFile(directory: string, relativePath: string, issues: IssueCollector): Buffer | undefined {
  try {
    return readFileSync(join(directory, ...relativePath.split('/')))
  } catch (error) {
    issues.error('missing_file', `cannot read ${relativePath}: ${(error as Error).message}`, relativePath)
    return undefined
  }
}

function reportScanError(error: unknown, issues: IssueCollector): void {
  if (error instanceof KnowledgeAssetError) {
    issues.error(error.code, error.message, error.detail.path)
    return
  }
  issues.error('io_error', error instanceof Error ? error.message : String(error))
}

function checkTree(actual: Map<string, SourceFile>, declared: readonly { readonly path: string }[], documents: readonly string[], onError: ErrorSink): void {
  const allowed = new Set<string>([...declared.map(file => file.path), ...documents])
  for (const relativePath of actual.keys()) {
    if (!allowed.has(relativePath)) {
      onError('unexpected_entry', `${relativePath} is not declared and would be smuggled into the managed asset`, relativePath)
    }
  }
  for (const file of declared) {
    if (!actual.has(file.path)) onError('missing_file', `declared file ${file.path} is missing`, file.path)
  }
  for (const document of documents) {
    if (!actual.has(document)) onError('missing_file', `package document ${document} is missing`, document)
  }
}

/** Shared tree comparison for staged and installed packages. */
export function checkDeclaredTree(actual: Map<string, SourceFile>, declared: readonly { readonly path: string }[], documents: readonly string[], onError: ErrorSink): void {
  checkTree(actual, declared, documents, onError)
}

interface ContentCheckInput {
  readonly path: string
  readonly bytes: Buffer
  readonly issues: IssueCollector
  readonly validateDataFile: ((context: { path: string; value: JsonValue; issues: IssueCollector }) => void) | undefined
  readonly evidenceFile: string
}

function checkFileContent(input: ContentCheckInput): ParsedEvidenceIndex | undefined {
  const { path, bytes, issues } = input
  if (bytes.length >= 2 && bytes[0] === 0x23 && bytes[1] === 0x21) {
    issues.error('script_content', `${path} starts with a script shebang`, path)
    return undefined
  }
  if (path.endsWith('.md')) {
    try {
      const text = decodePackageText(bytes, path)
      if (text.trim().length === 0) issues.error('data_file_invalid', `${path} is empty`, path)
    } catch (error) {
      if (error instanceof KnowledgeAssetError) issues.error(error.code, error.message, path)
      else issues.error('invalid_encoding', (error as Error).message, path)
    }
    return undefined
  }
  let value: JsonValue
  try {
    value = parseStrictJsonBytes(bytes, path).value
  } catch (error) {
    if (error instanceof KnowledgeAssetError) issues.error(error.code, error.message, path)
    else issues.error('data_file_invalid', (error as Error).message, path)
    return undefined
  }
  if (path === input.evidenceFile) return parseEvidenceIndex(value, path, issues)
  if (input.validateDataFile !== undefined) input.validateDataFile({ path, value, issues })
  return undefined
}

/**
 * Check a staged hardware package against its own manifest: actual tree, per
 * file digests, content class, evidence references and the manifest contract.
 * Nothing is published here, and the caller owns the issue list.
 */
export function verifyStagedHardware(input: StagedVerifyInput): StagedHardwareResult | undefined {
  const limits = seriesLimits(input.limits ?? DEFAULT_ASSET_LIMITS, input.directory, input.allowSeriesFileLimit ?? input.limits === undefined)
  const { issues } = input
  let actual: Map<string, SourceFile>
  try {
    actual = scanSourceDirectory(input.directory, limits)
  } catch (error) {
    reportScanError(error, issues)
    return undefined
  }
  const manifestBytes = readStagedFile(input.directory, 'manifest.json', issues)
  if (manifestBytes === undefined) return undefined
  const manifest = parseHardwareManifest({
    manifestBytes,
    source: 'manifest.json',
    issues,
    registry: input.registry,
    limits,
    installed: input.installed,
  })
  if (manifest === undefined) return undefined
  const unified = manifest.unified
  checkTree(actual, manifest.files, ['manifest.json'], (code, message, path) => issues.error(code, message, path))
  let evidence: ParsedEvidenceIndex | undefined
  const resolved: AssetFileRecord[] = []
  const dataFiles = new Map<string, JsonValue>()
  for (const file of manifest.files) {
    const entry = actual.get(file.path)
    if (entry === undefined) continue
    // 0.5 manifests omit `bytes`; the managed record always stores the actual size.
    const bytes = readStagedFile(input.directory, file.path, issues)
    if (bytes === undefined) continue
    if (file.bytes !== undefined && bytes.length !== file.bytes) {
      issues.error('file_size_mismatch', `${file.path} is ${bytes.length} bytes but the manifest declares ${file.bytes}`, file.path)
    }
    if (sha256Hex(bytes) !== file.sha256) {
      issues.error('file_digest_mismatch', `${file.path} sha256 does not match the manifest`, file.path)
      continue
    }
    resolved.push({ path: file.path, sha256: file.sha256, bytes: bytes.length })
    if (unified !== undefined) {
      try {
        if (opaqueUnifiedFile(file.path)) {
          if (file.path.startsWith('documents/originals/') && bytes.subarray(0, 5).toString('ascii') !== '%PDF-') {
            issues.error('data_file_invalid', file.path + ' does not have a PDF header', file.path)
          }
        } else if (file.path.endsWith('.json')) {
          dataFiles.set(file.path, parseStrictJsonBytes(bytes, file.path).value)
        } else if (file.path.endsWith('.md') && decodePackageText(bytes, file.path).trim().length === 0) {
          issues.error('data_file_invalid', file.path + ' is empty', file.path)
        }
      } catch (error) {
        reportScanError(error, issues)
      }
      continue
    }
    if (file.path.endsWith('.json')) {
      try {
        dataFiles.set(file.path, parseStrictJsonBytes(bytes, file.path).value)
      } catch {
        // checkFileContent below reports the parse failure once.
      }
    }
    const parsedEvidence = checkFileContent({
      path: file.path,
      bytes,
      issues,
      validateDataFile: manifest.profile.validateDataFile,
      evidenceFile: manifest.profile.evidence_file,
    })
    if (parsedEvidence !== undefined) evidence = parsedEvidence
  }
  if (unified !== undefined) {
    if (!issues.hasErrors) {
      try {
        const files = new Map(resolved.map(file => [file.path, file]))
        validateUnifiedPayload({
          manifest: unified,
          files,
          json: dataFiles,
          read(path) {
            const bytes = readFileSync(actual.get(path)!.absolute)
            if (sha256Hex(bytes) !== files.get(path)!.sha256) {
              throw new KnowledgeAssetError('file_digest_mismatch', path + ' changed during payload validation', { path })
            }
            return bytes
          },
        })
      } catch (error) {
        reportScanError(error, issues)
      }
    }
    return issues.hasErrors ? undefined : { record: buildHardwareRecord(manifest, resolved, input), manifest }
  }
  if (evidence === undefined) {
    issues.error('evidence_invalid', `${manifest.profile.evidence_file} is missing or invalid`, manifest.profile.evidence_file)
  }
  if (!issues.hasErrors && input.validateDataSchema !== false && manifest.profile.validatePackage !== undefined) {
    try {
      const manifestValue = parseStrictJsonBytes(manifestBytes, 'manifest.json').value
      manifest.profile.validatePackage({ manifest: manifestValue, files: dataFiles, issues })
    } catch (error) {
      issues.error('structure_profile_violation', error instanceof Error ? error.message : String(error))
    }
  }
  if (issues.hasErrors) return undefined
  return { record: buildHardwareRecord(manifest, resolved, input), manifest }
}

function buildHardwareRecord(manifest: ParsedHardwareManifest, files: readonly AssetFileRecord[], input: StagedVerifyInput): AssetRecord {
  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0)
  const descriptor = {
    ...(manifest.package.title === undefined ? {} : { title: manifest.package.title }),
    ...(manifest.package.vendor === undefined ? {} : { vendor: manifest.package.vendor }),
    ...(manifest.package.family === undefined ? {} : { family: manifest.package.family }),
    ...(manifest.package.series === undefined ? {} : { series: manifest.package.series, family: manifest.package.series }),
  }
  return {
    kind: 'hardware',
    id: manifest.identity.id,
    version: manifest.identity.version,
    content_fingerprint: manifest.content_fingerprint,
    ...(Object.keys(descriptor).length === 0 ? {} : { package: descriptor }),
    format_version: manifest.format_version,
    structure_profile: manifest.structure_profile,
    query_contract: manifest.query_contract,
    distribution: manifest.distribution,
    coverage: manifest.coverage,
    sections: manifest.sections,
    ...(manifest.unified === undefined ? {} : { assets: manifest.unified.assets }),
    files,
    evidence_file: manifest.profile.evidence_file,
    notice: manifest.notice,
    dependencies: manifest.dependencies,
    total_bytes: totalBytes,
    installed_at: input.now().toISOString(),
    install_id: input.installId,
  }
}

/** Check a staged SDK binding or rule set document. */
export function verifyStagedSingle(
  input: StagedVerifyInput & { readonly kind: Exclude<AssetKind, 'hardware'> },
): StagedSingleResult | undefined {
  const limits = input.limits ?? DEFAULT_ASSET_LIMITS
  const { issues } = input
  const documentName = KIND_DOCUMENTS[input.kind]
  let actual: Map<string, SourceFile>
  try {
    actual = scanSourceDirectory(input.directory, limits)
  } catch (error) {
    reportScanError(error, issues)
    return undefined
  }
  checkTree(actual, [], [documentName], (code, message, path) => issues.error(code, message, path))
  const documentBytes = readStagedFile(input.directory, documentName, issues)
  if (documentBytes === undefined) return undefined
  const parsed = input.kind === 'sdk-binding'
    ? parseSdkBindingDocument({ bytes: documentBytes, source: documentName, issues, registry: input.registry, installed: input.installed })
    : parseRulesetDocument({ bytes: documentBytes, source: documentName, issues, registry: input.registry, installed: input.installed })
  if (parsed === undefined || issues.hasErrors) return undefined
  const file: AssetFileRecord = { path: documentName, sha256: sha256Hex(documentBytes), bytes: documentBytes.length }
  const record: AssetRecord = {
    kind: input.kind,
    id: parsed.identity.id,
    version: parsed.identity.version,
    content_fingerprint: parsed.content_fingerprint,
    format_version: parsed.format_version,
    distribution: { status: 'local_only', basis: 'single document asset' },
    files: [file],
    dependencies: parsed.dependencies,
    total_bytes: file.bytes,
    installed_at: input.now().toISOString(),
    install_id: input.installId,
  }
  return { record, document: parsed }
}

/** Recompute the content fingerprint of an installed document from its bytes. */
export function installedFingerprint(root: string, record: Pick<AssetRecord, 'kind' | 'id' | 'version'>): string | undefined {
  const location = locationOf(record)
  const documentName = KIND_DOCUMENTS[record.kind]
  let bytes: Buffer
  try {
    bytes = readFileSync(join(root, ...location.split('/'), ...documentName.split('/')))
  } catch {
    return undefined
  }
  try {
    const { value, floatLexemes } = parseStrictJsonBytes(bytes, documentName)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
    const object = value as Record<string, JsonValue>
    if (record.kind === 'hardware') {
      return object['format_version'] === UNIFIED_FORMAT
        ? unifiedFingerprint(value, floatLexemes)
        : contentDigest(fingerprintInput(object))
    }
    const content: Record<string, JsonValue> = {}
    for (const [key, item] of Object.entries(object)) {
      if (key === 'content_fingerprint') continue
      content[key] = item
    }
    return contentDigest(content)
  } catch {
    return undefined
  }
}

export interface InstalledVerifyInput {
  readonly root: string
  readonly record: AssetRecord
  readonly limits?: AssetLimits
  readonly allowSeriesFileLimit?: boolean
  readonly deep: boolean
}

/**
 * Verify one installed record. `deep` also re-checks every declared file, which
 * is what `verifyAsset` reports; the cheap form only re-derives the fingerprint.
 */
export function verifyInstalledRecord(input: InstalledVerifyInput): VerifyReport {
  const ref = refOf(input.record)
  const issues: AssetIssue[] = []
  const push: ErrorSink = (code, message, path) => {
    issues.push(path === undefined ? { code, message } : { code, message, path })
  }
  const location = locationOf(input.record)
  const directory = join(input.root, ...location.split('/'))
  if (input.record.format_version === UNIFIED_FORMAT) {
    try {
      ensureDirectoryChain(input.root, location, false)
    } catch (error) {
      push(error instanceof KnowledgeAssetError ? error.code : 'io_error', (error as Error).message, location)
      return { status: 'corrupt', ref, issues, checked_files: 0, checked_bytes: 0 }
    }
  }
  const fingerprint = installedFingerprint(input.root, input.record)
  if (fingerprint === undefined) {
    push('asset_corrupt', `${location} has no readable package document`, location)
    return { status: 'corrupt', ref, issues, checked_files: 0, checked_bytes: 0 }
  }
  if (fingerprint !== input.record.content_fingerprint) {
    push('content_fingerprint_mismatch', `${location} content fingerprint no longer matches the index`, location)
    return { status: 'corrupt', ref, issues, checked_files: 0, checked_bytes: 0 }
  }
  if (!input.deep) return { status: 'ok', ref, issues, checked_files: 0, checked_bytes: 0 }
  let actual: Map<string, SourceFile>
  try {
    const limits = input.limits ?? DEFAULT_ASSET_LIMITS
    const effectiveLimits = input.record.format_version === UNIFIED_FORMAT && (input.allowSeriesFileLimit ?? input.limits === undefined)
      ? { ...limits, maxFiles: Math.max(limits.maxFiles, UNIFIED_MAX_FILES) }
      : limits
    actual = scanSourceDirectory(directory, effectiveLimits)
  } catch (error) {
    push(error instanceof KnowledgeAssetError ? error.code : 'io_error', (error as Error).message, location)
    return { status: 'corrupt', ref, issues, checked_files: 0, checked_bytes: 0 }
  }
  checkTree(actual, input.record.files, [KIND_DOCUMENTS[input.record.kind]], push)
  let checkedFiles = 0
  let checkedBytes = 0
  for (const file of input.record.files) {
    const entry = actual.get(file.path)
    if (entry === undefined) continue
    checkedFiles += 1
    checkedBytes += entry.bytes
    if (entry.bytes !== file.bytes) {
      push('file_size_mismatch', `${location}/${file.path} size drifted`, file.path)
      continue
    }
    let bytes: Buffer
    try {
      bytes = readFileSync(join(directory, ...file.path.split('/')))
    } catch {
      push('missing_file', `${location}/${file.path} is missing`, file.path)
      continue
    }
    if (sha256Hex(bytes) !== file.sha256) push('file_digest_mismatch', `${location}/${file.path} sha256 drifted`, file.path)
  }
  return issues.length === 0
    ? { status: 'ok', ref, issues, checked_files: checkedFiles, checked_bytes: checkedBytes }
    : { status: 'corrupt', ref, issues, checked_files: checkedFiles, checked_bytes: checkedBytes }
}
