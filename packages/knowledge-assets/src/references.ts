import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { extname, isAbsolute, join } from 'node:path'
import { decodePackageText, parseStrictJsonBytes, sha256Hex } from './canonical.js'
import { samePath, validateAssetPath } from './paths.js'
import type { ReferenceBundle, ReferenceDocument, ReferenceMatch } from './reference-types.js'
import type { KnowledgeAssetStore } from './store.js'
import type { AssetRecord } from './types.js'

const DIGEST = /^[a-f0-9]{64}$/u
const BUNDLE_ID = /^docs_[a-f0-9]{64}$/u
const CHUNK_ID = /^[A-Za-z0-9_.:-]{1,128}$/u
const MANIFEST_LIMIT = 2 * 1024 * 1024
const INDEX_LIMIT = 32 * 1024 * 1024
const PDF_LIMIT = 64 * 1024 * 1024

interface Source {
  readonly version: string
  readonly fingerprint: string
  readonly original: string | undefined
}

interface ReferenceContent {
  readonly view: ReferenceBundle
  readonly sources: ReadonlyMap<string, Source>
}

interface Bundle extends ReferenceContent {
  readonly directory: string
  readonly index: string
  readonly indexDigest: string
  readonly count: number
  readonly locations: IndexDescriptor | undefined
  readonly sdk: IndexDescriptor | undefined
  readonly guides: IndexDescriptor | undefined
}

interface ManagedBundle extends ReferenceContent {
  readonly store: KnowledgeAssetStore
  readonly record: AssetRecord
  readonly chunks: readonly Chunk[]
}

interface IndexDescriptor {
  readonly path: string
  readonly digest: string
  readonly count: number
}

interface Chunk {
  readonly id: string
  readonly title: string
  readonly sourceId: string
  readonly text: string
  readonly location: string
  readonly part?: string
  readonly guide?: boolean
  readonly sdk?: { readonly path: string; readonly line: number; readonly digest?: string }
}

function failure(code: string, message: string): never {
  throw new Error(`${code}: ${message}`)
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {}
}

function field(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') failure('reference_corrupt', '资料包缺少有效字段')
  return value
}

function rows(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) failure('reference_corrupt', '资料索引必须为数组')
  return value.map(object)
}

function treeFingerprint(value: string): boolean {
  return /^sha256-tree(?:-v1)?:/u.test(value)
}

function validBundleId(value: unknown): string {
  if (typeof value !== 'string' || !BUNDLE_ID.test(value)) failure('invalid_reference_request', '无效的资料包引用')
  return value
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

function descriptor(value: unknown): IndexDescriptor | undefined {
  if (value === undefined) return undefined
  const entry = object(value)
  const digest = field(entry['sha256'])
  const count = entry['count']
  if (!DIGEST.test(digest) || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > 64_000) {
    failure('reference_corrupt', '资料索引声明无效')
  }
  return { path: validateAssetPath(entry['path']), digest, count }
}

async function safeFile(root: string, path: string): Promise<string> {
  const candidate = join(root, validateAssetPath(path))
  if (!(await lstat(candidate)).isFile() || !samePath(await realpath(candidate), candidate)) {
    failure('reference_corrupt', '资料文件必须位于登记目录内，且为普通文件')
  }
  return candidate
}

async function readBounded(root: string, path: string, limit: number): Promise<Buffer> {
  const handle = await open(await safeFile(root, path), 'r')
  try {
    const stat = await handle.stat()
    if (stat.size > limit) failure('reference_corrupt', '资料文件超出读取上限')
    const bytes = Buffer.alloc(stat.size + 1)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset !== stat.size) failure('reference_corrupt', '读取期间资料文件发生变化')
    return bytes.subarray(0, offset)
  } finally {
    await handle.close()
  }
}

async function readRetrievalFile(directory: string, path: string, digest: string): Promise<string> {
  let bytes: Buffer
  try {
    bytes = await readBounded(directory, path, INDEX_LIMIT)
  } catch (error) {
    if (missing(error)) failure('reference_corrupt', '资料索引文件缺失')
    throw error
  }
  if (sha256Hex(bytes) !== digest) failure('reference_corrupt', '资料索引指纹不匹配')
  return decodePackageText(bytes, path)
}

async function loadBundle(input: string): Promise<Bundle> {
  const directory = await realpath(input)
  const bytes = await readBounded(directory, 'manifest.json', MANIFEST_LIMIT)
  const manifest = object(parseStrictJsonBytes(bytes, 'manifest.json').value)
  const series = field(manifest['series'])
  const hardwareFingerprint = field(manifest['hardwareFingerprint'])
  if (manifest['schemaVersion'] !== undefined && manifest['schemaVersion'] !== '1.0.0') {
    failure('reference_corrupt', '资料清单格式不受支持')
  }
  const retrieval = object(manifest['retrieval'])
  const indexDigest = field(retrieval['sha256'])
  const count = retrieval['count']
  if (manifest['distribution'] !== 'local_only' || !/^sha256:[a-f0-9]{64}$/u.test(hardwareFingerprint)
    || !DIGEST.test(indexDigest) || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || count > 32_000) {
    failure('reference_corrupt', '资料清单的发行、指纹或索引声明无效')
  }
  const sources = new Map(Object.entries(object(manifest['sources'])).map(([id, entry]) => {
    const source = object(entry)
    const fingerprint = field(source['fingerprint'])
    if (!/^sha256(?:-tree)?:[a-f0-9]{64}$/u.test(fingerprint)) failure('reference_corrupt', '资料来源指纹无效')
    return [id, { version: field(source['version']), fingerprint, original: validateAssetPath(source['original']) }]
  }))
  const digest = sha256Hex(bytes)
  const version = typeof manifest['version'] === 'string' ? field(manifest['version']) : digest.slice(0, 12)
  return { view: { id: `docs_${digest}`, series, version, hardwareFingerprint }, directory,
    index: validateAssetPath(retrieval['path']), indexDigest, count, sources,
    locations: descriptor(retrieval['locations']), sdk: descriptor(retrieval['sdk']), guides: descriptor(retrieval['guides']) }
}

async function readIndex(bundle: Bundle, index: IndexDescriptor): Promise<Record<string, unknown>> {
  const data = object(JSON.parse(await readRetrievalFile(bundle.directory, index.path, index.digest)))
  if (data['schemaVersion'] !== '1.0.0') failure('reference_corrupt', '资料辅助索引版本不可用')
  return data
}

async function loadChunks(bundle: Bundle): Promise<Chunk[]> {
  const [text, locationIndex, sdkIndex, guideIndex] = await Promise.all([
    readRetrievalFile(bundle.directory, bundle.index, bundle.indexDigest),
    bundle.locations === undefined ? undefined : readIndex(bundle, bundle.locations),
    bundle.sdk === undefined ? undefined : readIndex(bundle, bundle.sdk),
    bundle.guides === undefined ? undefined : readIndex(bundle, bundle.guides),
  ])
  const lines = text.trimEnd().split(/\r?\n/u)
  if (lines.length !== bundle.count) failure('reference_corrupt', '资料索引条目数不匹配')
  const locations = object(locationIndex?.['chunks'])
  if (bundle.locations !== undefined && Object.keys(locations).length !== bundle.locations.count) {
    failure('reference_corrupt', '手册定位索引条目数不匹配')
  }
  const chunks: Chunk[] = lines.map(line => {
    const chunk = object(JSON.parse(line))
    const id = field(chunk['chunk_id'])
    const sourceId = field(chunk['source_id'])
    const source = bundle.sources.get(sourceId)
    if (source === undefined || source.fingerprint.split(':')[1] !== chunk['source_sha256']
      || !CHUNK_ID.test(id)) failure('reference_corrupt', '资料条目与来源清单不一致')
    const slug = field(chunk['section_slug'])
    const position = object(Object.hasOwn(locations, id) ? locations[id] : undefined)
    const page = position['pdfPage']
    const end = position['pdfPageEnd']
    if (Object.keys(position).length > 0 && (position['sourceId'] !== sourceId || position['sectionSlug'] !== slug
      || typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1
      || typeof end !== 'number' || !Number.isSafeInteger(end) || end < page)) {
      failure('reference_corrupt', '手册章节与 PDF 定位不一致')
    }
    const title = field(chunk['title'])
    const section = chunk['section_path']
    const heading = typeof section === 'string' && /^\d+(?:\.\d+)*$/u.test(section) ? `§${section} ${title}` : title
    const location = typeof page === 'number'
      ? `${heading} · PDF 第 ${page}${end === page ? '' : `–${String(end)}`} 页`
      : typeof chunk['locator'] === 'string' ? chunk['locator'] : heading
    return { id, sourceId, title, text: field(chunk['text']), location }
  })
  if (sdkIndex !== undefined) {
    const sourceId = field(sdkIndex['sourceId'])
    if (!bundle.sources.get(sourceId)?.fingerprint.startsWith('sha256-tree:')) {
      failure('reference_corrupt', 'SDK 索引来源未登记')
    }
    const records = sdkIndex['records']
    if (!Array.isArray(records) || records.length !== bundle.sdk?.count) failure('reference_corrupt', 'SDK 索引条目数不匹配')
    for (const raw of records) {
      const row = object(raw)
      const title = field(row['name'])
      const path = validateAssetPath(row['sdkPath'])
      const line = row['line']
      if (row['sourceId'] !== sourceId || typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) {
        failure('reference_corrupt', 'SDK 文件定位无效')
      }
      const kind = field(row['kind'])
      const details = [row['exampleName'], row['instance'], row['layer'], row['module']].filter(value => typeof value === 'string')
      const digest = row['sourceFileSha256']
      if (digest !== undefined && (typeof digest !== 'string' || !DIGEST.test(digest))) {
        failure('reference_corrupt', 'SDK 文件指纹无效')
      }
      chunks.push({
        id: 'sdk-' + sha256Hex(Buffer.from(JSON.stringify([sourceId, title, kind, path, line]))),
        sourceId, title, location: `${path}:${line}`, text: [title, ...details, path].join(' · '),
        sdk: { path, line, ...(typeof digest === 'string' ? { digest } : {}) },
      })
    }
  }
  if (guideIndex !== undefined) {
    const records = guideIndex['records']
    if (!Array.isArray(records) || records.length !== bundle.guides?.count) failure('reference_corrupt', '资料指南条目数不匹配')
    for (const raw of records) {
      const guide = object(raw)
      const sourceId = field(guide['sourceId'])
      const id = field(guide['id'])
      if (!CHUNK_ID.test(id) || !bundle.sources.has(sourceId)) failure('reference_corrupt', '资料指南来源无效')
      const location = validateAssetPath(object(guide['location'])['sectionPath'])
      chunks.push({ id, sourceId, title: field(guide['title']), text: field(guide['text']), location, guide: true,
        ...(typeof guide['part'] === 'string' ? { part: guide['part'] } : {}) })
    }
  }
  if (new Set(chunks.map(chunk => chunk.id)).size !== chunks.length) failure('reference_corrupt', '资料索引有重复条目')
  return chunks
}

function managedView(record: AssetRecord): ReferenceBundle {
  const { id, version, content_fingerprint: hardwareFingerprint } = record
  const identity = sha256Hex(Buffer.from(JSON.stringify([id, version, hardwareFingerprint])))
  return { id: `docs_${identity}`, series: record.package?.series ?? record.package?.family ?? id, version, hardwareFingerprint }
}

function managedBytes(store: KnowledgeAssetStore, record: AssetRecord, path: string, maxBytes: number): Buffer {
  const { id, version, content_fingerprint } = record
  const result = store.readManagedFile({ id, version, content_fingerprint }, path, { kind: 'hardware', maxBytes })
  if (result.status === 'error') failure('reference_corrupt', result.message)
  return result.bytes
}

async function loadManagedBundle(store: KnowledgeAssetStore, record: AssetRecord): Promise<ManagedBundle> {
  const read = (path: string) => managedBytes(store, record, path, INDEX_LIMIT)
  const json = (path: string) => object(parseStrictJsonBytes(read(path), path).value)
  const { id, version, content_fingerprint } = record
  const managed = store.readUnifiedManifest({ id, version, content_fingerprint })
  if (managed.status === 'error') failure('reference_corrupt', managed.message)
  const evidence = object(json(record.evidence_file ?? 'evidence.json')['evidence'])
  const index = json('documents/index.json')
  const sources = new Map<string, Source>()
  const inputs = new Map(managed.manifest.inputs.map(input => [input.source_id, input]))
  const addSource = (id: string, raw?: unknown) => {
    const input = inputs.get(id)
    if (input === undefined) failure('reference_corrupt', `来源 ${id} 未登记`)
    const original = object(raw)
    sources.set(id, { version: field(input['version']), fingerprint: field(input['fingerprint']),
      original: original['mode'] === 'bundled' ? validateAssetPath(original['path']) : sources.get(id)?.original })
  }
  for (const document of rows(index['documents'])) addSource(field(document['source_ref']), document['original'])
  const sections = new Map(rows(index['sections']).map(section => [field(section['id']), section]))
  const system = record.files.some(file => file.path === 'system/core.json') ? json('system/core.json') : {}
  const parts = new Map((Array.isArray(system['scopes']) ? system['scopes'].map(object) : []).flatMap(scope => {
    const numbers = scope['part_numbers']
    return typeof scope['scope_id'] === 'string' && Array.isArray(numbers) && numbers.length === 1 && typeof numbers[0] === 'string'
      ? [[scope['scope_id'], numbers[0]] as const] : []
  }))
  const chunksPath = 'documents/chunks.jsonl'
  const chunks: Chunk[] = decodePackageText(read(chunksPath), chunksPath).trimEnd().split(/\r?\n/u).filter(Boolean).map(line => {
    const row = object(parseStrictJsonBytes(Buffer.from(line), chunksPath).value)
    const section = sections.get(field(row['section_ref']))
    if (section === undefined) failure('reference_corrupt', '检索条目缺少章节')
    const rawTitle = field(section['title'])
    const prefix = /^(\d+(?:\.\d+)*)(?:\.)?\s+/u.exec(rawTitle)
    const number = section['section_number'] ?? prefix?.[1]
    const title = prefix === null ? rawTitle : rawTitle.slice(prefix[0].length)
    const heading = typeof number === 'string' ? `§${number} ${title}` : title
    const evidenceId = row['evidence_ref'] ?? section['evidence_ref']
    const anchor = object(typeof evidenceId === 'string' && Object.hasOwn(evidence, evidenceId) ? evidence[evidenceId] : undefined)
    const sourceId = field(section['source_ref'])
    const locator = object(anchor['locator'])
    const start = locator['page_start']
    const end = locator['page_end']
    const location = anchor['source_ref'] === sourceId && locator['kind'] === 'pdf' && typeof start === 'number' && typeof end === 'number'
      ? `${heading} · PDF 第 ${start}${start === end ? '' : `–${end}`} 页` : heading
    return { id: field(row['chunk_id']), sourceId, title, location, text: field(row['text']) }
  })
  for (const guide of rows(index['guides'])) {
    const sourceId = field(guide['source_ref'])
    addSource(sourceId)
    const location = validateAssetPath(guide['path'])
    const scopes = Array.isArray(guide['scope_refs']) ? guide['scope_refs'] : []
    const scope = scopes.length === 1 && typeof scopes[0] === 'string' ? scopes[0] : ''
    const part = parts.get(scope)
    chunks.push({ id: field(guide['id']), title: field(guide['title']), sourceId, location, guide: true,
      text: decodePackageText(read(location), location), ...(part === undefined ? {} : { part }) })
  }
  if (record.files.some(file => file.path === 'sdk/index.json')) {
    for (const sdk of rows(json('sdk/index.json')['sdks'])) {
      const sourceId = field(sdk['source_ref'])
      addSource(sourceId, sdk['source'])
      for (const path of [sdk['symbols_path'], sdk['examples_path']]) {
        for (const row of rows(json(validateAssetPath(path))['records'])) {
          const key = field(row['evidence_ref'])
          const anchor = object(Object.hasOwn(evidence, key) ? evidence[key] : undefined)
          const locator = object(anchor['locator'])
          const line = locator['line_start']
          if (anchor['source_ref'] !== sourceId || locator['kind'] !== 'sdk' || typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) {
            failure('reference_corrupt', 'SDK 行号与证据不匹配')
          }
          const path = validateAssetPath(locator['path'])
          const title = field(row['native_name'])
          const digest = field(locator['file_sha256'])
          const instances = Array.isArray(row['instance_refs']) ? row['instance_refs'] : []
          chunks.push({ id: field(row['id']), title, sourceId, location: `${path}:${line}`,
            text: [title, row['sdk_layer'], ...instances, path].join(' · '), sdk: { path, line, digest } })
        }
      }
    }
  }
  if (chunks.some(chunk => !CHUNK_ID.test(chunk.id) || !sources.has(chunk.sourceId)) || new Set(chunks.map(chunk => chunk.id)).size !== chunks.length) {
    failure('reference_corrupt', '资料索引条目重复或来源无效')
  }
  return { view: managedView(record), store, record, chunks, sources }
}

type ReadableBundle = Bundle | ManagedBundle

function bundleChunks(bundle: ReadableBundle): Promise<readonly Chunk[]> {
  return 'chunks' in bundle ? Promise.resolve(bundle.chunks) : loadChunks(bundle)
}

function matchView(bundle: ReferenceContent, chunk: Chunk): ReferenceMatch {
  const source = bundle.sources.get(chunk.sourceId)!
  return { ref: { bundle: bundle.view.id, chunk: chunk.id }, title: chunk.title, sourceId: chunk.sourceId,
    sourceVersion: source.version, sourceFingerprint: source.fingerprint, location: chunk.location,
    ...(chunk.part === undefined ? {} : { part: chunk.part }),
    excerpt: chunk.text.replace(/\s+/gu, ' ').slice(0, 240) }
}

/** Read-only queries use the pinned manifest and index from a locally registered bundle. */
export class KnowledgeReferences {
  private readonly registry: string

  constructor(preferenceDirectory: string, private readonly managedStore?: () => KnowledgeAssetStore) {
    this.registry = join(preferenceDirectory, 'knowledge', 'reference-bundles')
  }

  async register(directory: string): Promise<ReferenceBundle> {
    const bundle = await loadBundle(directory)
    await loadChunks(bundle)
    await mkdir(this.registry, { recursive: true })
    const path = join(this.registry, bundle.view.id + '.json')
    const temporary = join(this.registry, randomUUID() + '.tmp')
    try {
      await writeFile(temporary, JSON.stringify({ ...bundle.view, directory: bundle.directory }), { flag: 'wx' })
      await rename(temporary, path)
    } finally {
      await rm(temporary, { force: true })
    }
    return bundle.view
  }

  async list(): Promise<ReferenceBundle[]> {
    let entries: string[] = []
    try {
      entries = await readdir(this.registry)
    } catch (error) {
      if (!missing(error)) throw error
    }
    const bundles = this.managedRecords().map(managedView)
    for (const file of entries) {
      const id = file.slice(0, -5)
      if (!file.endsWith('.json') || !BUNDLE_ID.test(id)) continue
      const record = await this.record(id)
      bundles.push({ id, series: field(record['series']), version: field(record['version']),
        hardwareFingerprint: field(record['hardwareFingerprint']) })
    }
    return bundles.sort((a, b) => a.series.localeCompare(b.series) || b.version.localeCompare(a.version, undefined, { numeric: true }))
  }

  private managedRecords(store = this.managedStore?.()): readonly AssetRecord[] {
    return store?.list('hardware').filter(record => record.format_version === 'mcu-kb/0.4'
      && record.files.some(file => file.path === 'documents/index.json')) ?? []
  }

  private async record(id: string): Promise<Record<string, unknown>> {
    try {
      return object(parseStrictJsonBytes(await readBounded(this.registry, id + '.json', 8192), 'reference registration').value)
    } catch (error) {
      if (missing(error)) failure('reference_version_unavailable', '资料版本未登记')
      throw error
    }
  }

  private async resolve(id: unknown): Promise<ReadableBundle> {
    const identity = validBundleId(id)
    const store = this.managedStore?.()
    const managed = this.managedRecords(store).find(record => managedView(record).id === identity)
    if (store !== undefined && managed !== undefined) return loadManagedBundle(store, managed)
    const directory = field((await this.record(identity))['directory'])
    if (!isAbsolute(directory)) failure('reference_corrupt', '资料登记目录无效')
    let bundle: Bundle
    try {
      bundle = await loadBundle(directory)
    } catch (error) {
      if (missing(error)) failure('reference_version_unavailable', '登记的资料目录或清单已缺失')
      throw error
    }
    if (bundle.view.id !== identity) failure('reference_version_unavailable', '登记的资料清单已变化，请选择原版本目录')
    return bundle
  }

  async search(id: unknown, query: unknown, scope?: { hardwareFingerprint: string; sdkFingerprint?: string; part?: string }): Promise<ReferenceMatch[]> {
    if (typeof query !== 'string' || query.trim() === '' || query.length > 200) {
      failure('invalid_reference_request', '搜索词长度应为 1–200 字符')
    }
    const bundle = await this.resolve(id)
    if (scope !== undefined && bundle.view.hardwareFingerprint !== scope.hardwareFingerprint) {
      failure('reference_out_of_scope', '资料清单与工程固定的硬件包不匹配')
    }
    const words = query.trim().normalize('NFC').toLowerCase().split(/\s+/u)
    const chunks = await bundleChunks(bundle)
    const requestedParts = new Set(chunks.flatMap(chunk =>
      chunk.part !== undefined && words.includes(chunk.part.toLowerCase()) ? [chunk.part] : []))
    return chunks.flatMap(chunk => {
      const source = bundle.sources.get(chunk.sourceId)!
      if (scope !== undefined && treeFingerprint(source.fingerprint) && source.fingerprint !== scope.sdkFingerprint) return []
      if (scope?.part !== undefined && chunk.part !== undefined && chunk.part !== scope.part) return []
      if (requestedParts.size > 0 && chunk.part !== undefined && !requestedParts.has(chunk.part)) return []
      const title = chunk.title.normalize('NFC').toLowerCase()
      const heading = `${title} ${chunk.location.toLowerCase()}`
      const body = chunk.text.normalize('NFC').toLowerCase()
      const scores = words.map(word => title === word ? 12 : heading.includes(word) ? 4 : body.includes(word) ? 1 : 0)
      if (scores.every(score => score === 0)) return []
      const kindWeight = chunk.guide && words.every(word => title.includes(word)) ? 8 : 0
      return [{ chunk, score: scores.reduce((sum, score) => sum + score, kindWeight) }]
    }).sort((a, b) => b.score - a.score).slice(0, 12).map(({ chunk }) => matchView(bundle, chunk))
  }

  async open(input: unknown): Promise<ReferenceDocument> {
    const { bundle, chunk } = await this.resolveChunk(input)
    const source = bundle.sources.get(chunk.sourceId)!
    let original: ReferenceDocument['original'] = 'unverified'
    let body = chunk.text.slice(0, 16_000)
    try {
      if (source.original === undefined) {
        original = 'missing'
      } else if (source.fingerprint.startsWith('sha256:')) {
        original = await this.pdfPath(bundle, source) === undefined ? 'unverified' : 'available'
      } else if (chunk.sdk?.digest !== undefined) {
        const path = `${source.original}/${chunk.sdk.path}`
        const bytes = 'store' in bundle ? managedBytes(bundle.store, bundle.record, path, MANIFEST_LIMIT) : await readBounded(bundle.directory, path, MANIFEST_LIMIT)
        if (sha256Hex(bytes) === chunk.sdk.digest) {
          const lines = decodePackageText(bytes, chunk.sdk.path).split(/\r?\n/u)
          const first = Math.max(0, chunk.sdk.line - 5)
          const snippet = lines.slice(first, chunk.sdk.line + 9).map((line, index) => `${first + index + 1}  ${line}`).join('\n')
          body += '\n\n' + snippet.slice(0, 8000)
          original = 'available'
        }
      }
    } catch (error) {
      if (!missing(error)) throw error
      original = 'missing'
    }
    return { ...matchView(bundle, chunk), text: body, original, canOpenPdf: original === 'available' && source.fingerprint.startsWith('sha256:') }
  }

  private async resolveChunk(input: unknown): Promise<{ bundle: ReadableBundle; chunk: Chunk }> {
    const ref = object(input)
    const chunkId = ref['chunk']
    if (Object.keys(ref).length !== 2 || typeof chunkId !== 'string' || !CHUNK_ID.test(chunkId)) {
      failure('invalid_reference_request', '无效的资料条目引用')
    }
    const bundle = await this.resolve(ref['bundle'])
    const chunk = (await bundleChunks(bundle)).find(entry => entry.id === chunkId)
    if (chunk === undefined) failure('reference_version_unavailable', '固定版本中没有这个条目')
    return { bundle, chunk }
  }

  private async pdfPath(bundle: ReadableBundle, source: Source): Promise<string | undefined> {
    if (source.original === undefined || extname(source.original).toLowerCase() !== '.pdf' || !source.fingerprint.startsWith('sha256:')) return undefined
    const directory = 'store' in bundle ? this.managedDirectory(bundle) : bundle.directory
    const bytes = 'store' in bundle ? managedBytes(bundle.store, bundle.record, source.original, PDF_LIMIT) : await readBounded(directory, source.original, PDF_LIMIT)
    if (bytes.subarray(0, 5).toString('ascii') !== '%PDF-' || source.fingerprint !== `sha256:${sha256Hex(bytes)}`) return undefined
    return safeFile(directory, source.original)
  }

  private managedDirectory(bundle: ManagedBundle): string {
    const { id, version, content_fingerprint } = bundle.record
    const resolved = bundle.store.resolve({ id, version, content_fingerprint }, { kind: 'hardware' })
    if (resolved.status === 'error') failure('reference_version_unavailable', resolved.message)
    return join(bundle.store.root, resolved.location)
  }

  /** Main can pass a verified PDF to the OS viewer. The path stays in Main. */
  async originalPdf(input: unknown): Promise<string> {
    const { bundle, chunk } = await this.resolveChunk(input)
    const path = await this.pdfPath(bundle, bundle.sources.get(chunk.sourceId)!)
    if (path === undefined) failure('reference_original_unavailable', '原件不是已核对的 PDF')
    return path
  }
}
