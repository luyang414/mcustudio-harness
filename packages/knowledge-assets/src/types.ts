import type { KnowledgeAssetCode } from './errors.js'
import type { AssetIssue, ImportIssue } from './issues.js'

/** Asset families the managed store can install and resolve independently. */
export type AssetKind = 'hardware' | 'sdk-binding' | 'ruleset'

/**
 * The immutable identity of one installed asset. A fixed project or history
 * reference always carries the full triple; there is no "latest version" lookup.
 */
export interface AssetRef {
  readonly id: string
  readonly version: string
  readonly content_fingerprint: string
}

export interface AssetFileRecord {
  readonly path: string
  readonly sha256: string
  readonly bytes: number
}

export const UNIFIED_SECTION_KINDS = ['system', 'peripheral', 'documents', 'sdk', 'templates', 'assessment'] as const
export const EMBEDDED_ASSET_KINDS = ['hardware', 'sdk_binding', 'ruleset', 'template_mapping'] as const

export interface SectionRecord {
  readonly id: string
  readonly kind: (typeof UNIFIED_SECTION_KINDS)[number]
  readonly schema?: string
  readonly files: readonly string[]
  readonly coverage: 'partial' | 'complete'
  readonly scope_refs: readonly string[]
  readonly source_refs: readonly string[]
}

export interface DistributionRecord {
  readonly status: 'distributable' | 'local_only'
  readonly basis?: string
}

export interface PackageDescriptor {
  readonly title?: string
  readonly vendor?: string
  readonly family?: string
  readonly series?: string
}

export interface ImplementationIdentity {
  readonly kind: string
  readonly id: string
  readonly version: string
}

export interface EmbeddedAssetRecord extends AssetRef {
  readonly kind: (typeof EMBEDDED_ASSET_KINDS)[number]
  readonly sections: readonly string[]
  readonly files: readonly string[]
  readonly scope_refs: readonly string[]
  readonly source_refs: readonly string[]
  readonly dependency_refs: readonly ImplementationIdentity[]
}

export type EmbeddedAssetResolution =
  | { readonly status: 'ok'; readonly asset: EmbeddedAssetRecord; readonly location: string }
  | { readonly status: 'error'; readonly code: KnowledgeAssetCode; readonly message: string }

export interface CoverageSummary {
  readonly complete: number
  readonly partial: number
}

/**
 * One visible asset as recorded in the managed index. `files` is the read
 * allowlist for managed originals and evidence lookups; nothing outside this
 * list is reachable through the store.
 */
export interface AssetRecord {
  readonly kind: AssetKind
  readonly id: string
  readonly version: string
  readonly content_fingerprint: string
  readonly package?: PackageDescriptor
  readonly format_version?: string
  readonly structure_profile?: string
  readonly query_contract?: string
  readonly distribution: DistributionRecord
  readonly coverage?: CoverageSummary
  readonly sections?: readonly SectionRecord[]
  readonly assets?: readonly EmbeddedAssetRecord[]
  readonly files: readonly AssetFileRecord[]
  readonly evidence_file?: string
  readonly notice?: string
  readonly dependencies: readonly AssetRef[]
  readonly total_bytes: number
  readonly installed_at: string
  readonly install_id: string
}

export interface SourceOriginalRecord {
  readonly source_id: string
  readonly path: string
  readonly sha256: string
  readonly bytes: number
  readonly label?: string
  readonly registered_at: string
}

export interface AssetIndexFile {
  readonly format: 'mcu-kb-asset-index/0.1'
  readonly revision: number
  readonly updated_at: string
  readonly assets: readonly AssetRecord[]
  readonly originals: readonly SourceOriginalRecord[]
}

export interface AssetIndexSnapshot {
  readonly revision: number
  readonly updated_at: string
  readonly assets: readonly AssetRecord[]
  readonly originals: readonly SourceOriginalRecord[]
}

/**
 * A project or history binding. `release_id` is content-derived so a host can
 * reject a rewritten project reference instead of silently switching versions.
 */
export interface KnowledgeRelease {
  readonly format: 'mcu-kb-release/0.1'
  readonly release_id: string
  readonly hardware: AssetRef
  readonly sdk_binding: AssetRef | null
  readonly ruleset: AssetRef | null
  readonly created_at: string
}

export interface CreateKnowledgeReleaseInput {
  readonly hardware: AssetRef
  readonly sdkBinding?: AssetRef | null
  readonly ruleset?: AssetRef | null
  readonly createdAt?: string
}

export interface ResolvedAsset {
  readonly status: 'ok'
  readonly kind: AssetKind
  readonly ref: AssetRef
  readonly record: AssetRecord
  /** Location relative to the managed root, using forward slashes. */
  readonly location: string
  readonly integrity: 'index' | 'content'
}

export interface ResolutionError {
  readonly status: 'error'
  readonly kind?: AssetKind
  readonly ref: AssetRef
  readonly code: KnowledgeAssetCode
  readonly message: string
}

export type AssetResolution = ResolvedAsset | ResolutionError

export interface ResolvedRelease {
  readonly release: KnowledgeRelease
  readonly status: 'ok' | 'degraded' | 'unavailable'
  readonly hardware: AssetResolution
  readonly sdk_binding: AssetResolution | { readonly status: 'absent' }
  readonly ruleset: AssetResolution | { readonly status: 'absent' }
  readonly issues: readonly AssetIssue[]
}

export interface VerifyReport {
  readonly status: 'ok' | 'corrupt' | 'unavailable'
  readonly ref: AssetRef
  readonly issues: readonly AssetIssue[]
  readonly checked_files: number
  readonly checked_bytes: number
}

export type ImportAction = 'install' | 'reuse' | 'conflict' | 'rejected'

export interface ImportIdentity {
  readonly id: string
  readonly version: string
}

/**
 * Result of the staging preflight. The host shows `record`, `issues`, license
 * and dependency facts to the user and only then submits `candidate_id` and
 * `plan_digest` back through `commitImport`.
 */
export interface ImportPlan {
  readonly format: 'mcu-kb-import-plan/0.1'
  readonly candidate_id: string
  readonly plan_digest: string
  readonly kind: AssetKind
  readonly action: ImportAction
  readonly ref: AssetRef | null
  readonly identity: ImportIdentity | null
  readonly record: AssetRecord | null
  readonly issues: readonly ImportIssue[]
  readonly requires_confirmation: true
  readonly reuse: AssetRef | null
  readonly index_revision: number
  readonly managed_location: string | null
  readonly staged_files: number
  readonly staged_bytes: number
  readonly source_label: string
}

/** Host-constructed proof that a user saw and approved this candidate. */
export interface ImportConfirmation {
  readonly confirmed: true
  readonly confirmed_at: string
  readonly confirmed_by: string
}

export interface CommitImportRequest {
  readonly candidate_id: string
  readonly plan_digest: string
  readonly confirmation: ImportConfirmation
  readonly signal?: AbortSignal
}

export interface ImportReceipt {
  readonly format: 'mcu-kb-import/0.1'
  readonly status: 'installed' | 'reused' | 'cancelled' | 'failed'
  readonly code?: KnowledgeAssetCode
  readonly ref: AssetRef | null
  readonly record: AssetRecord | null
  readonly index_revision: number
  readonly managed_location: string | null
  readonly reused: boolean
  readonly issues: readonly ImportIssue[]
}

export interface ManagedFileResult {
  readonly status: 'ok'
  readonly path: string
  readonly bytes: Buffer
  readonly sha256: string
  readonly integrity: 'verified' | 'unverified'
}

export type ManagedFileRead =
  | ManagedFileResult
  | { readonly status: 'error'; readonly code: KnowledgeAssetCode; readonly message: string }

export interface EvidenceSource {
  readonly id: string
  readonly kind?: string
  readonly title?: string
  readonly publisher?: string
  readonly version?: string
  readonly sha256?: string
  readonly fingerprint?: string
  readonly license?: string
  readonly redistribution?: string
  readonly size_bytes?: number
}

export type EvidenceLocator =
  | { readonly kind: 'pdf'; readonly page_start: number; readonly page_end: number; readonly printed_page?: string }
  | { readonly kind: 'sdk'; readonly path: string; readonly line_start: number; readonly line_end: number; readonly file_sha256: string; readonly symbol?: string }
  | { readonly kind: 'legacy'; readonly text: string }

export interface EvidenceRecord {
  readonly id: string
  readonly source_ref: string
  readonly review?: string
  readonly locator: string
  readonly typed_locator?: EvidenceLocator
  readonly anchor?: string
  readonly lines?: readonly number[]
  readonly kind?: string
}

export interface OriginalAvailability {
  readonly available: boolean
  readonly reason?: 'not_registered' | 'source_missing' | 'file_sha256_mismatch' | 'invalid_original'
  readonly size_bytes?: number
  readonly sha256?: string
}

export interface EvidenceResult {
  readonly status: 'ok'
  readonly ref: AssetRef
  readonly evidence: EvidenceRecord
  readonly source: EvidenceSource | null
  readonly original: OriginalAvailability
}

export type EvidenceRead =
  | EvidenceResult
  | { readonly status: 'error'; readonly code: KnowledgeAssetCode; readonly message: string }

export interface OriginalReadOk {
  readonly status: 'ok'
  readonly source_id: string
  readonly bytes: Buffer
  readonly offset: number
  readonly next_offset: number
  readonly size_bytes: number
  readonly sha256: string
  readonly integrity: 'verified' | 'unverified'
}

export type OriginalRead =
  | OriginalReadOk
  | { readonly status: 'error'; readonly code: KnowledgeAssetCode; readonly message: string }

export interface RegisterOriginalRequest {
  readonly source_id: string
  readonly path: string
  readonly sha256?: string
  readonly label?: string
}

export interface RecoveryReport {
  readonly format: 'mcu-kb-recovery/0.1'
  readonly index_revision: number
  readonly removed_staging: readonly string[]
  readonly removed_orphans: readonly string[]
  readonly retained_referenced: readonly string[]
  readonly issues: readonly AssetIssue[]
}

export interface RemoveReport {
  readonly status: 'removed' | 'refused' | 'unavailable'
  readonly ref: AssetRef
  readonly code?: KnowledgeAssetCode
  readonly message?: string
  readonly index_revision: number
  readonly cleanup: 'done' | 'pending'
}

export interface ImportRequest {
  readonly kind: AssetKind
  readonly sourceDirectory: string
  readonly signal?: AbortSignal
}

/** Deterministic interruption points used to prove crash windows in tests. */
export interface ImportTransactionHooks {
  readonly afterStaging?: (context: ImportTransactionContext) => void | Promise<void>
  readonly beforePublish?: (context: ImportTransactionContext) => void | Promise<void>
  readonly beforeIndexCommit?: (context: ImportTransactionContext) => void | Promise<void>
  readonly afterIndexCommit?: (context: ImportTransactionContext) => void | Promise<void>
}

export interface ImportTransactionContext {
  readonly kind: AssetKind
  readonly ref: AssetRef
  readonly candidate_id: string
  readonly managed_location: string
}
