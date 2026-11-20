/**
 * Stable failure codes for the managed knowledge asset store.
 *
 * The store never throws bare strings: host code (import confirmation, project
 * binding, query executor) maps these codes to protocol errors without parsing
 * messages. Codes are grouped by phase so a caller can tell "the candidate was
 * rejected" from "the store is unavailable" without inspecting file state.
 */
export type KnowledgeAssetCode =
  // Candidate text / JSON envelope.
  | 'invalid_json'
  | 'invalid_encoding'
  | 'bom_not_allowed'
  | 'duplicate_key'
  | 'invalid_surrogate'
  | 'non_finite_number'
  | 'unsafe_integer'
  | 'unsupported_number_form'
  | 'nesting_too_deep'
  | 'unsupported_value'
  // Manifest identity and structure.
  | 'invalid_manifest'
  | 'invalid_ref'
  | 'invalid_release'
  | 'unsupported_format'
  | 'unsupported_structure_profile'
  | 'unsupported_query_contract'
  | 'unsupported_asset_kind'
  | 'unsupported_extension'
  | 'script_content'
  | 'binary_content'
  | 'missing_file'
  | 'unexpected_entry'
  | 'duplicate_file_entry'
  | 'file_size_mismatch'
  | 'file_digest_mismatch'
  | 'content_fingerprint_mismatch'
  | 'reference_missing'
  | 'dependency_missing'
  | 'dependency_conflict'
  | 'evidence_invalid'
  | 'data_file_invalid'
  | 'structure_profile_violation'
  // Path and filesystem safety.
  | 'unsafe_path'
  | 'case_collision'
  | 'link_not_allowed'
  | 'too_many_files'
  | 'too_large'
  // Licensing and distribution.
  | 'license_missing'
  | 'license_invalid'
  | 'license_prohibited'
  | 'license_inconsistent'
  // Visibility index and lifecycle.
  | 'index_corrupt'
  | 'store_busy'
  | 'candidate_unknown'
  | 'plan_changed'
  | 'confirmation_required'
  | 'asset_conflict'
  | 'asset_unavailable'
  | 'asset_corrupt'
  | 'asset_kind_mismatch'
  | 'referenced_asset'
  | 'cancelled'
  | 'interrupted'
  | 'index_commit_failed'
  | 'original_invalid'
  | 'source_missing'
  | 'file_sha256_mismatch'
  | 'io_error'

export interface KnowledgeAssetErrorDetail {
  /** Manifest- or index-relative location the failure belongs to. */
  readonly path?: string
  /** Machine-readable context, never a physical path outside the managed root. */
  readonly context?: Readonly<Record<string, string | number | boolean>>
}

export class KnowledgeAssetError extends Error {
  readonly code: KnowledgeAssetCode
  readonly detail: KnowledgeAssetErrorDetail

  constructor(code: KnowledgeAssetCode, message: string, detail: KnowledgeAssetErrorDetail = {}) {
    super(message)
    this.name = 'KnowledgeAssetError'
    this.code = code
    this.detail = detail
  }
}

export function isKnowledgeAssetError(value: unknown): value is KnowledgeAssetError {
  return value instanceof KnowledgeAssetError
}

export function fail(code: KnowledgeAssetCode, message: string, detail?: KnowledgeAssetErrorDetail): never {
  throw new KnowledgeAssetError(code, message, detail)
}
