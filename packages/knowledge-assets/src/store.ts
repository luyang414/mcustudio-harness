import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { canonicalJson, contentDigest, parseStrictJsonBytes, sha256Hex, type JsonValue } from './canonical.js'
import { KnowledgeAssetError, fail, type KnowledgeAssetCode } from './errors.js'
import { IssueCollector } from './issues.js'
import type { AssetIssue } from './issues.js'
import {
  INDEX_FILENAME,
  KIND_DIRECTORIES,
  KIND_DOCUMENTS,
  LOCK_FILENAME,
  STAGE_METADATA_FILENAME,
  STAGE_PAYLOAD_DIRECTORY,
  STAGING_DIRECTORY,
  identityKey,
  locationFor,
  locationOf,
  refOf,
  sameRef,
} from './layout.js'
import { nextIndex, parseAssetRecord, readIndexFile, sortedAssets, sortedOriginals, writeIndexFile } from './index-file.js'
import { parseEvidenceIndex, parseHardwareManifest, type DeclaredAssetFile } from './manifest.js'
import {
  DEFAULT_ASSET_LIMITS,
  candidateDirectoryName,
  ensureDirectoryChain,
  prepareManagedRoot,
  removeManagedTree,
  samePath,
  scanSourceDirectory,
  withinRoot,
  type AssetLimits,
} from './paths.js'
import { DEFAULT_SCHEMA_REGISTRY, type AssetSchemaRegistry } from './profiles.js'
import { assertAssetRef, isAssetRef, parseKnowledgeRelease } from './release.js'
import { bundledDocumentPath, parseUnifiedEvidence, seriesLimits, UNIFIED_FORMAT, UNIFIED_MAX_FILES, type UnifiedManifest } from './unified.js'
import { checkDeclaredTree, installedFingerprint, verifyInstalledRecord, verifyStagedHardware, verifyStagedSingle } from './verify.js'
import type {
  AssetIndexFile,
  AssetIndexSnapshot,
  AssetKind,
  AssetRecord,
  AssetRef,
  AssetResolution,
  CommitImportRequest,
  EmbeddedAssetResolution,
  EvidenceRead,
  ImportPlan,
  ImportReceipt,
  ImportRequest,
  ImportTransactionContext,
  ImportTransactionHooks,
  KnowledgeRelease,
  ManagedFileRead,
  OriginalAvailability,
  OriginalRead,
  RecoveryReport,
  RegisterOriginalRequest,
  RemoveReport,
  ResolvedRelease,
  SourceOriginalRecord,
  VerifyReport,
} from './types.js'

const STAGE_FORMAT = 'mcu-kb-stage/0.1'
const PLAN_FORMAT = 'mcu-kb-import-plan/0.1'
const RECOVERY_FORMAT = 'mcu-kb-recovery/0.1'
const SHA256_PATTERN = /^[a-f0-9]{64}$/
const DEFAULT_READ_BYTES = 16 * 1024 * 1024
const MAX_ORIGINAL_BYTES = 512 * 1024 * 1024
const DEFAULT_LOCK_STALE_MS = 30_000
const DEFAULT_LOCK_WAIT_MS = 5_000

export interface KnowledgeAssetStoreOptions {
  /** Managed knowledge root, normally `<userData>/knowledge`. */
  readonly root: string
  readonly registry?: AssetSchemaRegistry
  readonly limits?: Partial<AssetLimits>
  /** Run the vendored full Schema/reference validation before publishing (default true). */
  readonly validateDataSchema?: boolean
  readonly now?: () => Date
  readonly installId?: () => string
  /** Deterministic transaction boundaries used to prove crash windows. */
  readonly hooks?: ImportTransactionHooks
  /**
   * Index lock timing. `staleMs` only reclaims lock files that carry no usable
   * pid (a crash between create and write); a live owner is never displaced.
   * `waitMs` is how long a waiter polls before returning `store_busy`.
   */
  readonly lock?: LockOptions
}

export interface LockOptions {
  readonly staleMs?: number
  readonly waitMs?: number
}

export interface ResolveOptions {
  readonly kind?: AssetKind
  readonly verify?: 'reference' | 'content'
}

export interface ReadManagedFileOptions {
  readonly kind?: AssetKind
  readonly maxBytes?: number
  readonly verify?: boolean
}

export interface ReadEvidenceOptions {
  readonly verifyOriginal?: 'stat' | 'digest'
}

export interface ReadSourceOriginalOptions {
  readonly offset?: number
  readonly maxBytes?: number
  readonly verify?: boolean
}

type UnifiedManifestRead =
  | { readonly status: 'ok'; readonly manifest: UnifiedManifest }
  | { readonly status: 'error'; readonly code: KnowledgeAssetCode; readonly message: string }

export interface RemoveAssetOptions {
  readonly kind?: AssetKind
  readonly references?: readonly AssetRef[]
}

export interface RecoverOptions {
  readonly references?: readonly AssetRef[]
}

interface StageMetadata {
  readonly format: string
  readonly candidate_id: string
  readonly plan_digest: string
  readonly kind: AssetKind
  readonly ref: AssetRef
  readonly record: AssetRecord
  readonly staged_at: string
  readonly source_label: string
}

function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) fail('cancelled', 'the knowledge import was cancelled')
}

function positiveDuration(value: number | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value <= 0) fail('io_error', `${label} must be a positive integer number of milliseconds`)
  return value
}

function kindOfDirectory(directory: string): AssetKind | undefined {
  for (const [kind, name] of Object.entries(KIND_DIRECTORIES) as [AssetKind, string][]) {
    if (name === directory) return kind
  }
  return undefined
}

function hashFile(path: string, limit: number): { sha256: string; bytes: number } {
  const fd = openSync(path, 'r')
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  let bytes = 0
  try {
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null)
      if (read <= 0) break
      bytes += read
      if (bytes > limit) fail('too_large', `original file exceeds ${limit} bytes`, { path })
      hash.update(buffer.subarray(0, read))
    }
  } finally {
    closeSync(fd)
  }
  return { sha256: hash.digest('hex'), bytes }
}

function readFileRange(path: string, offset: number, maxBytes: number): { bytes: Buffer; nextOffset: number; size: number } {
  const size = statSync(path).size
  const length = Math.max(0, Math.min(maxBytes, size - offset))
  const buffer = Buffer.alloc(length)
  const fd = openSync(path, 'r')
  try {
    let total = 0
    while (total < length) {
      const read = readSync(fd, buffer, total, length - total, offset + total)
      if (read <= 0) break
      total += read
    }
    return { bytes: buffer.subarray(0, total), nextOffset: offset + total, size }
  } finally {
    closeSync(fd)
  }
}

function candidateIdOf(kind: AssetKind, record: AssetRecord): string {
  const digest = sha256Hex(Buffer.from(canonicalJson({
    format: 'mcu-kb-candidate/0.1',
    kind,
    id: record.id,
    version: record.version,
    content_fingerprint: record.content_fingerprint,
    files: record.files.map(file => ({ path: file.path, sha256: file.sha256, bytes: file.bytes })),
  }), 'utf8'))
  return `cand_${digest.slice(0, 32)}`
}

function planDigestOf(candidateId: string, kind: AssetKind, ref: AssetRef): string {
  return contentDigest({
    format: PLAN_FORMAT,
    candidate_id: candidateId,
    kind,
    ref: { id: ref.id, version: ref.version, content_fingerprint: ref.content_fingerprint },
  })
}

function sourceLabelOf(realPath: string): string {
  const label = [...basename(realPath)]
    .filter(character => {
      const code = character.codePointAt(0) ?? 0
      return code >= 0x20 && code !== 0x7f
    })
    .join('')
    .trim()
  return label.length === 0 ? 'candidate' : label.slice(0, 120)
}

function directorySegments(relativePath: string): string {
  const index = relativePath.lastIndexOf('/')
  return index < 0 ? '' : relativePath.slice(0, index)
}

/**
 * Managed knowledge asset store. It owns one userData root, the visibility
 * index and the import transaction:
 *
 *   preflight (stage + verify) → host user confirmation → atomic directory
 *   publish → atomic index update (visibility commit) → recovery sweep.
 *
 * Nothing outside `index.json` is visible; a published directory without an
 * index record is an orphan that `recover()` removes unless a project, history
 * entry or dependency still references it.
 */
export class KnowledgeAssetStore {
  readonly root: string
  private readonly registry: AssetSchemaRegistry
  private readonly validateDataSchema: boolean
  private readonly limits: AssetLimits
  private readonly allowSeriesFileLimit: boolean
  private readonly now: () => Date
  private readonly installId: () => string
  private readonly hooks: ImportTransactionHooks | undefined
  private readonly lockStaleMs: number
  private readonly lockWaitMs: number

  static open(options: KnowledgeAssetStoreOptions): KnowledgeAssetStore {
    if (options === null || typeof options !== 'object') fail('io_error', 'knowledge asset store options are required')
    const root = prepareManagedRoot(options.root)
    return new KnowledgeAssetStore(root, options)
  }

  private constructor(root: string, options: KnowledgeAssetStoreOptions) {
    this.root = root
    this.registry = options.registry ?? DEFAULT_SCHEMA_REGISTRY
    this.validateDataSchema = options.validateDataSchema !== false
    this.limits = { ...DEFAULT_ASSET_LIMITS, ...options.limits }
    this.allowSeriesFileLimit = options.limits?.maxFiles === undefined
    this.now = options.now ?? (() => new Date())
    this.installId = options.installId ?? (() => randomUUID())
    this.hooks = options.hooks
    this.lockStaleMs = positiveDuration(options.lock?.staleMs, DEFAULT_LOCK_STALE_MS, 'lock.staleMs')
    this.lockWaitMs = positiveDuration(options.lock?.waitMs, DEFAULT_LOCK_WAIT_MS, 'lock.waitMs')
  }

  // ---------------------------------------------------------------- index ---

  private index(): AssetIndexFile {
    return readIndexFile(this.root)
  }

  snapshot(): AssetIndexSnapshot {
    const index = this.index()
    return { revision: index.revision, updated_at: index.updated_at, assets: index.assets, originals: index.originals }
  }

  list(kind?: AssetKind): readonly AssetRecord[] {
    const assets = this.index().assets
    return kind === undefined ? assets : assets.filter(record => record.kind === kind)
  }

  get(ref: AssetRef, kind?: AssetKind): AssetRecord | undefined {
    if (!isAssetRef(ref)) return undefined
    return this.index().assets.find(record => record.id === ref.id
      && record.version === ref.version
      && record.content_fingerprint === ref.content_fingerprint
      && (kind === undefined || record.kind === kind))
  }

  // ----------------------------------------------------------- resolution ---

  private resolutionError(ref: AssetRef, code: KnowledgeAssetCode, message: string, kind?: AssetKind): Extract<AssetResolution, { status: 'error' }> {
    return {
      status: 'error',
      ref,
      code,
      message,
      ...(kind === undefined ? {} : { kind }),
    }
  }

  /**
   * Resolve an exact triple. A missing fingerprint is never substituted with
   * another installed version; callers get `package_unavailable` instead.
   */
  resolve(ref: AssetRef, options: ResolveOptions = {}): AssetResolution {
    if (!isAssetRef(ref)) return this.resolutionError(ref, 'invalid_ref', 'asset reference must be a {id, version, content_fingerprint} triple', options.kind)
    const candidates = this.index().assets.filter(record => record.id === ref.id
      && record.version === ref.version
      && (options.kind === undefined || record.kind === options.kind))
    if (candidates.length === 0) {
      return this.resolutionError(ref, 'asset_unavailable', `asset ${ref.id}@${ref.version} is not installed`, options.kind)
    }
    if (candidates.length > 1) {
      return this.resolutionError(ref, 'asset_kind_mismatch', `asset ${ref.id}@${ref.version} is installed as more than one kind; resolve with an explicit kind`, options.kind)
    }
    const record = candidates[0] as AssetRecord
    if (record.content_fingerprint !== ref.content_fingerprint) {
      return this.resolutionError(ref, 'asset_unavailable', `asset ${ref.id}@${ref.version} is installed with a different content fingerprint`, record.kind)
    }
    if (options.verify === 'content') {
      const report = verifyInstalledRecord({ root: this.root, record, limits: this.limits, allowSeriesFileLimit: this.allowSeriesFileLimit, deep: true })
      if (report.status !== 'ok') {
        return this.resolutionError(ref, 'asset_corrupt', `asset ${ref.id}@${ref.version} does not match its fingerprint: ${report.issues[0]?.message ?? 'corrupt'}`, record.kind)
      }
    }
    return {
      status: 'ok',
      kind: record.kind,
      ref: refOf(record),
      record,
      location: locationOf(record),
      integrity: options.verify === 'content' ? 'content' : 'index',
    }
  }

  resolveRelease(release: KnowledgeRelease | unknown): ResolvedRelease {
    const parsed = parseKnowledgeRelease(release)
    const hardware = this.resolve(parsed.hardware, { kind: 'hardware' })
    const sdkBinding = parsed.sdk_binding === null ? { status: 'absent' as const } : this.resolve(parsed.sdk_binding, { kind: 'sdk-binding' })
    const ruleset = parsed.ruleset === null ? { status: 'absent' as const } : this.resolve(parsed.ruleset, { kind: 'ruleset' })
    const issues: AssetIssue[] = []
    if (hardware.status === 'error') issues.push({ code: hardware.code, message: hardware.message })
    if (sdkBinding.status === 'error') issues.push({ code: sdkBinding.code, message: sdkBinding.message })
    if (ruleset.status === 'error') issues.push({ code: ruleset.code, message: ruleset.message })
    const status = hardware.status !== 'ok'
      ? 'unavailable'
      : sdkBinding.status === 'error' || ruleset.status === 'error'
        ? 'degraded'
        : 'ok'
    return { release: parsed, status, hardware, sdk_binding: sdkBinding, ruleset, issues }
  }

  verifyAsset(ref: AssetRef, options: Pick<ResolveOptions, 'kind'> = {}): VerifyReport {
    if (!isAssetRef(ref)) {
      return { status: 'unavailable', ref, issues: [{ code: 'invalid_ref', message: 'asset reference is invalid' }], checked_files: 0, checked_bytes: 0 }
    }
    const candidates = this.index().assets.filter(record => record.id === ref.id
      && record.version === ref.version
      && record.content_fingerprint === ref.content_fingerprint
      && (options.kind === undefined || record.kind === options.kind))
    if (candidates.length !== 1) {
      return {
        status: 'unavailable',
        ref,
        issues: [{ code: candidates.length === 0 ? 'asset_unavailable' : 'asset_kind_mismatch', message: `asset ${ref.id}@${ref.version} is not uniquely installed` }],
        checked_files: 0,
        checked_bytes: 0,
      }
    }
    return verifyInstalledRecord({ root: this.root, record: candidates[0] as AssetRecord, limits: this.limits, allowSeriesFileLimit: this.allowSeriesFileLimit, deep: true })
  }

  // -------------------------------------------------------- managed reads ---

  readUnifiedManifest(ref: AssetRef): UnifiedManifestRead {
    const resolution = this.resolve(ref, { kind: 'hardware' })
    if (resolution.status !== 'ok') return { status: 'error', code: resolution.code, message: resolution.message }
    if (resolution.record.format_version !== UNIFIED_FORMAT) {
      return { status: 'error', code: 'unsupported_format', message: 'asset is not a unified series package' }
    }
    try {
      const directory = ensureDirectoryChain(this.root, resolution.location, false)
      const path = join(directory, 'manifest.json')
      const stat = lstatSync(path)
      if (!stat.isFile() || !samePath(realpathSync.native(path), path)) fail('asset_corrupt', 'manifest is not a regular managed file')
      if (stat.size > this.limits.maxFileBytes) fail('too_large', 'manifest exceeds the configured file size limit')
      const issues = new IssueCollector()
      const limits = this.allowSeriesFileLimit ? { ...this.limits, maxFiles: UNIFIED_MAX_FILES } : this.limits
      const parsed = parseHardwareManifest({
        manifestBytes: readFileSync(path), source: 'manifest.json', registry: this.registry, issues, limits, installed: [],
      })
      if (parsed?.unified === undefined || !sameRef(ref, { ...parsed.identity, content_fingerprint: parsed.content_fingerprint })) {
        return { status: 'error', code: 'asset_corrupt', message: issues.errors[0]?.message ?? 'manifest does not match the installed reference' }
      }
      return { status: 'ok', manifest: parsed.unified }
    } catch (error) {
      return { status: 'error', code: error instanceof KnowledgeAssetError ? error.code : 'asset_corrupt', message: (error as Error).message }
    }
  }

  resolveEmbeddedAsset(hardwareRef: AssetRef, kind: string, assetRef: AssetRef): EmbeddedAssetResolution {
    if (assetRef === null || typeof assetRef !== 'object' || typeof assetRef.id !== 'string'
      || typeof assetRef.version !== 'string' || typeof assetRef.content_fingerprint !== 'string') {
      return { status: 'error', code: 'invalid_ref', message: 'embedded asset reference is invalid' }
    }
    const result = this.readUnifiedManifest(hardwareRef)
    if (result.status !== 'ok') return result
    const asset = result.manifest.assets.find(asset => asset.kind === kind && sameRef(asset, assetRef))
    if (asset === undefined) return { status: 'error', code: 'reference_missing', message: 'embedded asset does not match the requested kind and fixed reference' }
    return { status: 'ok', asset, location: locationFor('hardware', hardwareRef.id, hardwareRef.version) }
  }

  readManagedFile(ref: AssetRef, path: string, options: ReadManagedFileOptions = {}): ManagedFileRead {
    const resolveOptions: ResolveOptions = { verify: 'reference', ...(options.kind === undefined ? {} : { kind: options.kind }) }
    const resolution = this.resolve(ref, resolveOptions)
    if (resolution.status !== 'ok') return { status: 'error', code: resolution.code, message: resolution.message }
    const file = resolution.record.files.find(entry => entry.path === path)
    if (file === undefined) {
      return { status: 'error', code: 'reference_missing', message: `${path} is not a declared file of ${ref.id}@${ref.version}` }
    }
    const maxBytes = options.maxBytes ?? DEFAULT_READ_BYTES
    if (file.bytes > maxBytes) return { status: 'error', code: 'too_large', message: `${path} exceeds the ${maxBytes} byte read limit` }
    if (resolution.record.format_version === UNIFIED_FORMAT) {
      const parent = directorySegments(path)
      try {
        ensureDirectoryChain(this.root, parent === '' ? resolution.location : resolution.location + '/' + parent, false)
      } catch (error) {
        return { status: 'error', code: error instanceof KnowledgeAssetError ? error.code : 'io_error', message: (error as Error).message }
      }
    }
    const absolute = join(this.root, ...resolution.location.split('/'), ...path.split('/'))
    return this.readVerifiedFile(absolute, path, file.bytes, file.sha256, options.verify ?? true)
  }

  private readVerifiedFile(absolute: string, path: string, bytes: number, sha256: string, verify: boolean): ManagedFileRead {
    try {
      const stat = lstatSync(absolute)
      if (stat.isSymbolicLink()) return { status: 'error', code: 'link_not_allowed', message: `${path} is a link` }
      if (!stat.isFile()) return { status: 'error', code: 'asset_corrupt', message: `${path} is not a regular file` }
      const real = realpathSync.native(absolute)
      if (!withinRoot(this.root, real)) return { status: 'error', code: 'link_not_allowed', message: `${path} resolves outside the managed root` }
      if (stat.size !== bytes) return { status: 'error', code: 'asset_corrupt', message: `${path} size changed` }
      const content = readFileSync(absolute)
      if (content.length !== bytes) return { status: 'error', code: 'asset_corrupt', message: `${path} size changed while reading` }
      const digest = sha256Hex(content)
      if (verify && digest !== sha256) {
        return { status: 'error', code: 'asset_corrupt', message: `${path} sha256 does not match the installed record` }
      }
      return { status: 'ok', path, bytes: content, sha256: digest, integrity: verify ? 'verified' : 'unverified' }
    } catch (error) {
      if (error instanceof KnowledgeAssetError) return { status: 'error', code: error.code, message: error.message }
      return { status: 'error', code: 'io_error', message: (error as Error).message }
    }
  }

  /**
   * Evidence lookup returns the source locator even when the original document
   * is absent; only `original.available` changes.
   */
  readEvidence(ref: AssetRef, evidenceId: string, options: ReadEvidenceOptions = {}): EvidenceRead {
    if (typeof evidenceId !== 'string' || evidenceId.length === 0) {
      return { status: 'error', code: 'reference_missing', message: 'evidence id is required' }
    }
    const resolution = this.resolve(ref, { kind: 'hardware' })
    if (resolution.status !== 'ok') return { status: 'error', code: resolution.code, message: resolution.message }
    const evidenceFile = resolution.record.evidence_file
    if (evidenceFile === undefined) {
      return { status: 'error', code: 'evidence_invalid', message: `${ref.id}@${ref.version} declares no evidence file` }
    }
    const fileRead = this.readManagedFile(ref, evidenceFile, { kind: 'hardware' })
    if (fileRead.status !== 'ok') return { status: 'error', code: fileRead.code, message: fileRead.message }
    const issues = new IssueCollector()
    let evidenceIndex
    let unified: UnifiedManifest | undefined
    try {
      const value = parseStrictJsonBytes(fileRead.bytes, evidenceFile).value
      if (resolution.record.format_version === UNIFIED_FORMAT) {
        const result = this.readUnifiedManifest(ref)
        if (result.status !== 'ok') return result
        unified = result.manifest
        evidenceIndex = parseUnifiedEvidence(value, unified.inputs)
      } else {
        evidenceIndex = parseEvidenceIndex(value, evidenceFile, issues)
      }
    } catch (error) {
      return { status: 'error', code: 'evidence_invalid', message: (error as Error).message }
    }
    if (evidenceIndex === undefined) {
      return { status: 'error', code: 'evidence_invalid', message: issues.errors[0]?.message ?? `${evidenceFile} is invalid` }
    }
    const evidence = evidenceIndex.evidence.get(evidenceId)
    if (evidence === undefined) {
      return { status: 'error', code: 'reference_missing', message: `evidence ${evidenceId} is not declared by ${ref.id}@${ref.version}` }
    }
    const source = evidenceIndex.sources.get(evidence.source_ref) ?? null
    const bundled = unified === undefined ? undefined : this.bundledOriginalFile(ref, evidence.source_ref)
    const original = bundled?.status === 'ok'
      ? { available: true, size_bytes: bundled.bytes.length, sha256: bundled.sha256 }
      : bundled?.status === 'error' && bundled.code !== 'source_missing'
        ? { available: false, reason: bundled.code === 'asset_corrupt' ? 'file_sha256_mismatch' as const : 'invalid_original' as const }
        : this.originalAvailability(evidence.source_ref, options.verifyOriginal ?? 'stat', unified === undefined ? undefined : source?.fingerprint)
    return { status: 'ok', ref: refOf(resolution.record), evidence, source, original }
  }

  private bundledOriginalFile(ref: AssetRef, sourceId: string): ManagedFileRead {
    const index = this.readManagedFile(ref, 'documents/index.json', { kind: 'hardware', maxBytes: this.limits.maxFileBytes })
    if (index.status !== 'ok') return index.code === 'reference_missing'
      ? { status: 'error', code: 'source_missing', message: 'package has no document index' }
      : index
    try {
      const path = bundledDocumentPath(parseStrictJsonBytes(index.bytes, index.path).value, sourceId)
      return path === undefined
        ? { status: 'error', code: 'source_missing', message: 'no bundled document for ' + sourceId }
        : this.readManagedFile(ref, path, { kind: 'hardware', maxBytes: this.limits.maxFileBytes })
    } catch (error) {
      return { status: 'error', code: 'original_invalid', message: (error as Error).message }
    }
  }

  /** Read a range of a package-bundled document after verifying the entire managed file. */
  readBundledOriginal(ref: AssetRef, sourceId: string, options: Omit<ReadSourceOriginalOptions, 'verify'> = {}): OriginalRead {
    const resolved = this.resolve(ref, { kind: 'hardware' })
    if (resolved.status !== 'ok') return resolved
    if (resolved.record.format_version !== UNIFIED_FORMAT) return { status: 'error', code: 'unsupported_format', message: 'asset is not a unified series package' }
    const offset = options.offset ?? 0
    const maxBytes = options.maxBytes ?? 1024 * 1024
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > DEFAULT_READ_BYTES) {
      return { status: 'error', code: 'original_invalid', message: 'invalid original read range' }
    }
    const file = this.bundledOriginalFile(ref, sourceId)
    if (file.status !== 'ok') return file
    if (offset > file.bytes.length) return { status: 'error', code: 'original_invalid', message: 'offset is past the end of the original' }
    const nextOffset = Math.min(offset + maxBytes, file.bytes.length)
    return {
      status: 'ok', source_id: sourceId, bytes: Buffer.from(file.bytes.subarray(offset, nextOffset)),
      offset, next_offset: nextOffset, size_bytes: file.bytes.length, sha256: file.sha256, integrity: 'verified',
    }
  }

  private originalAvailability(sourceId: string, mode: 'stat' | 'digest', fingerprint?: string): OriginalAvailability {
    const registered = this.index().originals.find(original => original.source_id === sourceId)
    if (registered === undefined) return { available: false, reason: 'not_registered' }
    if (fingerprint !== undefined && fingerprint !== 'sha256:' + registered.sha256) {
      return { available: false, reason: 'file_sha256_mismatch', size_bytes: registered.bytes, sha256: registered.sha256 }
    }
    try {
      const stat = lstatSync(registered.path)
      if (stat.isSymbolicLink() || !stat.isFile()) return { available: false, reason: 'invalid_original' }
      if (stat.size !== registered.bytes) {
        return { available: false, reason: 'file_sha256_mismatch', size_bytes: stat.size, sha256: registered.sha256 }
      }
      if (mode === 'digest') {
        const hashed = hashFile(registered.path, MAX_ORIGINAL_BYTES)
        if (hashed.sha256 !== registered.sha256) {
          return { available: false, reason: 'file_sha256_mismatch', size_bytes: hashed.bytes, sha256: hashed.sha256 }
        }
      }
      return { available: true, size_bytes: registered.bytes, sha256: registered.sha256 }
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? { available: false, reason: 'source_missing' }
        : { available: false, reason: 'invalid_original' }
    }
  }

  registerSourceOriginal(input: RegisterOriginalRequest): SourceOriginalRecord {
    if (input === null || typeof input !== 'object') fail('original_invalid', 'original registration is required')
    if (typeof input.source_id !== 'string' || input.source_id.length === 0 || /\s/.test(input.source_id) || input.source_id.length > 200) {
      fail('original_invalid', 'source_id must be a non-empty identifier without whitespace')
    }
    if (typeof input.path !== 'string' || !isAbsolute(input.path)) {
      fail('original_invalid', 'original path must be absolute; the host decides physical paths')
    }
    if (input.label !== undefined && (typeof input.label !== 'string' || input.label.length > 200)) {
      fail('original_invalid', 'original label must be at most 200 characters')
    }
    let real: string
    let size: number
    try {
      const stat = lstatSync(input.path)
      if (stat.isSymbolicLink()) fail('link_not_allowed', 'original file must not be a link', { path: input.path })
      if (!stat.isFile()) fail('original_invalid', 'original path is not a regular file', { path: input.path })
      size = stat.size
      real = realpathSync.native(input.path)
    } catch (error) {
      if (error instanceof KnowledgeAssetError) throw error
      fail('original_invalid', `original file is not readable: ${(error as Error).message}`, { path: input.path })
    }
    if (size > MAX_ORIGINAL_BYTES) fail('too_large', `original file exceeds ${MAX_ORIGINAL_BYTES} bytes`, { path: input.path })
    const hashed = hashFile(real, MAX_ORIGINAL_BYTES)
    if (input.sha256 !== undefined) {
      if (typeof input.sha256 !== 'string' || !SHA256_PATTERN.test(input.sha256)) {
        fail('original_invalid', 'declared original sha256 must be 64 lowercase hex characters')
      }
      if (hashed.sha256 !== input.sha256) {
        fail('file_sha256_mismatch', 'declared original sha256 does not match the file on disk', { path: input.path })
      }
    }
    const record: SourceOriginalRecord = {
      source_id: input.source_id,
      path: real,
      sha256: hashed.sha256,
      bytes: hashed.bytes,
      ...(input.label === undefined ? {} : { label: input.label }),
      registered_at: this.now().toISOString(),
    }
    const release = this.acquireLock()
    try {
      const index = this.index()
      const originals = sortedOriginals([...index.originals.filter(original => original.source_id !== record.source_id), record])
      writeIndexFile(this.root, nextIndex(index, this.now().toISOString(), index.assets, originals))
    } finally {
      release()
    }
    return record
  }

  unregisterSourceOriginal(sourceId: string): boolean {
    const release = this.acquireLock()
    try {
      const index = this.index()
      const remaining = index.originals.filter(original => original.source_id !== sourceId)
      if (remaining.length === index.originals.length) return false
      writeIndexFile(this.root, nextIndex(index, this.now().toISOString(), index.assets, remaining))
      return true
    } finally {
      release()
    }
  }

  /** Read a registered original by opaque source id; the physical path never leaves the store. */
  readSourceOriginal(sourceId: string, options: ReadSourceOriginalOptions = {}): OriginalRead {
    const index = this.index()
    const registered = index.originals.find(original => original.source_id === sourceId)
    if (registered === undefined) return { status: 'error', code: 'source_missing', message: `no original is registered for ${sourceId}` }
    const offset = options.offset ?? 0
    if (!Number.isSafeInteger(offset) || offset < 0) return { status: 'error', code: 'original_invalid', message: 'offset must be a non-negative integer' }
    const maxBytes = options.maxBytes ?? 1024 * 1024
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > DEFAULT_READ_BYTES) {
      return { status: 'error', code: 'original_invalid', message: `maxBytes must be 1..${DEFAULT_READ_BYTES}` }
    }
    try {
      const stat = lstatSync(registered.path)
      if (stat.isSymbolicLink() || !stat.isFile()) return { status: 'error', code: 'original_invalid', message: 'registered original is not a regular file' }
      if (stat.size !== registered.bytes) {
        return { status: 'error', code: 'file_sha256_mismatch', message: 'registered original changed size' }
      }
      if (options.verify !== false) {
        const hashed = hashFile(registered.path, MAX_ORIGINAL_BYTES)
        if (hashed.sha256 !== registered.sha256) {
          return { status: 'error', code: 'file_sha256_mismatch', message: 'registered original no longer matches its sha256' }
        }
      }
      if (offset > registered.bytes) return { status: 'error', code: 'original_invalid', message: 'offset is past the end of the original' }
      const range = readFileRange(registered.path, offset, maxBytes)
      return {
        status: 'ok',
        source_id: sourceId,
        bytes: range.bytes,
        offset,
        next_offset: range.nextOffset,
        size_bytes: range.size,
        sha256: registered.sha256,
        integrity: options.verify === false ? 'unverified' : 'verified',
      }
    } catch (error) {
      if (error instanceof KnowledgeAssetError) return { status: 'error', code: error.code, message: error.message }
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? { status: 'error', code: 'source_missing', message: 'registered original is missing' }
        : { status: 'error', code: 'io_error', message: (error as Error).message }
    }
  }

  // --------------------------------------------------------------- import ---

  /**
   * Stage a candidate below the managed root and verify the staged bytes.
   * The returned plan can only be committed through `commitImport` with the
   * same `candidate_id`/`plan_digest`, which the host fills only after the user
   * confirms the displayed package facts.
   *
   * The whole staging, verification and plan generation runs under the same
   * index lock as commit/recovery/cancel, so a concurrent `recover()` cannot
   * sweep a staging directory that is still in use. The lock is released on
   * success, rejection, cancellation and exception. Transaction hooks run
   * inside the lock and must not re-enter this store.
   */
  async preflightImport(request: ImportRequest): Promise<ImportPlan> {
    const release = this.acquireLock()
    try {
      return await this.preflightImportLocked(request)
    } finally {
      release()
    }
  }

  private async preflightImportLocked(request: ImportRequest): Promise<ImportPlan> {
    if (request === null || typeof request !== 'object') fail('io_error', 'import request is required')
    const kind = request.kind
    if (kind !== 'hardware' && kind !== 'sdk-binding' && kind !== 'ruleset') fail('unsupported_asset_kind', `unknown asset kind ${JSON.stringify(kind ?? null)}`)
    throwIfCancelled(request.signal)
    const sourceReal = this.prepareSourceDirectory(request.sourceDirectory)
    const sourceLabel = sourceLabelOf(sourceReal)
    const stagingRoot = ensureDirectoryChain(this.root, STAGING_DIRECTORY, true)
    const stagingDirectory = mkdtempSync(join(stagingRoot, 'staged-'))
    const payloadDirectory = join(stagingDirectory, STAGE_PAYLOAD_DIRECTORY)
    mkdirSync(payloadDirectory)
    const issues = new IssueCollector()
    let hookPhase = false
    let finalDirectory: string | undefined
    const cleanup = (): void => {
      try {
        removeManagedTree(this.root, stagingDirectory)
      } catch {
        // recover() sweeps staging directories that cannot be removed here.
      }
      if (finalDirectory !== undefined) {
        try {
          removeManagedTree(this.root, finalDirectory)
        } catch {
          // recover() sweeps staging directories that cannot be removed here.
        }
      }
    }
    const rejected = (): ImportPlan => {
      cleanup()
      const index = this.index()
      return {
        format: PLAN_FORMAT,
        candidate_id: '',
        plan_digest: '',
        kind,
        action: 'rejected',
        ref: null,
        identity: null,
        record: null,
        issues: issues.issues,
        requires_confirmation: true,
        reuse: null,
        index_revision: index.revision,
        managed_location: null,
        staged_files: 0,
        staged_bytes: 0,
        source_label: sourceLabel,
      }
    }
    try {
      const limits = seriesLimits(this.limits, sourceReal, kind === 'hardware' && this.allowSeriesFileLimit)
      const sourceFiles = scanSourceDirectory(sourceReal, limits)
      const documentName = KIND_DOCUMENTS[kind]
      const documentEntry = sourceFiles.get(documentName)
      if (documentEntry === undefined) {
        issues.error('missing_file', `${documentName} is missing`, documentName)
        return rejected()
      }
      const installed = this.index().assets
      let declared: readonly DeclaredAssetFile[]
      if (kind === 'hardware') {
        const preIssues = new IssueCollector()
        const manifest = parseHardwareManifest({
          manifestBytes: readFileSync(documentEntry.absolute),
          source: documentName,
          issues: preIssues,
          registry: this.registry,
          limits,
          installed,
        })
        issues.merge(preIssues.issues)
        if (manifest === undefined) return rejected()
        declared = manifest.files
      } else {
        declared = []
      }
      checkDeclaredTree(sourceFiles, declared, [documentName], (code, message, path) => issues.error(code, message, path))
      if (issues.hasErrors) return rejected()

      const copies = [documentName, ...declared.map(file => file.path)]
      for (const relativePath of new Set(copies)) {
        throwIfCancelled(request.signal)
        const entry = sourceFiles.get(relativePath)
        if (entry === undefined) continue
        if (entry.bytes > this.limits.maxFileBytes) {
          issues.error('too_large', `${relativePath} exceeds ${this.limits.maxFileBytes} bytes`, relativePath)
          continue
        }
        const bytes = readFileSync(entry.absolute)
        if (bytes.length !== entry.bytes) {
          issues.error('file_size_mismatch', `${relativePath} changed while staging`, relativePath)
          continue
        }
        const parent = directorySegments(relativePath)
        if (parent !== '') ensureDirectoryChain(payloadDirectory, parent, true)
        writeFileSync(join(payloadDirectory, ...relativePath.split('/')), bytes, { flag: 'wx' })
      }
      throwIfCancelled(request.signal)
      if (issues.hasErrors) return rejected()

      const verifyInput = {
        directory: payloadDirectory,
        registry: this.registry,
        limits,
        installed,
        now: this.now,
        installId: this.installId(),
        issues,
        ...(this.validateDataSchema ? {} : { validateDataSchema: false }),
      }
      const verified = kind === 'hardware'
        ? verifyStagedHardware(verifyInput)
        : verifyStagedSingle({ ...verifyInput, kind })
      if (verified === undefined) return rejected()
      const record = verified.record
      const ref = refOf(record)
      const candidateId = candidateIdOf(kind, record)
      const planDigest = planDigestOf(candidateId, kind, ref)
      const action = this.planAction(record, ref, issues)
      if (action.action === 'rejected') {
        const existingIndex = this.index()
        cleanup()
        return {
          format: PLAN_FORMAT,
          candidate_id: candidateId,
          plan_digest: planDigest,
          kind,
          action: 'rejected',
          ref,
          identity: { id: ref.id, version: ref.version },
          record: null,
          issues: issues.issues,
          requires_confirmation: true,
          reuse: null,
          index_revision: existingIndex.revision,
          managed_location: null,
          staged_files: record.files.length,
          staged_bytes: record.total_bytes,
          source_label: sourceLabel,
        }
      }
      const metadata: StageMetadata = {
        format: STAGE_FORMAT,
        candidate_id: candidateId,
        plan_digest: planDigest,
        kind,
        ref,
        record,
        staged_at: this.now().toISOString(),
        source_label: sourceLabel,
      }
      writeFileSync(join(stagingDirectory, STAGE_METADATA_FILENAME), Buffer.from(`${canonicalJson(metadata)}\n`, 'utf8'), { flag: 'wx' })
      finalDirectory = join(stagingRoot, candidateDirectoryName(candidateId))
      if (existsSync(finalDirectory)) removeManagedTree(this.root, finalDirectory)
      renameSync(stagingDirectory, finalDirectory)
      if (this.hooks?.afterStaging !== undefined) {
        hookPhase = true
        await this.hooks.afterStaging({ kind, ref, candidate_id: candidateId, managed_location: locationOf(record) })
        hookPhase = false
      }
      const plan: ImportPlan = {
        format: PLAN_FORMAT,
        candidate_id: candidateId,
        plan_digest: planDigest,
        kind,
        action: action.action,
        ref,
        identity: { id: ref.id, version: ref.version },
        record,
        issues: issues.issues,
        requires_confirmation: true,
        reuse: action.reuse,
        index_revision: action.indexRevision,
        managed_location: locationOf(record),
        staged_files: record.files.length,
        staged_bytes: record.total_bytes,
        source_label: sourceLabel,
      }
      if (action.action === 'conflict') {
        cleanup()
        return plan
      }
      return plan
    } catch (error) {
      if (hookPhase) throw error
      if (error instanceof KnowledgeAssetError) {
        if (error.code === 'cancelled') {
          cleanup()
          throw error
        }
        issues.error(error.code, error.message, error.detail.path)
        return rejected()
      }
      cleanup()
      throw error
    }
  }

  private planAction(record: AssetRecord, ref: AssetRef, issues: IssueCollector): { action: 'install' | 'reuse' | 'conflict' | 'rejected'; reuse: AssetRef | null; indexRevision: number } {
    const index = this.index()
    const existing = index.assets.find(candidate => candidate.kind === record.kind
      && candidate.id === record.id
      && candidate.version === record.version)
    if (existing === undefined) return { action: 'install', reuse: null, indexRevision: index.revision }
    if (existing.content_fingerprint !== ref.content_fingerprint) {
      issues.error('asset_conflict', `same identity is already installed with a different fingerprint: ${locationOf(existing)}`, locationOf(existing))
      return { action: 'conflict', reuse: null, indexRevision: index.revision }
    }
    const report = verifyInstalledRecord({ root: this.root, record: existing, limits: this.limits, allowSeriesFileLimit: this.allowSeriesFileLimit, deep: true })
    if (report.status !== 'ok') {
      issues.error('asset_corrupt', `installed ${identityKey(ref)} no longer matches its fingerprint`, locationOf(existing))
      return { action: 'rejected', reuse: null, indexRevision: index.revision }
    }
    return { action: 'reuse', reuse: refOf(existing), indexRevision: index.revision }
  }

  private prepareSourceDirectory(input: unknown): string {
    if (typeof input !== 'string' || input.length === 0) fail('io_error', 'candidate directory is required')
    const absolute = resolve(input)
    let stat
    try {
      stat = lstatSync(absolute)
    } catch {
      fail('io_error', `candidate directory does not exist: ${absolute}`, { path: absolute })
    }
    if (stat.isSymbolicLink()) fail('link_not_allowed', 'candidate directory must not be a link', { path: absolute })
    if (!stat.isDirectory()) fail('io_error', 'candidate path is not a directory', { path: absolute })
    const real = realpathSync.native(absolute)
    if (withinRoot(this.root, real)) {
      fail('unsafe_path', 'candidate directory must be outside the managed knowledge root', { path: absolute })
    }
    return real
  }

  private readStageMetadata(candidateId: string): StageMetadata {
    const directory = join(this.root, STAGING_DIRECTORY, candidateDirectoryName(candidateId))
    const metadataPath = join(directory, STAGE_METADATA_FILENAME)
    let bytes: Buffer
    try {
      bytes = readFileSync(metadataPath)
    } catch {
      fail('candidate_unknown', 'no staged candidate matches this import plan', { path: candidateId })
    }
    const value = parseStrictJsonBytes(bytes, STAGE_METADATA_FILENAME).value
    if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('candidate_unknown', 'staged candidate metadata is invalid', { path: candidateId })
    const object = value as Record<string, unknown>
    if (object['format'] !== STAGE_FORMAT) fail('candidate_unknown', 'staged candidate metadata version is invalid', { path: candidateId })
    if (object['candidate_id'] !== candidateId) fail('plan_changed', 'staged candidate belongs to a different plan', { path: candidateId })
    const planDigest = object['plan_digest']
    if (typeof planDigest !== 'string') fail('candidate_unknown', 'staged candidate has no plan digest', { path: candidateId })
    const kind = object['kind']
    if (kind !== 'hardware' && kind !== 'sdk-binding' && kind !== 'ruleset') fail('candidate_unknown', 'staged candidate kind is invalid', { path: candidateId })
    const stagedAt = object['staged_at']
    if (typeof stagedAt !== 'string') fail('candidate_unknown', 'staged candidate timestamp is invalid', { path: candidateId })
    const ref = assertAssetRef(object['ref'], 'staged ref')
    const record = parseAssetRecord(object['record'] as JsonValue, 'stage.record')
    return {
      format: STAGE_FORMAT,
      candidate_id: candidateId,
      plan_digest: planDigest,
      kind,
      ref,
      record,
      staged_at: stagedAt,
      source_label: typeof object['source_label'] === 'string' ? object['source_label'] : 'candidate',
    }
  }

  /**
   * Publish a staged candidate after host user confirmation: verify the staged
   * bytes again, move the payload directory into place, then commit the index.
   * The index rename is the only visibility commit point.
   */
  async commitImport(request: CommitImportRequest): Promise<ImportReceipt> {
    if (request === null || typeof request !== 'object') fail('io_error', 'commit request is required')
    const confirmation = request.confirmation
    if (confirmation === null || typeof confirmation !== 'object' || confirmation.confirmed !== true) {
      fail('confirmation_required', 'publishing a knowledge asset requires explicit user confirmation')
    }
    if (typeof confirmation.confirmed_by !== 'string' || confirmation.confirmed_by.length === 0 || confirmation.confirmed_by.length > 200) {
      fail('confirmation_required', 'confirmation must record who confirmed the import')
    }
    if (typeof confirmation.confirmed_at !== 'string' || Number.isNaN(Date.parse(confirmation.confirmed_at))) {
      fail('confirmation_required', 'confirmation must record when the import was confirmed')
    }
    if (typeof request.plan_digest !== 'string' || request.plan_digest.length === 0) fail('plan_changed', 'plan digest is required')
    throwIfCancelled(request.signal)
    const release = this.acquireLock()
    try {
      const metadata = this.readStageMetadata(request.candidate_id)
      if (metadata.plan_digest !== request.plan_digest) {
        fail('plan_changed', 'the staged candidate does not match the confirmed plan')
      }
      const stagingRoot = join(this.root, STAGING_DIRECTORY, metadata.candidate_id)
      const payloadDirectory = join(stagingRoot, STAGE_PAYLOAD_DIRECTORY)
      const issues = new IssueCollector()
      const installed = this.index().assets
      const verifyInput = {
        directory: payloadDirectory,
        registry: this.registry,
        limits: this.limits,
        allowSeriesFileLimit: this.allowSeriesFileLimit,
        installed,
        now: this.now,
        installId: this.installId(),
        issues,
        ...(this.validateDataSchema ? {} : { validateDataSchema: false }),
      }
      const verified = metadata.kind === 'hardware'
        ? verifyStagedHardware(verifyInput)
        : verifyStagedSingle({ ...verifyInput, kind: metadata.kind })
      if (verified === undefined) {
        this.removeStaging(metadata.candidate_id)
        return this.receipt('failed', issues.issues[0]?.code ?? 'invalid_manifest', null, null, this.index().revision, null, false, issues.issues)
      }
      const record = verified.record
      const ref = refOf(record)
      if (!sameRef(ref, metadata.ref) || record.kind !== metadata.kind) {
        this.removeStaging(metadata.candidate_id)
        return this.receipt('failed', 'plan_changed', null, null, this.index().revision, null, false, [{ code: 'plan_changed', severity: 'error', message: 'staged bytes no longer match the confirmed candidate' }])
      }
      throwIfCancelled(request.signal)
      const index = this.index()
      const existing = index.assets.find(candidate => candidate.kind === record.kind
        && candidate.id === record.id
        && candidate.version === record.version)
      if (existing !== undefined) {
        if (existing.content_fingerprint !== ref.content_fingerprint) {
          this.removeStaging(metadata.candidate_id)
          return this.receipt('failed', 'asset_conflict', ref, null, index.revision, null, false, [{ code: 'asset_conflict', severity: 'error', message: 'same identity is already installed with a different fingerprint' }])
        }
        const report = verifyInstalledRecord({ root: this.root, record: existing, limits: this.limits, allowSeriesFileLimit: this.allowSeriesFileLimit, deep: true })
        if (report.status !== 'ok') {
          this.removeStaging(metadata.candidate_id)
          return this.receipt('failed', 'asset_corrupt', ref, null, index.revision, null, false, [{ code: 'asset_corrupt', severity: 'error', message: 'the installed copy no longer matches its fingerprint' }])
        }
        this.removeStaging(metadata.candidate_id)
        return this.receipt('reused', undefined, ref, existing, index.revision, locationOf(existing), true, [])
      }
      const location = locationFor(record.kind, record.id, record.version)
      const target = join(this.root, ...location.split('/'))
      ensureDirectoryChain(this.root, `${KIND_DIRECTORIES[record.kind]}/${record.id}`, true)
      if (existsSync(target)) {
        // A directory without an index record is a crash leftover; it is never visible.
        removeManagedTree(this.root, target)
      }
      const context: ImportTransactionContext = { kind: record.kind, ref, candidate_id: metadata.candidate_id, managed_location: location }
      if (this.hooks?.beforePublish !== undefined) await this.hooks.beforePublish(context)
      renameSync(payloadDirectory, target)
      if (this.hooks?.beforeIndexCommit !== undefined) await this.hooks.beforeIndexCommit(context)
      const committed = nextIndex(index, this.now().toISOString(), sortedAssets([...index.assets, record]), index.originals)
      try {
        writeIndexFile(this.root, committed)
      } catch (error) {
        let cleanup: 'rolled-back' | 'pending' = 'rolled-back'
        try {
          removeManagedTree(this.root, target)
        } catch {
          cleanup = 'pending'
        }
        this.removeStaging(metadata.candidate_id)
        const code = error instanceof KnowledgeAssetError ? error.code : 'index_commit_failed'
        return this.receipt('failed', code, ref, null, index.revision, null, false, [{
          code,
          severity: 'error',
          message: `the index commit failed; published directory cleanup was ${cleanup}`,
        }])
      }
      if (this.hooks?.afterIndexCommit !== undefined) await this.hooks.afterIndexCommit(context)
      this.removeStaging(metadata.candidate_id)
      return this.receipt('installed', undefined, ref, record, committed.revision, location, false, [])
    } finally {
      release()
    }
  }

  private receipt(
    status: ImportReceipt['status'],
    code: ImportReceipt['code'],
    ref: AssetRef | null,
    record: AssetRecord | null,
    indexRevision: number,
    managedLocation: string | null,
    reused: boolean,
    issues: ImportReceipt['issues'],
  ): ImportReceipt {
    return {
      format: 'mcu-kb-import/0.1',
      status,
      ...(code === undefined ? {} : { code }),
      ref,
      record,
      index_revision: indexRevision,
      managed_location: managedLocation,
      reused,
      issues,
    }
  }

  private removeStaging(candidateId: string): void {
    try {
      removeManagedTree(this.root, join(this.root, STAGING_DIRECTORY, candidateDirectoryName(candidateId)))
    } catch {
      // recover() removes staging directories that are still locked.
    }
  }

  /** Drop a staged candidate when the user declines the import. */
  cancelImport(candidateId: string): boolean {
    const release = this.acquireLock()
    try {
      const directory = join(this.root, STAGING_DIRECTORY, candidateDirectoryName(candidateId))
      if (!existsSync(directory)) return false
      removeManagedTree(this.root, directory)
      return true
    } finally {
      release()
    }
  }

  // ------------------------------------------------------------ lifecycle ---

  /**
   * Sweep crash leftovers. Staging never becomes visible, and a published
   * directory without an index record is removed unless a caller-supplied
   * project/history/dependency reference still points at it.
   */
  recover(options: RecoverOptions = {}): RecoveryReport {
    const references = options.references ?? []
    const release = this.acquireLock()
    try {
      const index = this.index()
      const issues: AssetIssue[] = []
      const removedStaging: string[] = []
      const removedOrphans: string[] = []
      const retained: string[] = []
      const stagingRoot = join(this.root, STAGING_DIRECTORY)
      if (existsSync(stagingRoot)) {
        for (const entry of readdirSync(stagingRoot)) {
          const target = join(stagingRoot, entry)
          try {
            const stat = lstatSync(target)
            if (stat.isDirectory() && !stat.isSymbolicLink()) removeManagedTree(this.root, target)
            else unlinkSync(target)
            removedStaging.push(`${STAGING_DIRECTORY}/${entry}`)
          } catch (error) {
            issues.push({ code: 'io_error', message: `cannot clear staging entry ${entry}: ${(error as Error).message}`, path: `${STAGING_DIRECTORY}/${entry}` })
          }
        }
      }
      for (const name of readdirSync(this.root)) {
        if (!name.startsWith(`${INDEX_FILENAME}.tmp-`)) continue
        try {
          unlinkSync(join(this.root, name))
        } catch {
          // A concurrent writer may have renamed its temporary file already.
        }
      }
      for (const directoryName of Object.values(KIND_DIRECTORIES)) {
        const kind = kindOfDirectory(directoryName)
        if (kind === undefined) continue
        const kindPath = join(this.root, directoryName)
        if (!existsSync(kindPath)) continue
        const kindStat = lstatSync(kindPath)
        if (kindStat.isSymbolicLink() || !kindStat.isDirectory()) {
          issues.push({ code: 'link_not_allowed', message: `${directoryName} must be a real directory`, path: directoryName })
          continue
        }
        for (const idName of readdirSync(kindPath)) {
          const idPath = join(kindPath, idName)
          const idStat = lstatSync(idPath)
          if (idStat.isSymbolicLink() || !idStat.isDirectory()) {
            issues.push({ code: 'unexpected_entry', message: `${directoryName}/${idName} is not a managed asset directory`, path: `${directoryName}/${idName}` })
            continue
          }
          for (const versionName of readdirSync(idPath)) {
            const versionPath = join(idPath, versionName)
            const versionStat = lstatSync(versionPath)
            if (versionStat.isSymbolicLink() || !versionStat.isDirectory()) {
              issues.push({ code: 'unexpected_entry', message: `${directoryName}/${idName}/${versionName} is not a managed asset directory`, path: `${directoryName}/${idName}/${versionName}` })
              continue
            }
            const location = `${directoryName}/${idName}/${versionName}`
            const record = index.assets.find(candidate => candidate.kind === kind
              && candidate.id === idName
              && candidate.version === versionName)
            if (record !== undefined) {
              const report = verifyInstalledRecord({ root: this.root, record, limits: this.limits, allowSeriesFileLimit: this.allowSeriesFileLimit, deep: false })
              if (report.status !== 'ok') {
                issues.push({ code: 'asset_corrupt', message: `${location} does not match its index record`, path: location })
              }
              continue
            }
            const fingerprint = installedFingerprint(this.root, { kind, id: idName, version: versionName })
            const referenced = references.some(reference => reference.id === idName
              && reference.version === versionName
              && (fingerprint === undefined || reference.content_fingerprint === fingerprint))
            if (referenced) {
              retained.push(location)
              continue
            }
            removeManagedTree(this.root, versionPath)
            removedOrphans.push(location)
          }
          try {
            if (readdirSync(idPath).length === 0) rmdirSync(idPath)
          } catch {
            // A concurrent import may have written a new version directory.
          }
        }
      }
      return {
        format: RECOVERY_FORMAT,
        index_revision: index.revision,
        removed_staging: removedStaging,
        removed_orphans: removedOrphans,
        retained_referenced: retained,
        issues,
      }
    } finally {
      release()
    }
  }

  /** Remove one asset, refusing while a project, history entry or dependency still references it. */
  removeAsset(ref: AssetRef, options: RemoveAssetOptions = {}): RemoveReport {
    if (!isAssetRef(ref)) return { status: 'unavailable', ref, code: 'invalid_ref', index_revision: this.index().revision, cleanup: 'done' }
    const release = this.acquireLock()
    try {
      const index = this.index()
      const matches = index.assets.filter(record => record.id === ref.id
        && record.version === ref.version
        && record.content_fingerprint === ref.content_fingerprint
        && (options.kind === undefined || record.kind === options.kind))
      if (matches.length !== 1) {
        return {
          status: 'unavailable',
          ref,
          code: matches.length === 0 ? 'asset_unavailable' : 'asset_kind_mismatch',
          index_revision: index.revision,
          cleanup: 'done',
        }
      }
      const record = matches[0] as AssetRecord
      const references = options.references ?? []
      if (references.some(reference => reference.id === ref.id && reference.version === ref.version && reference.content_fingerprint === ref.content_fingerprint)) {
        return { status: 'refused', ref, code: 'referenced_asset', message: 'a project or history entry still references this asset', index_revision: index.revision, cleanup: 'done' }
      }
      const dependent = index.assets.find(candidate => candidate.dependencies.some(dependency => dependency.id === ref.id
        && dependency.version === ref.version
        && dependency.content_fingerprint === ref.content_fingerprint))
      if (dependent !== undefined) {
        return {
          status: 'refused',
          ref,
          code: 'referenced_asset',
          message: `${dependent.kind} ${dependent.id}@${dependent.version} depends on this asset`,
          index_revision: index.revision,
          cleanup: 'done',
        }
      }
      const committed = nextIndex(index, this.now().toISOString(), index.assets.filter(candidate => candidate !== record), index.originals)
      writeIndexFile(this.root, committed)
      let cleanup: 'done' | 'pending' = 'done'
      try {
        removeManagedTree(this.root, join(this.root, ...locationOf(record).split('/')))
      } catch {
        cleanup = 'pending'
      }
      return { status: 'removed', ref, index_revision: committed.revision, cleanup }
    } finally {
      release()
    }
  }

  // ---------------------------------------------------------------- locks ---

  /**
   * Index lock shared by staging (preflight), commit, recovery, original
   * registration and removal. Waiters poll until `lockWaitMs` and then return
   * `store_busy`; they never displace a lock whose owner process is still alive,
   * because stealing a live lock could delete another import's staging.
   */
  private acquireLock(): () => void {
    const lockPath = join(this.root, LOCK_FILENAME)
    const deadline = Date.now() + this.lockWaitMs
    for (;;) {
      try {
        const fd = openSync(lockPath, 'wx')
        try {
          writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }))
        } finally {
          closeSync(fd)
        }
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          fail('store_busy', `cannot create the knowledge index lock: ${(error as Error).message}`)
        }
        if (this.reclaimDeadLock(lockPath)) continue
        if (Date.now() >= deadline) {
          fail('store_busy', 'another knowledge asset operation is in progress', { path: LOCK_FILENAME })
        }
        sleepSync(25)
      }
    }
    return () => {
      try {
        const raw = readFileSync(lockPath, 'utf8')
        const info = JSON.parse(raw) as { pid?: number }
        if (info.pid === process.pid) unlinkSync(lockPath)
      } catch {
        // Already released or replaced by another writer.
      }
    }
  }

  /**
   * Reclaim a lock only when its owner is provably gone.
   *
   * - A live pid (including this process re-entering the store) is never
   *   displaced, even when the lock is older than `staleMs`.
   * - A crashed owner is detected through pid liveness, so long preflights do
   *   not need a heartbeat to stay protected.
   * - A lock file without a usable pid (crash between `open('wx')` and the
   *   write) is reclaimed only after `staleMs`.
   *
   * Pid reuse is the residual risk: if the crashed owner's pid was recycled by
   * an unrelated live process, waiters keep returning `store_busy`. The host
   * must confirm that no import is running, delete `.index.lock`, and then call
   * `recover()` to sweep the leftover staging directory.
   */
  private reclaimDeadLock(lockPath: string): boolean {
    let raw: string
    try {
      raw = readFileSync(lockPath, 'utf8')
    } catch {
      // The owner released the lock between our open failure and this probe.
      return false
    }
    let pid: number | undefined
    try {
      const info = JSON.parse(raw) as { pid?: unknown }
      if (typeof info.pid === 'number' && Number.isSafeInteger(info.pid) && info.pid > 0) pid = info.pid
    } catch {
      // Half-written lock file: fall through to the age-based reclaim below.
    }
    if (pid !== undefined) {
      if (pid === process.pid || processAlive(pid)) return false
      try {
        if (readFileSync(lockPath, 'utf8') === raw) unlinkSync(lockPath)
        return true
      } catch {
        return false
      }
    }
    try {
      if (Date.now() - statSync(lockPath).mtimeMs <= this.lockStaleMs) return false
      unlinkSync(lockPath)
      return true
    } catch {
      return false
    }
  }
}
