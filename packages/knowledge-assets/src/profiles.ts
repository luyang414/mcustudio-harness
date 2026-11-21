import type { JsonValue } from './canonical.js'
import type { IssueCollector } from './issues.js'
import { validateHardwarePackage, type PackageValidationContext } from './hardware-schema.js'
import { UNIFIED_FORMAT, UNIFIED_PROFILE, UNIFIED_QUERY } from './unified.js'

/**
 * A structure profile tells the importer which formats it can actually read
 * and which shape the data files must have. The 0.5 profile carries the full
 * vendored Schema/reference validator so a bad candidate is rejected before it
 * enters the visible index; the executor repeats the check when it opens a
 * package. The 0.4 sample profile keeps the shallow hook.
 */
export interface DataFileContext {
  readonly path: string
  readonly value: JsonValue
  readonly issues: IssueCollector
}

export interface HardwareProfile {
  readonly id: string
  readonly formats: readonly string[]
  readonly query_contracts: readonly string[]
  readonly required_files: readonly string[]
  readonly required_sections: readonly string[]
  readonly evidence_file: string
  readonly allowed_extensions: readonly string[]
  validateDataFile?: (context: DataFileContext) => void
  /** Full-package validation after every declared file has been parsed. */
  validatePackage?: (context: PackageValidationContext) => void
}

export interface AssetSchemaRegistry {
  readonly hardware_profiles: readonly HardwareProfile[]
  readonly sdk_binding_formats: readonly string[]
  readonly ruleset_formats: readonly string[]
}

function objectValue(value: JsonValue): Record<string, JsonValue> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as Record<string, JsonValue>
}

/**
 * Generic shape checks for the deep series layout. The 0.5 prototype keeps
 * `format_version` in the manifest only and lets dialect files be `{}`; the
 * real data Schema belongs to the executor, so this hook stays conservative.
 */
function validateDeepDataFile(context: DataFileContext): void {
  const { path, value, issues } = context
  const object = objectValue(value)
  if (object === undefined) {
    issues.error('data_file_invalid', `${path} must contain a JSON object`, path)
    return
  }
  const formatVersion = object['format_version']
  if (formatVersion !== undefined && (typeof formatVersion !== 'string' || formatVersion.length === 0)) {
    issues.error('data_file_invalid', `${path} format_version must be a non-empty string when present`, path)
  }
  if (path === 'system/core.json') {
    const scope = objectValue(object['scope'] ?? null)
    if (scope === undefined) {
      issues.error('structure_profile_violation', 'system/core.json is missing the scope object', path)
      return
    }
    for (const field of ['vendor', 'family']) {
      if (typeof scope[field] !== 'string' || String(scope[field]).length === 0) {
        issues.error('structure_profile_violation', `system/core.json scope.${field} must be a non-empty string`, path)
      }
    }
  }
  if (/^peripherals\/[^/]+\/core\.json$/.test(path)) {
    if (typeof object['scope_ref'] !== 'string' || String(object['scope_ref']).length === 0) {
      issues.error('structure_profile_violation', `${path} is missing scope_ref`, path)
    }
  }
}

const DEEP_REQUIRED_FILES = ['system/core.json', 'system/dialect.json', 'evidence.json', 'NOTICE.md'] as const

/** Current 接入规格 contract versions (`mcu-kb/0.3`, `mcu-kb-query/0.3`). */
export const CURRENT_DEEP_PROFILE: HardwareProfile = {
  id: 'mcu-kb-deep/0.5-review',
  formats: ['mcu-kb/0.3'],
  query_contracts: ['mcu-kb-query/0.3'],
  required_files: DEEP_REQUIRED_FILES,
  required_sections: ['system'],
  evidence_file: 'evidence.json',
  allowed_extensions: ['.json', '.md'],
  validateDataFile: validateDeepDataFile,
  validatePackage: validateHardwarePackage,
}

/** Design sample layout used by the 0.4.x deep packages. */
export const SAMPLE_DEEP_PROFILE: HardwareProfile = {
  id: 'mcu-kb-deep/0.4',
  formats: ['mcu-kb/0.2'],
  query_contracts: ['mcu-kb-query/0.2'],
  required_files: DEEP_REQUIRED_FILES,
  required_sections: ['system'],
  evidence_file: 'evidence.json',
  allowed_extensions: ['.json', '.md'],
  validateDataFile: validateDeepDataFile,
}

const SERIES_PROFILE: HardwareProfile = {
  id: UNIFIED_PROFILE,
  formats: [UNIFIED_FORMAT],
  query_contracts: [UNIFIED_QUERY],
  required_files: [...DEEP_REQUIRED_FILES, 'coverage.json'],
  required_sections: ['system'],
  evidence_file: 'evidence.json',
  allowed_extensions: ['.json', '.md', '.jsonl', '.pdf'],
}

export const DEFAULT_SCHEMA_REGISTRY: AssetSchemaRegistry = {
  hardware_profiles: [CURRENT_DEEP_PROFILE, SAMPLE_DEEP_PROFILE, SERIES_PROFILE],
  sdk_binding_formats: ['mcu-kb-sdk-binding/0.1', 'mcu-kb-sdk/0.1'],
  ruleset_formats: ['mcu-kb-ruleset/0.1'],
}

export function findHardwareProfile(registry: AssetSchemaRegistry, id: string): HardwareProfile | undefined {
  return registry.hardware_profiles.find(profile => profile.id === id)
}
