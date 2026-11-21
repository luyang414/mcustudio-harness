import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { decodePackageText, parseStrictJsonBytes, parseStrictJsonText, sha256Hex, type JsonValue } from './canonical.js'
import { fail } from './errors.js'
import { assertDistinctPaths, samePath, validateAssetPath, type AssetLimits } from './paths.js'
import { EMBEDDED_ASSET_KINDS, UNIFIED_SECTION_KINDS } from './types.js'
import type { AssetFileRecord, AssetRecord, EmbeddedAssetRecord, EvidenceLocator, EvidenceRecord, EvidenceSource, ImplementationIdentity, SectionRecord } from './types.js'

export const UNIFIED_FORMAT = 'mcu-kb/0.4'
export const UNIFIED_PROFILE = 'mcu-kb-series/0.4'
export const UNIFIED_QUERY = 'mcu-kb-query/0.3'
// A complete SDK can contain thousands of headers, sources and example files.
export const UNIFIED_MAX_FILES = 10_000

const DIGEST = /^[a-f0-9]{64}$/
const SHA = /^sha256:[a-f0-9]{64}$/
const SOURCE_FINGERPRINT = /^(?:sha256|sha256-tree-v1):[a-f0-9]{64}$/
const IDENTIFIER = /^\S{1,200}$/
const PACKAGE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const VERSION = /^[0-9][0-9A-Za-z._+-]{0,63}$/
const SCHEMA_ID = /^\S+\/[0-9][0-9A-Za-z._+-]*$/
const DISTRIBUTION = ['allowed_with_notice', 'local_only', 'not_reviewed', 'unknown', 'prohibited'] as const
const REQUIRED_SYSTEM_FILES = ['system/core.json', 'system/dialect.json']

type ObjectValue = Readonly<Record<string, JsonValue>>

interface UnifiedInput {
  readonly source_id: string
  readonly kind: string
  readonly title: string
  readonly publisher: string
  readonly version: string
  readonly fingerprint: string
  readonly license: string
  readonly distribution: (typeof DISTRIBUTION)[number]
  readonly aliases?: readonly string[]
}

interface UnifiedDependency extends ImplementationIdentity {
  readonly content_fingerprint: string
  readonly used_by: readonly string[]
}

export interface UnifiedManifest {
  readonly format_version: typeof UNIFIED_FORMAT
  readonly structure_profile: typeof UNIFIED_PROFILE
  readonly query_contract: typeof UNIFIED_QUERY
  readonly package: { readonly id: string; readonly version: string; readonly vendor: string; readonly series: string }
  readonly files: readonly AssetFileRecord[]
  readonly sections: readonly SectionRecord[]
  readonly assets: readonly EmbeddedAssetRecord[]
  readonly inputs: readonly UnifiedInput[]
  readonly dependencies: readonly UnifiedDependency[]
  readonly distribution: { readonly status: 'local_only' | 'distributable'; readonly basis?: string }
  readonly content_fingerprint: string
  readonly notice: 'NOTICE.md'
}

const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0
const compareDependency = (a: ImplementationIdentity, b: ImplementationIdentity): number =>
  compare(a.kind, b.kind) || compare(a.id, b.id) || compare(a.version, b.version)
const dependencyKey = (item: ImplementationIdentity): string => JSON.stringify([item.kind, item.id, item.version])
const assetKey = (item: { id: string; version: string }): string => JSON.stringify([item.id, item.version])

function invalid(path: string, message: string): never {
  fail('invalid_manifest', path + ' ' + message, { path })
}

function object(value: JsonValue | undefined, path: string): ObjectValue {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'must be an object')
  return value as ObjectValue
}

function string(value: JsonValue | undefined, path: string, pattern?: RegExp): string {
  if (typeof value !== 'string' || value.trim() === '' || (pattern !== undefined && !pattern.test(value))) {
    invalid(path, 'must be a valid non-empty string')
  }
  return value
}

function enumValue<T extends string>(value: JsonValue | undefined, values: readonly T[], path: string): T {
  if (typeof value !== 'string' || !values.includes(value as T)) invalid(path, 'must be one of ' + values.join(', '))
  return value as T
}

function integer(value: JsonValue | undefined, path: string, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) invalid(path, 'must be an integer >= ' + min)
  return value
}

function array(value: JsonValue | undefined, path: string): readonly JsonValue[] {
  if (!Array.isArray(value)) invalid(path, 'must be an array')
  return value
}

function keyed<T>(items: readonly T[], key: (item: T) => string, path: string): Map<string, T> {
  const result = new Map<string, T>()
  for (const item of items) {
    const id = key(item)
    if (result.has(id)) invalid(path, 'contains duplicate key ' + id)
    result.set(id, item)
  }
  return result
}

function strings(value: JsonValue | undefined, path: string): string[] {
  const items = array(value, path).map(item => string(item, path))
  keyed(items, item => item, path)
  return items.sort(compare)
}

function objects(value: JsonValue | undefined, path: string): ObjectValue[] {
  return array(value, path).map((item, index) => object(item, path + '[' + index + ']'))
}

function referenced<T>(values: ReadonlyMap<string, T>, key: string, path: string): T {
  const target = values.get(key)
  if (target === undefined) fail('reference_missing', path + ' references unknown ' + key, { path })
  return target
}

function references(values: ReadonlyMap<string, unknown>, keys: readonly string[], path: string): void {
  for (const key of keys) referenced(values, key, path)
}

function jcs(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(jcs).join(',') + ']'
  const properties = value as Record<string, unknown>
  return '{' + Object.keys(properties).sort(compare).map(key => JSON.stringify(key) + ':' + jcs(properties[key])).join(',') + '}'
}

function digest(value: unknown): string {
  return 'sha256:' + sha256Hex(Buffer.from(jcs(value), 'utf8'))
}

function withoutFingerprint(value: ObjectValue): Record<string, JsonValue> {
  const copy = { ...value }
  delete copy['content_fingerprint']
  return copy
}

function implementationIdentity(item: ObjectValue, path: string): ImplementationIdentity {
  return {
    kind: string(item['kind'], path + '.kind', IDENTIFIER),
    id: string(item['id'], path + '.id', IDENTIFIER),
    version: string(item['version'], path + '.version', VERSION),
  }
}

export function parseEmbeddedDescriptor(value: JsonValue, path: string): EmbeddedAssetRecord {
  const item = object(value, path)
  const dependency_refs = objects(item['dependency_refs'], path + '.dependency_refs')
    .map(ref => implementationIdentity(ref, path + '.dependency_refs'))
    .sort(compareDependency)
  keyed(dependency_refs, dependencyKey, path + '.dependency_refs')
  return {
    id: string(item['id'], path + '.id', IDENTIFIER),
    kind: enumValue(item['kind'], EMBEDDED_ASSET_KINDS, path + '.kind'),
    version: string(item['version'], path + '.version', VERSION),
    content_fingerprint: string(item['content_fingerprint'], path + '.content_fingerprint', SHA),
    sections: strings(item['sections'], path + '.sections'),
    files: strings(item['files'], path + '.files'),
    scope_refs: strings(item['scope_refs'], path + '.scope_refs'),
    source_refs: strings(item['source_refs'], path + '.source_refs'),
    dependency_refs,
  }
}

function normalizedManifest(manifest: ObjectValue) {
  const ordered = (field: string, compareItems: (a: ObjectValue, b: ObjectValue) => number) =>
    objects(manifest[field], 'manifest.json:' + field).sort(compareItems)
  const on = (field: string) => (a: ObjectValue, b: ObjectValue) =>
    compare(string(a[field], field), string(b[field], field))
  const multi = (fields: readonly string[]) => (a: ObjectValue, b: ObjectValue) => {
    for (const field of fields) {
      const difference = on(field)(a, b)
      if (difference !== 0) return difference
    }
    return 0
  }
  const sortStrings = (record: ObjectValue, fields: readonly string[]): ObjectValue => ({
    ...record,
    ...Object.fromEntries(fields.map(field => [field, strings(record[field], field)])),
  })
  return {
    ...withoutFingerprint(manifest),
    files: ordered('files', on('path')),
    sections: ordered('sections', on('id')).map(record => sortStrings(record, ['files', 'scope_refs', 'source_refs'])),
    assets: ordered('assets', multi(['id', 'version'])).map(record => ({
      ...sortStrings(record, ['sections', 'files', 'scope_refs', 'source_refs']),
      dependency_refs: objects(record['dependency_refs'], 'dependency_refs').sort(multi(['kind', 'id', 'version'])),
    })),
    inputs: ordered('inputs', on('source_id')).map(record => record['aliases'] === undefined ? record : sortStrings(record, ['aliases'])),
    dependencies: ordered('dependencies', multi(['kind', 'id', 'version'])).map(record => sortStrings(record, ['used_by'])),
  }
}

function validatePaths(files: readonly AssetFileRecord[]): void {
  const paths = [{ path: 'manifest.json', label: 'manifest.json' }, ...files.map(file => ({ path: file.path, label: file.path }))]
  assertDistinctPaths(paths)
  const filePaths = new Set(paths.map(file => file.path.toLowerCase()))
  const directories = new Map<string, string>()
  for (const file of paths) {
    let parent = file.path
    while (parent.includes('/')) {
      parent = parent.slice(0, parent.lastIndexOf('/'))
      const folded = parent.toLowerCase()
      if (filePaths.has(folded)) fail('case_collision', 'file and directory share the path ' + parent, { path: file.path })
      const previous = directories.get(folded)
      if (previous !== undefined && previous !== parent) {
        fail('case_collision', 'case-insensitive directory collision between ' + previous + ' and ' + parent, { path: file.path })
      }
      directories.set(folded, parent)
    }
  }
}

export function opaqueUnifiedFile(path: string): boolean {
  return /^sdk\/[^/]+\/[^/]+\/source\/.+/.test(path)
    || /^documents\/originals\/.+\.pdf$/i.test(path)
    || /^documents\/sections\/[^/]+\/assets\/[^/]+\.(?:png|jpe?g|gif|webp)$/i.test(path)
    || /^templates\/[^/]+\/[^/]+\/.+\.cjs$/.test(path)
}

export function parseUnifiedManifest(
  value: JsonValue,
  floatLexemes: readonly unknown[],
  limits: AssetLimits,
  installed: readonly AssetRecord[],
): UnifiedManifest {
  const path = 'manifest.json'
  const raw = object(value, path)
  if (floatLexemes.length !== 0) fail('unsupported_number_form', 'unified manifests require integer number literals', { path })
  const normalized = normalizedManifest(raw)
  const pack = object(raw['package'], path + ':package')
  const packageDescriptor = {
    id: string(pack['id'], 'package.id', PACKAGE_ID),
    version: string(pack['version'], 'package.version', VERSION),
    vendor: string(pack['vendor'], 'package.vendor'),
    series: string(pack['series'], 'package.series'),
  }
  validateAssetPath(packageDescriptor.id + '/' + packageDescriptor.version, limits)
  if (raw['notice'] !== 'NOTICE.md') invalid(path, 'must set notice to NOTICE.md')
  const declared = string(raw['content_fingerprint'], path + ':content_fingerprint', SHA)
  const files = normalized.files.map((row): AssetFileRecord => {
    const filePath = validateAssetPath(row['path'], limits)
    if (!/\.(?:json|md)$/.test(filePath) && filePath !== 'documents/chunks.jsonl' && !opaqueUnifiedFile(filePath)) {
      fail('unsupported_extension', 'unsupported unified payload path ' + filePath, { path: filePath })
    }
    return { path: filePath, sha256: string(row['sha256'], filePath + '.sha256', DIGEST), bytes: integer(row['bytes'], filePath + '.bytes') }
  })
  if (files.length >= limits.maxFiles) fail('too_many_files', 'manifest and payload exceed ' + limits.maxFiles + ' files', { path })
  validatePaths(files)
  const filesByPath = keyed(files, file => file.path, 'files')
  const rawFilesByPath = keyed(normalized.files, row => string(row['path'], 'files.path'), 'files')
  references(filesByPath, ['NOTICE.md', 'evidence.json', 'coverage.json', ...REQUIRED_SYSTEM_FILES], 'required files')
  const inputs = normalized.inputs.map((row): UnifiedInput => ({
    source_id: string(row['source_id'], 'inputs.source_id', IDENTIFIER),
    kind: string(row['kind'], 'inputs.kind', IDENTIFIER),
    title: string(row['title'], 'inputs.title'),
    publisher: string(row['publisher'], 'inputs.publisher'),
    version: string(row['version'], 'inputs.version'),
    fingerprint: string(row['fingerprint'], 'inputs.fingerprint', SOURCE_FINGERPRINT),
    license: string(row['license'], 'inputs.license'),
    distribution: enumValue(row['distribution'], DISTRIBUTION, 'inputs.distribution'),
    ...(row['aliases'] === undefined ? {} : { aliases: strings(row['aliases'], 'inputs.aliases') }),
  }))
  const inputsById = keyed(inputs, row => row.source_id, 'inputs')
  const policy = typeof raw['distribution'] === 'string' ? { status: raw['distribution'] } : object(raw['distribution'], 'distribution')
  if (policy['status'] === 'prohibited' || inputs.some(row => row.distribution === 'prohibited')) {
    fail('license_prohibited', 'unified package or source declares prohibited distribution', { path })
  }
  const status = enumValue(policy['status'], ['local_only', 'distributable'] as const, 'distribution.status')
  const basis = policy['basis'] === undefined ? undefined : string(policy['basis'], 'distribution.basis')
  if (status === 'distributable' && inputs.some(row => row.distribution !== 'allowed_with_notice')) {
    fail('license_inconsistent', 'distributable package has a source without allowed_with_notice', { path })
  }
  const sections = normalized.sections.map((row): SectionRecord => {
    const id = string(row['id'], 'sections.id', IDENTIFIER)
    const kind = enumValue(row['kind'], UNIFIED_SECTION_KINDS, id + '.kind')
    const sectionFiles = strings(row['files'], id + '.files')
    const sourceRefs = strings(row['source_refs'], id + '.source_refs')
    if (sectionFiles.length === 0) invalid(id, 'must declare files')
    references(filesByPath, sectionFiles, id + '.files')
    references(inputsById, sourceRefs, id + '.source_refs')
    return {
      id, kind, schema: string(row['schema'], id + '.schema', SCHEMA_ID), files: sectionFiles,
      coverage: enumValue(row['coverage'], ['complete', 'partial'] as const, id + '.coverage'),
      scope_refs: strings(row['scope_refs'], id + '.scope_refs'), source_refs: sourceRefs,
    }
  })
  const sectionsById = keyed(sections, row => row.id, 'sections')
  const system = sections.filter(row => row.kind === 'system')
  if (system.length !== 1 || !REQUIRED_SYSTEM_FILES.every(file => system[0]?.files.includes(file))) {
    invalid(path, 'must declare one system section containing system/core.json and system/dialect.json')
  }
  const dependencies = normalized.dependencies.map((row): UnifiedDependency => {
    const used_by = strings(row['used_by'], 'dependencies.used_by')
    references(sectionsById, used_by, 'dependencies.used_by')
    return {
      ...implementationIdentity(row, 'dependencies'),
      content_fingerprint: string(row['content_fingerprint'], 'dependencies.content_fingerprint', SHA),
      used_by,
    }
  })
  const dependenciesByKey = keyed(dependencies, dependencyKey, 'dependencies')
  const assets = normalized.assets.map(row => {
    const asset = parseEmbeddedDescriptor(row, 'assets')
    if (asset.sections.length === 0 || asset.files.length === 0) invalid(asset.id, 'must declare sections and files')
    const sectionsUsed = asset.sections.map(id => referenced(sectionsById, id, asset.id + '.sections'))
    const sectionKinds = { hardware: ['system', 'peripheral'], sdk_binding: ['sdk'], ruleset: ['assessment'], template_mapping: ['templates'] }
    if (!sectionsUsed.every(section => sectionKinds[asset.kind].includes(section.kind))) invalid(asset.id, 'references a section of the wrong kind')
    if (asset.kind === 'hardware' && !asset.sections.includes(system[0]!.id)) invalid(asset.id, 'must reference the system section')
    const expanded = {
      ...withoutFingerprint(row),
      files: asset.files.map(file => referenced(rawFilesByPath, file, asset.id + '.files')),
      source_refs: asset.source_refs.map(id => {
        const { source_id, kind, version, fingerprint } = referenced(inputsById, id, asset.id + '.source_refs')
        return { source_id, kind, version, fingerprint }
      }),
      dependency_refs: asset.dependency_refs.map(ref => {
        const { kind, id, version, content_fingerprint, used_by } = referenced(dependenciesByKey, dependencyKey(ref), asset.id + '.dependency_refs')
        if (!used_by.some(section => asset.sections.includes(section))) invalid(asset.id, 'references a dependency unused by its sections')
        return { kind, id, version, content_fingerprint }
      }),
    }
    if (digest(expanded) !== asset.content_fingerprint) {
      fail('content_fingerprint_mismatch', 'embedded asset ' + asset.id + '@' + asset.version + ' fingerprint does not match', { path })
    }
    return asset
  })
  const assetsByKey = keyed(assets, assetKey, 'assets')
  if (assets.filter(asset => asset.kind === 'hardware').length !== 1) invalid(path, 'must contain exactly one hardware asset')
  for (const previous of installed) {
    if (previous.kind !== 'hardware' || previous.id !== packageDescriptor.id || previous.version === packageDescriptor.version) continue
    for (const oldAsset of previous.assets ?? []) {
      const asset = assetsByKey.get(assetKey(oldAsset))
      if (asset !== undefined && asset.content_fingerprint !== oldAsset.content_fingerprint) {
        fail('asset_conflict', 'embedded asset ' + asset.id + '@' + asset.version + ' already has a different fingerprint', { path })
      }
    }
  }
  if (digest(normalized) !== declared) fail('content_fingerprint_mismatch', 'unified manifest fingerprint does not match', { path })
  return {
    package: packageDescriptor, files, sections, assets, inputs, dependencies, content_fingerprint: declared,
    format_version: UNIFIED_FORMAT, structure_profile: UNIFIED_PROFILE, query_contract: UNIFIED_QUERY, notice: 'NOTICE.md',
    distribution: { status, ...(basis === undefined ? {} : { basis }) },
  }
}

export function unifiedFingerprint(value: JsonValue, floatLexemes: readonly unknown[]): string | undefined {
  if (floatLexemes.length !== 0) return undefined
  const raw = object(value, 'manifest.json')
  const computed = digest(normalizedManifest(raw))
  return raw['content_fingerprint'] === computed ? computed : undefined
}

/** Increase only the hardware series file-count ceiling. Explicit caller limits still apply. */
export function seriesLimits(limits: AssetLimits, directory: string, enabled: boolean): AssetLimits {
  if (!enabled || limits.maxFiles >= UNIFIED_MAX_FILES) return limits
  try {
    const path = join(directory, 'manifest.json')
    if (!samePath(realpathSync.native(path), path)) return limits
    const info = lstatSync(path)
    if (!info.isFile() || info.isSymbolicLink() || info.size > limits.maxFileBytes) return limits
    const manifest = object(parseStrictJsonBytes(readFileSync(path), path).value, path)
    if (manifest['format_version'] === UNIFIED_FORMAT && manifest['structure_profile'] === UNIFIED_PROFILE) {
      return { ...limits, maxFiles: UNIFIED_MAX_FILES }
    }
  } catch {
    // The normal scan and manifest parser provide diagnostics.
  }
  return limits
}

export function parseUnifiedEvidence(value: JsonValue, inputs: readonly UnifiedInput[]) {
  const sourceMap = new Map(inputs.map(input => [input.source_id, input]))
  const sources = new Map<string, EvidenceSource>(inputs.map(input => {
    const { source_id, title, publisher, kind, version, fingerprint, license, distribution } = input
    return [source_id, {
      id: source_id, title, publisher, kind, version, fingerprint, license, redistribution: distribution,
      ...(SHA.test(fingerprint) ? { sha256: fingerprint.slice('sha256:'.length) } : {}),
    }]
  }))
  const evidence = new Map<string, EvidenceRecord>()
  for (const [id, entry] of Object.entries(object(object(value, 'evidence.json')['evidence'], 'evidence.json:evidence'))) {
    const path = 'evidence.json:' + id
    const row = object(entry, path)
    if (string(row['id'], path + '.id', IDENTIFIER) !== id) invalid(path, 'id does not match its map key')
    const source_ref = string(row['source_ref'], path + '.source_ref', IDENTIFIER)
    const source = referenced(sourceMap, source_ref, path)
    const review = string(row['review'], path + '.review')
    const location = object(row['locator'], path + '.locator')
    const kind = enumValue(location['kind'], ['pdf', 'sdk', 'legacy'] as const, path + '.locator.kind')
    let typed_locator: EvidenceLocator
    let locator: string
    if (kind === 'pdf') {
      if (!SHA.test(source.fingerprint)) invalid(path, 'PDF locator must refer to a file source')
      const page_start = integer(location['page_start'], path + '.locator.page_start', 1)
      const page_end = integer(location['page_end'], path + '.locator.page_end', page_start)
      const printed_page = location['printed_page'] === undefined ? undefined : string(location['printed_page'], path + '.locator.printed_page')
      typed_locator = { kind, page_start, page_end, ...(printed_page === undefined ? {} : { printed_page }) }
      locator = page_start === page_end ? 'p. ' + page_start : 'pp. ' + page_start + '–' + page_end
    } else if (kind === 'sdk') {
      if (!source.fingerprint.startsWith('sha256-tree-v1:')) invalid(path, 'SDK locator must refer to an SDK tree')
      const file = validateAssetPath(location['path'])
      const line_start = integer(location['line_start'], path + '.locator.line_start', 1)
      const line_end = integer(location['line_end'], path + '.locator.line_end', line_start)
      const file_sha256 = string(location['file_sha256'], path + '.locator.file_sha256', DIGEST)
      const symbol = location['symbol'] === undefined ? undefined : string(location['symbol'], path + '.locator.symbol')
      typed_locator = { kind, path: file, line_start, line_end, file_sha256, ...(symbol === undefined ? {} : { symbol }) }
      locator = file + ':' + line_start + '–' + line_end
    } else {
      locator = string(location['text'], path + '.locator.text')
      typed_locator = { kind, text: locator }
    }
    evidence.set(id, { id, source_ref, review, locator, kind, typed_locator })
  }
  return { evidence, sources }
}

type Original = { readonly mode: 'local_reference' } | { readonly mode: 'bundled'; readonly path: string }
function original(value: JsonValue | undefined, label: string): Original {
  const entry = object(value, label)
  const mode = enumValue(entry['mode'], ['local_reference', 'bundled'] as const, label + '.mode')
  if (mode === 'local_reference') {
    if (entry['path'] !== undefined) invalid(label, 'local_reference must omit path')
    return { mode }
  }
  return { mode, path: validateAssetPath(entry['path']) }
}

function documentOriginals(index: ObjectValue) {
  return keyed(objects(index['documents'], 'documents').map(row => ({
    source_ref: string(row['source_ref'], 'documents.source_ref'),
    scope_refs: strings(row['scope_refs'], 'documents.scope_refs'),
    original: original(row['original'], 'documents.original'),
  })), row => row.source_ref, 'documents')
}

export function bundledDocumentPath(value: JsonValue, sourceId: string): string | undefined {
  const entry = documentOriginals(object(value, 'documents/index.json')).get(sourceId)
  return entry?.original.mode === 'bundled' ? entry.original.path : undefined
}

function evidenceFor(evidence: ReadonlyMap<string, EvidenceRecord>, candidate: JsonValue | undefined, path: string, source?: string): void {
  if (candidate === undefined) return
  const record = referenced(evidence, string(candidate, path), path)
  if (source !== undefined && record.source_ref !== source) invalid(path, 'uses evidence from a different source')
}

function validateDocuments(context: UnifiedPayloadContext, scopes: ReadonlyMap<string, unknown>, evidence: ReadonlyMap<string, EvidenceRecord>): void {
  const path = 'documents/index.json'
  const indexValue = context.json.get(path)
  const chunksPath = 'documents/chunks.jsonl'
  if (!context.manifest.sections.some(section => section.kind === 'documents') && indexValue === undefined && !context.files.has(chunksPath)) return
  const index = object(indexValue, path)
  const documents = documentOriginals(index)
  const sourceMap = new Map(context.manifest.inputs.map(row => [row.source_id, row]))
  for (const document of documents.values()) {
    const source = referenced(sourceMap, document.source_ref, path)
    references(scopes, document.scope_refs, path)
    if (document.original.mode === 'bundled') {
      const file = referenced(context.files, document.original.path, path)
      if (!/^documents\/originals\/.+\.pdf$/i.test(file.path)) invalid(path, 'bundled document must be a PDF under documents/originals')
      if (source.fingerprint !== 'sha256:' + file.sha256) {
        fail('file_digest_mismatch', 'bundled document does not match source ' + source.source_id, { path: file.path })
      }
    }
  }
  const sections = keyed(objects(index['sections'], 'documents.sections').map(row => {
    const id = string(row['id'], 'documents.sections.id')
    const source = string(row['source_ref'], 'documents.sections.source_ref')
    referenced(documents, source, id)
    string(row['slug'], id + '.slug')
    string(row['title'], id + '.title')
    if (row['section_number'] !== undefined) string(row['section_number'], id + '.section_number')
    const file = referenced(context.files, string(row['path'], id + '.path'), id)
    if (!/^documents\/sections\/[^/]+\/.+\.md$/.test(file.path)) invalid(id, 'must reference a Markdown section')
    evidenceFor(evidence, row['evidence_ref'], id, source)
    return { id, source }
  }), row => row.id, 'documents.sections')
  keyed(objects(index['guides'], 'documents.guides').map(row => {
    const id = string(row['id'], 'documents.guides.id')
    string(row['title'], id + '.title')
    const file = referenced(context.files, string(row['path'], id + '.path'), id)
    if (!/^documents\/guides\/.+\.md$/.test(file.path)) invalid(id, 'must reference a Markdown guide')
    references(scopes, strings(row['scope_refs'], id + '.scope_refs'), id)
    references(evidence, strings(row['evidence_refs'], id + '.evidence_refs'), id)
    return id
  }), id => id, 'documents.guides')
  const chunks = decodePackageText(context.read(referenced(context.files, chunksPath, path).path), chunksPath)
  const ids = new Set<string>()
  const lines = chunks.split('\n')
  if (lines.at(-1) === '') lines.pop()
  for (const [index, line] of lines.entries()) {
    const label = chunksPath + ':' + (index + 1)
    const row = object(parseStrictJsonText(line, label).value, label)
    const id = string(row['chunk_id'], label + '.chunk_id', IDENTIFIER)
    if (ids.has(id)) invalid(label, 'contains duplicate chunk_id ' + id)
    ids.add(id)
    const section = referenced(sections, string(row['section_ref'], label + '.section_ref'), label)
    integer(row['ordinal'], label + '.ordinal')
    string(row['text'], label + '.text')
    evidenceFor(evidence, row['evidence_ref'], label, section.source)
  }
}

function validateCoverage(context: UnifiedPayloadContext, scopes: ReadonlyMap<string, unknown>, evidence: ReadonlyMap<string, EvidenceRecord>, instances: ReadonlyMap<string, unknown>): void {
  const path = 'coverage.json'
  const coverage = object(context.json.get(path), path)
  const sections = new Map(context.manifest.sections.map(section => [section.id, section]))
  const gaps = keyed(objects(coverage['gaps'], path + '.gaps').map(row => {
    const id = string(row['id'], 'coverage.gaps.id')
    referenced(scopes, string(row['scope_ref'], id + '.scope_ref'), id)
    string(row['detail'], id + '.detail')
    references(evidence, strings(row['evidence_refs'], id + '.evidence_refs'), id)
    return id
  }), id => id, path + '.gaps')
  const bySection = new Map<string, boolean>()
  keyed(objects(coverage['records'], path + '.records').map(row => {
    const section_ref = string(row['section_ref'], path + '.section_ref')
    referenced(sections, section_ref, path)
    const scope_ref = string(row['scope_ref'], path + '.scope_ref')
    referenced(scopes, scope_ref, path)
    const instance_ref = row['instance_ref'] === undefined ? null : string(row['instance_ref'], path + '.instance_ref')
    if (instance_ref !== null) referenced(instances, instance_ref, path)
    const capability = string(row['capability'], path + '.capability')
    const status = enumValue(row['status'], ['complete', 'partial', 'not_covered'] as const, path + '.status')
    const gapRefs = strings(row['gap_refs'], path + '.gap_refs')
    references(gaps, gapRefs, path)
    if (status !== 'complete' && gapRefs.length === 0) invalid(path, 'incomplete coverage must reference a gap')
    bySection.set(section_ref, (bySection.get(section_ref) ?? true) && status === 'complete')
    return JSON.stringify([section_ref, scope_ref, instance_ref, capability])
  }), key => key, path + '.records')
  for (const section of sections.values()) {
    const summary = bySection.get(section.id)
    if (summary === undefined || section.coverage !== (summary ? 'complete' : 'partial')) {
      invalid(path, 'coverage records do not match section ' + section.id)
    }
  }
}

function validateSdk(
  context: UnifiedPayloadContext,
  scopes: ReadonlyMap<string, unknown>,
  evidence: ReadonlyMap<string, EvidenceRecord>,
  instances: ReadonlyMap<string, unknown>,
): void {
  const path = 'sdk/index.json'
  const value = context.json.get(path)
  if (!context.manifest.sections.some(section => section.kind === 'sdk') && value === undefined) return
  const index = object(value, path)
  const sources = new Map(context.manifest.inputs.map(row => [row.source_id, row]))
  const bindings = new Map(context.manifest.assets.filter(row => row.kind === 'sdk_binding').map(row => [assetKey(row), row]))
  keyed(objects(index['sdks'], path + '.sdks').map(row => {
    const id = string(row['id'], path + '.id', IDENTIFIER)
    const version = string(row['version'], path + '.version', VERSION)
    const source = referenced(sources, string(row['source_ref'], path + '.source_ref'), path)
    if (!source.fingerprint.startsWith('sha256-tree-v1:')) invalid(path, 'SDK source must declare a tree fingerprint')
    references(scopes, strings(row['scope_refs'], path + '.scope_refs'), path)
    const root = 'sdk/' + id + '/' + version + '/'
    for (const [field, name] of [['symbols_path', 'symbols.json'], ['examples_path', 'examples.json']] as const) {
      const file = string(row[field], path + '.' + field)
      if (file !== root + name) invalid(path, 'unexpected SDK index path ' + file)
      const rows = objects(object(referenced(context.json, file, path), file)['records'], file + ':records')
      keyed(rows, entry => string(entry['id'], file + ':records.id'), file)
      for (const entry of rows) {
        const label = file + ':' + string(entry['id'], file)
        if (field === 'symbols_path') {
          evidenceFor(evidence, string(entry['evidence_ref'], label + '.evidence_ref'), label, source.source_id)
        } else {
          references(scopes, strings(entry['scope_refs'], label + '.scope_refs'), label)
          references(instances, strings(entry['instance_refs'], label + '.instance_refs'), label)
          references(evidence, strings(entry['evidence_refs'], label + '.evidence_refs'), label)
          evidenceFor(evidence, entry['evidence_ref'], label, source.source_id)
        }
      }
    }
    for (const binding of objects(row['binding_refs'], path + '.binding_refs')) {
      const key = assetKey({ id: string(binding['id'], path), version: string(binding['version'], path) })
      const asset = referenced(bindings, key, path)
      if (!asset.source_refs.includes(source.source_id)) invalid(path, 'SDK binding references a different source')
    }
    const reference = original(row['source'], path + '.source')
    if (reference.mode === 'bundled') {
      if (reference.path !== root + 'source') invalid(path, 'bundled SDK must use its registered source directory')
      const base = reference.path + '/'
      const files = [...context.files.values()].filter(file => file.path.startsWith(base))
      const tree = files.map(file => ({ ...file, path: file.path.slice(base.length) })).sort((a, b) => compare(a.path, b.path))
      if (tree.length === 0 || source.fingerprint !== 'sha256-tree-v1:' + digest(tree).slice(7)) {
        fail('file_digest_mismatch', 'bundled SDK does not match source ' + source.source_id, { path })
      }
      const members = new Map(tree.map(file => [file.path, file]))
      for (const record of evidence.values()) {
        const locator = record.typed_locator
        if (record.source_ref !== source.source_id || locator?.kind !== 'sdk') continue
        const file = referenced(members, locator.path, record.id)
        if (file.sha256 !== locator.file_sha256) fail('file_digest_mismatch', 'bundled SDK evidence digest mismatch', { path: file.path })
      }
    }
    return { id, version }
  }), assetKey, path)
}

function validateAssessment(context: UnifiedPayloadContext): void {
  const path = 'assessment/index.json'
  const value = context.json.get(path)
  if (!context.manifest.sections.some(section => section.kind === 'assessment') && value === undefined) return
  const rulesets = new Map(context.manifest.assets.filter(asset => asset.kind === 'ruleset').map(asset => [assetKey(asset), asset]))
  const rows = objects(object(value, path)['rulesets'], path + ':rulesets')
  keyed(rows.map(row => {
    const ref = object(row['asset_ref'], path + ':asset_ref')
    const id = string(ref['id'], path + ':asset_ref.id')
    const version = string(ref['version'], path + ':asset_ref.version')
    const key = assetKey({ id, version })
    const asset = referenced(rulesets, key, path)
    const payloadPath = 'assessment/' + id + '/' + version + '.json'
    if (!asset.files.includes(path) || !asset.files.includes(payloadPath)) invalid(path, 'ruleset must declare its index and payload')
    const payload = object(referenced(context.json, payloadPath, path), payloadPath)
    if (payload['id'] !== id || payload['version'] !== version) invalid(payloadPath, 'ruleset payload identity disagrees with its descriptor')
    const executor = implementationIdentity(object(payload['executor_ref'], payloadPath + ':executor_ref'), payloadPath)
    if (!asset.dependency_refs.some(ref => dependencyKey(ref) === dependencyKey(executor))) {
      invalid(payloadPath, 'executor must be a declared ruleset dependency')
    }
    return JSON.stringify([key, string(row['scenario'], path + ':scenario')])
  }), key => key, path)
}

export interface UnifiedPayloadContext {
  readonly manifest: UnifiedManifest
  readonly files: ReadonlyMap<string, AssetFileRecord>
  readonly json: ReadonlyMap<string, JsonValue>
  readonly read: (path: string) => Buffer
}

export function validateUnifiedPayload(context: UnifiedPayloadContext): void {
  const core = object(context.json.get('system/core.json'), 'system/core.json')
  const scopes = new Map<string, unknown>()
  if (core['scope'] !== undefined) {
    const scope = object(core['scope'], 'system/core.json:scope')
    scopes.set(string(scope['scope_id'], 'system/core.json:scope.scope_id'), scope)
  }
  for (const scope of objects(core['scopes'], 'system/core.json:scopes')) {
    const id = string(scope['scope_id'], 'system/core.json:scopes.scope_id')
    if (scopes.has(id)) invalid('system/core.json:scopes', 'contains duplicate id ' + id)
    scopes.set(id, scope)
  }
  const instances = new Map<string, unknown>()
  for (const [path, row] of context.json) {
    if (path !== 'system/core.json' && !/^peripherals\/[^/]+\/core\.json$/.test(path)) continue
    for (const instance of objects(object(row, path)['instances'] ?? [], path + ':instances')) {
      const id = string(instance['id'], path + ':instances.id')
      if (instances.has(id)) invalid(path, 'contains duplicate instance id ' + id)
      instances.set(id, instance)
    }
  }
  for (const row of [...context.manifest.sections, ...context.manifest.assets]) {
    references(scopes, row.scope_refs, row.id + '.scope_refs')
  }
  const evidenceFile = referenced(context.json, 'evidence.json', 'manifest.json')
  const { evidence } = parseUnifiedEvidence(evidenceFile, context.manifest.inputs)
  validateCoverage(context, scopes, evidence, instances)
  validateDocuments(context, scopes, evidence)
  validateSdk(context, scopes, evidence, instances)
  validateAssessment(context)
}
