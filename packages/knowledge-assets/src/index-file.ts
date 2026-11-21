import { closeSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { canonicalJson, parseStrictJsonBytes, type JsonValue } from './canonical.js'
import { KnowledgeAssetError } from './errors.js'
import { INDEX_FILENAME } from './layout.js'
import { assertDistinctPaths, validateAssetPath } from './paths.js'
import { parseEmbeddedDescriptor, UNIFIED_FORMAT } from './unified.js'
import { UNIFIED_SECTION_KINDS } from './types.js'
import type {
  AssetFileRecord,
  AssetIndexFile,
  AssetKind,
  AssetRecord,
  AssetRef,
  CoverageSummary,
  DistributionRecord,
  EmbeddedAssetRecord,
  PackageDescriptor,
  SectionRecord,
  SourceOriginalRecord,
} from './types.js'

export const INDEX_FORMAT = 'mcu-kb-asset-index/0.1'

const SHA256_PATTERN = /^[a-f0-9]{64}$/
const FINGERPRINT_PATTERN = /^sha256:[a-f0-9]{64}$/
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const VERSION_PATTERN = /^[0-9][0-9A-Za-z._+-]{0,63}$/
const KINDS: readonly AssetKind[] = ['hardware', 'sdk-binding', 'ruleset']

export function emptyIndex(updatedAt = '1970-01-01T00:00:00.000Z'): AssetIndexFile {
  return { format: INDEX_FORMAT, revision: 0, updated_at: updatedAt, assets: [], originals: [] }
}

function corrupt(message: string): never {
  throw new KnowledgeAssetError('index_corrupt', message, { path: INDEX_FILENAME })
}

function recordObject(value: JsonValue | undefined, path: string): Record<string, JsonValue> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) corrupt(`${path} is not an object`)
  return value as Record<string, JsonValue>
}

function optionalString(object: Record<string, JsonValue>, field: string, path: string): string | undefined {
  const value = object[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0) corrupt(`${path}.${field} must be a non-empty string`)
  return value
}

function requiredString(object: Record<string, JsonValue>, field: string, path: string): string {
  const value = optionalString(object, field, path)
  if (value === undefined) corrupt(`${path}.${field} is required`)
  return value
}

function safeInteger(object: Record<string, JsonValue>, field: string, path: string): number {
  const value = object[field]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) corrupt(`${path}.${field} must be a non-negative integer`)
  return value
}

export function parseRefValue(value: JsonValue | undefined, path: string): AssetRef {
  const object = recordObject(value, path)
  const id = requiredString(object, 'id', path)
  const version = requiredString(object, 'version', path)
  const fingerprint = requiredString(object, 'content_fingerprint', path)
  if (!ID_PATTERN.test(id)) corrupt(`${path}.id is not a safe identifier`)
  if (!VERSION_PATTERN.test(version)) corrupt(`${path}.version is not a version segment`)
  if (!FINGERPRINT_PATTERN.test(fingerprint)) corrupt(`${path}.content_fingerprint is not sha256:<hex>`)
  return { id, version, content_fingerprint: fingerprint }
}

function parseFiles(object: Record<string, JsonValue>, path: string): readonly AssetFileRecord[] {
  const value = object['files']
  if (!Array.isArray(value) || value.length === 0) corrupt(`${path}.files must be a non-empty array`)
  const files: AssetFileRecord[] = []
  const declared: { path: string; label: string }[] = []
  value.forEach((entry, index) => {
    const filePath = `${path}.files[${index}]`
    const file = recordObject(entry, filePath)
    let relative: string
    try {
      relative = validateAssetPath(file['path'], undefined)
    } catch {
      corrupt(`${filePath}.path is not a safe relative path`)
    }
    const sha256 = file['sha256']
    if (typeof sha256 !== 'string' || !SHA256_PATTERN.test(sha256)) corrupt(`${filePath}.sha256 is not 64 lowercase hex characters`)
    files.push({ path: relative, sha256, bytes: safeInteger(file, 'bytes', filePath) })
    declared.push({ path: relative, label: filePath })
  })
  try {
    assertDistinctPaths(declared)
  } catch (error) {
    corrupt((error as Error).message)
  }
  return files
}

function parseDistributionValue(object: Record<string, JsonValue>, path: string): DistributionRecord {
  const distribution = recordObject(object['distribution'], `${path}.distribution`)
  const status = distribution['status']
  if (status !== 'distributable' && status !== 'local_only') corrupt(`${path}.distribution.status is invalid`)
  const basis = optionalString(distribution, 'basis', `${path}.distribution`)
  return basis === undefined ? { status } : { status, basis }
}

function parseSections(object: Record<string, JsonValue>, path: string): readonly SectionRecord[] | undefined {
  const value = object['sections']
  if (value === undefined) return undefined
  if (!Array.isArray(value)) corrupt(`${path}.sections must be an array`)
  return value.map((entry, index) => {
    const sectionPath = `${path}.sections[${index}]`
    const section = recordObject(entry, sectionPath)
    const kind = section['kind']
    const unified = object['format_version'] === UNIFIED_FORMAT
    if (typeof kind !== 'string' || !(unified ? UNIFIED_SECTION_KINDS.some(item => item === kind) : kind === 'system' || kind === 'peripheral')) {
      corrupt(`${sectionPath}.kind is invalid`)
    }
    const coverage = section['coverage']
    if (coverage !== 'partial' && coverage !== 'complete') corrupt(`${sectionPath}.coverage is invalid`)
    const files = section['files']
    if (!Array.isArray(files) || files.some(file => typeof file !== 'string')) corrupt(`${sectionPath}.files is invalid`)
    const scopeRefs = section['scope_refs']
    const sourceRefs = section['source_refs']
    if (!Array.isArray(scopeRefs) || scopeRefs.some(ref => typeof ref !== 'string')) corrupt(`${sectionPath}.scope_refs is invalid`)
    if (!Array.isArray(sourceRefs) || sourceRefs.some(ref => typeof ref !== 'string')) corrupt(`${sectionPath}.source_refs is invalid`)
    return {
      id: requiredString(section, 'id', sectionPath),
      kind: kind as SectionRecord['kind'],
      ...(unified ? { schema: requiredString(section, 'schema', sectionPath) } : {}),
      files: files as readonly string[],
      coverage,
      scope_refs: scopeRefs as readonly string[],
      source_refs: sourceRefs as readonly string[],
    }
  })
}

function parseEmbeddedAssets(object: Record<string, JsonValue>, path: string): readonly EmbeddedAssetRecord[] | undefined {
  if (object['format_version'] !== UNIFIED_FORMAT) return undefined
  const rows = object['assets']
  if (!Array.isArray(rows)) corrupt(`${path}.assets must be an array`)
  try {
    return rows.map((row, index) => parseEmbeddedDescriptor(row, `${path}.assets[${index}]`))
  } catch (error) {
    corrupt((error as Error).message)
  }
}

function parseCoverage(object: Record<string, JsonValue>, path: string): CoverageSummary | undefined {
  const value = object['coverage']
  if (value === undefined) return undefined
  const coverage = recordObject(value, `${path}.coverage`)
  return { complete: safeInteger(coverage, 'complete', `${path}.coverage`), partial: safeInteger(coverage, 'partial', `${path}.coverage`) }
}

function parsePackage(object: Record<string, JsonValue>, path: string): PackageDescriptor | undefined {
  const value = object['package']
  if (value === undefined) return undefined
  const pack = recordObject(value, `${path}.package`)
  const descriptor: { title?: string; vendor?: string; family?: string; series?: string } = {}
  for (const field of ['title', 'vendor', 'family', 'series'] as const) {
    const fieldValue = optionalString(pack, field, `${path}.package`)
    if (fieldValue !== undefined) descriptor[field] = fieldValue
  }
  return descriptor
}

function parseDependencies(object: Record<string, JsonValue>, path: string): readonly AssetRef[] {
  const value = object['dependencies']
  if (!Array.isArray(value)) corrupt(`${path}.dependencies must be an array`)
  return value.map((entry, index) => parseRefValue(entry, `${path}.dependencies[${index}]`))
}

export function parseAssetRecord(value: JsonValue, path: string): AssetRecord {
  const object = recordObject(value, path)
  const kind = object['kind']
  if (typeof kind !== 'string' || !KINDS.includes(kind as AssetKind)) corrupt(`${path}.kind is invalid`)
  const id = requiredString(object, 'id', path)
  const version = requiredString(object, 'version', path)
  const fingerprint = requiredString(object, 'content_fingerprint', path)
  if (!ID_PATTERN.test(id) || !VERSION_PATTERN.test(version)) corrupt(`${path} identity is invalid`)
  if (!FINGERPRINT_PATTERN.test(fingerprint)) corrupt(`${path}.content_fingerprint is invalid`)
  const files = parseFiles(object, path)
  const totalBytes = safeInteger(object, 'total_bytes', path)
  const computedBytes = files.reduce((sum, file) => sum + file.bytes, 0)
  if (computedBytes !== totalBytes) corrupt(`${path}.total_bytes does not match its files`)
  const record: AssetRecord = {
    kind: kind as AssetKind,
    id,
    version,
    content_fingerprint: fingerprint,
    distribution: parseDistributionValue(object, path),
    files,
    dependencies: parseDependencies(object, path),
    total_bytes: totalBytes,
    installed_at: requiredString(object, 'installed_at', path),
    install_id: requiredString(object, 'install_id', path),
  }
  const packageDescriptor = parsePackage(object, path)
  const sections = parseSections(object, path)
  const assets = parseEmbeddedAssets(object, path)
  const coverage = parseCoverage(object, path)
  const formatVersion = optionalString(object, 'format_version', path)
  const structureProfile = optionalString(object, 'structure_profile', path)
  const queryContract = optionalString(object, 'query_contract', path)
  const evidenceFile = optionalString(object, 'evidence_file', path)
  const notice = optionalString(object, 'notice', path)
  return {
    ...record,
    ...(packageDescriptor === undefined ? {} : { package: packageDescriptor }),
    ...(formatVersion === undefined ? {} : { format_version: formatVersion }),
    ...(structureProfile === undefined ? {} : { structure_profile: structureProfile }),
    ...(queryContract === undefined ? {} : { query_contract: queryContract }),
    ...(sections === undefined ? {} : { sections }),
    ...(assets === undefined ? {} : { assets }),
    ...(coverage === undefined ? {} : { coverage }),
    ...(evidenceFile === undefined ? {} : { evidence_file: evidenceFile }),
    ...(notice === undefined ? {} : { notice }),
  }
}

function parseOriginal(value: JsonValue, path: string): SourceOriginalRecord {
  const object = recordObject(value, path)
  const sourceId = requiredString(object, 'source_id', path)
  if (/\s/.test(sourceId) || sourceId.length > 200) corrupt(`${path}.source_id is invalid`)
  const originalPath = requiredString(object, 'path', path)
  if (!isAbsolute(originalPath)) corrupt(`${path}.path must be absolute`)
  const sha256 = requiredString(object, 'sha256', path)
  if (!SHA256_PATTERN.test(sha256)) corrupt(`${path}.sha256 is invalid`)
  const label = optionalString(object, 'label', path)
  return {
    source_id: sourceId,
    path: originalPath,
    sha256,
    bytes: safeInteger(object, 'bytes', path),
    ...(label === undefined ? {} : { label }),
    registered_at: requiredString(object, 'registered_at', path),
  }
}

/** Parse and validate the whole index; any drift fails closed as `index_corrupt`. */
export function parseIndexValue(value: JsonValue): AssetIndexFile {
  const object = recordObject(value, INDEX_FILENAME)
  if (object['format'] !== INDEX_FORMAT) corrupt(`unsupported index format ${JSON.stringify(object['format'] ?? null)}`)
  const revision = safeInteger(object, 'revision', INDEX_FILENAME)
  const updatedAt = requiredString(object, 'updated_at', INDEX_FILENAME)
  const rawAssets = object['assets']
  if (!Array.isArray(rawAssets)) corrupt('index.assets must be an array')
  const assets = rawAssets.map((entry, index) => parseAssetRecord(entry, `index.assets[${index}]`))
  const identities = new Set<string>()
  for (const record of assets) {
    const key = `${record.kind}/${record.id}@${record.version}`
    if (identities.has(key)) corrupt(`duplicate asset ${key}`)
    identities.add(key)
  }
  const rawOriginals = object['originals']
  if (!Array.isArray(rawOriginals)) corrupt('index.originals must be an array')
  const originals = rawOriginals.map((entry, index) => parseOriginal(entry, `index.originals[${index}]`))
  const sources = new Set<string>()
  for (const original of originals) {
    if (sources.has(original.source_id)) corrupt(`duplicate source original ${original.source_id}`)
    sources.add(original.source_id)
  }
  return { format: INDEX_FORMAT, revision, updated_at: updatedAt, assets, originals }
}

export function readIndexFile(root: string): AssetIndexFile {
  const path = join(root, INDEX_FILENAME)
  let bytes: Buffer
  try {
    bytes = readFileSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyIndex()
    throw new KnowledgeAssetError('io_error', `cannot read the knowledge index: ${(error as Error).message}`, { path: INDEX_FILENAME })
  }
  let parsed: JsonValue
  try {
    parsed = parseStrictJsonBytes(bytes, INDEX_FILENAME).value
  } catch (error) {
    throw new KnowledgeAssetError('index_corrupt', `knowledge index is not valid JSON: ${(error as Error).message}`, { path: INDEX_FILENAME })
  }
  try {
    return parseIndexValue(parsed)
  } catch (error) {
    if (error instanceof KnowledgeAssetError) throw error
    throw new KnowledgeAssetError('index_corrupt', `knowledge index is invalid: ${(error as Error).message}`, { path: INDEX_FILENAME })
  }
}

function fsyncDirectory(path: string): void {
  try {
    const fd = openSync(path, 'r')
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  } catch {
    // Windows cannot fsync a directory; the rename is already atomic there.
  }
}

let temporaryCounter = 0

/** Write the index with fsync + rename. This rename is the visibility commit. */
export function writeIndexFile(root: string, index: AssetIndexFile): void {
  const target = join(root, INDEX_FILENAME)
  temporaryCounter += 1
  const temporary = join(root, `${INDEX_FILENAME}.tmp-${process.pid}-${temporaryCounter}`)
  const data = Buffer.from(`${canonicalJson(index)}\n`, 'utf8')
  const fd = openSync(temporary, 'wx')
  try {
    try {
      writeSync(fd, data)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temporary, target)
  } catch (error) {
    try {
      unlinkSync(temporary)
    } catch {
      // The temporary file is already gone or was never created.
    }
    throw new KnowledgeAssetError('index_commit_failed', `cannot commit the knowledge index: ${(error as Error).message}`, { path: INDEX_FILENAME })
  }
  fsyncDirectory(root)
}

export function nextIndex(index: AssetIndexFile, updatedAt: string, assets: readonly AssetRecord[], originals: readonly SourceOriginalRecord[]): AssetIndexFile {
  return { format: INDEX_FORMAT, revision: index.revision + 1, updated_at: updatedAt, assets, originals }
}

export function sortedAssets(assets: readonly AssetRecord[]): readonly AssetRecord[] {
  return [...assets].sort((left, right) => {
    if (left.kind !== right.kind) return left.kind < right.kind ? -1 : 1
    if (left.id !== right.id) return left.id < right.id ? -1 : 1
    if (left.version !== right.version) return left.version < right.version ? -1 : 1
    return 0
  })
}

export function sortedOriginals(originals: readonly SourceOriginalRecord[]): readonly SourceOriginalRecord[] {
  return [...originals].sort((left, right) => (left.source_id < right.source_id ? -1 : left.source_id > right.source_id ? 1 : 0))
}
