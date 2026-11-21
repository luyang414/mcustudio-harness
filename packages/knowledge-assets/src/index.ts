/**
 * Managed knowledge asset store (task 2 of the first knowledge release).
 *
 * The package owns install-time data handling only: preflight, staging,
 * confirmed atomic publish, the visibility index, fixed `{id, version,
 * content_fingerprint}` resolution and managed evidence/original reads. Query
 * semantics, the executor process and the coding-tool wiring stay in the host
 * modules so that the default-off knowledge capability can be enabled without
 * touching ordinary Coding.
 */
export {
  KnowledgeAssetStore,
} from './store.js'
export type {
  KnowledgeAssetStoreOptions,
  LockOptions,
  ReadEvidenceOptions,
  ReadManagedFileOptions,
  ReadSourceOriginalOptions,
  RecoverOptions,
  RemoveAssetOptions,
  ResolveOptions,
} from './store.js'

export { KnowledgeAssetError, isKnowledgeAssetError } from './errors.js'
export type { KnowledgeAssetCode, KnowledgeAssetErrorDetail } from './errors.js'

export { canonicalJson, contentDigest, decodePackageText, parseStrictJsonBytes, parseStrictJsonText, sha256Hex } from './canonical.js'
export type { JsonValue, StrictJsonDocument } from './canonical.js'

export { createKnowledgeRelease, isAssetRef, assertAssetRef, parseKnowledgeRelease, parseKnowledgeReleaseBytes, releaseIdOf, sameRelease } from './release.js'

export {
  CURRENT_DEEP_PROFILE,
  DEFAULT_SCHEMA_REGISTRY,
  SAMPLE_DEEP_PROFILE,
  findHardwareProfile,
} from './profiles.js'
export type { AssetSchemaRegistry, DataFileContext, HardwareProfile } from './profiles.js'

export { DEFAULT_ASSET_LIMITS, comparablePath, samePath, withinRoot } from './paths.js'
export type { AssetLimits } from './paths.js'

export { KIND_DIRECTORIES, KIND_DOCUMENTS, locationFor, locationOf, refKey, refOf, sameIdentity, sameRef } from './layout.js'

export { IssueCollector } from './issues.js'
export type { AssetIssue, ImportIssue } from './issues.js'

export { FINGERPRINT_FIELDS, fingerprintInput } from './manifest.js'

export { KnowledgeReferences } from './references.js'

export type {
  AssetFileRecord,
  AssetIndexFile,
  AssetIndexSnapshot,
  AssetKind,
  AssetRecord,
  AssetRef,
  AssetResolution,
  CommitImportRequest,
  CoverageSummary,
  CreateKnowledgeReleaseInput,
  DistributionRecord,
  EvidenceRead,
  EvidenceRecord,
  EvidenceResult,
  EvidenceSource,
  ImportAction,
  ImportConfirmation,
  ImportIdentity,
  ImportPlan,
  ImportReceipt,
  ImportRequest,
  ImportTransactionContext,
  ImportTransactionHooks,
  KnowledgeRelease,
  ManagedFileRead,
  ManagedFileResult,
  OriginalAvailability,
  OriginalRead,
  OriginalReadOk,
  PackageDescriptor,
  RecoveryReport,
  RegisterOriginalRequest,
  RemoveReport,
  ResolvedAsset,
  ResolvedRelease,
  ResolutionError,
  SectionRecord,
  SourceOriginalRecord,
  VerifyReport,
} from './types.js'
