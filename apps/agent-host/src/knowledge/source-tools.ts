/**
 * 项目知识库取证工具。
 *
 * 手册 chunks 与受管 SDK 原包都按 manifest 逐文件核对后读取；这里不建第二份索引，
 * 也不执行 query.cjs。搜索只返回可复核的 chunk/文件定位，未映射页码不伪造。
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { isUtf8 } from 'node:buffer'
import type { KnowledgeSkillManifest } from './skill-store.js'
import type { KnowledgeEvidenceRef } from '@agent-desktop/desktop-protocol'
import type { ProjectSkillFile } from './project-skills.js'

const MANUAL_CHUNKS = 'references/sources/chunks.jsonl'
const SDK_PREFIX = 'references/sources/sdk/'
const DEFAULT_SEARCH_LIMIT = 10
const MAX_SEARCH_LIMIT = 50
const DEFAULT_READ_CHARS = 4_000
const MAX_READ_CHARS = 20_000
const DEFAULT_READ_LINES = 200
const MAX_READ_LINES = 1_000
const MAX_SDK_FILE_BYTES = 8 * 1024 * 1024
const MAX_SDK_TOTAL_BYTES = 32 * 1024 * 1024
const MAX_SDK_FILES = 4_000
const TEXT_EXTENSIONS = new Set([
  '.c', '.h', '.s', '.asm', '.inc', '.ld', '.mk', '.md', '.txt', '.json', '.xml', '.yaml', '.yml',
  '.csv', '.ini', '.cfg', '.properties', '.html', '.htm', '.py', '.js', '.ts', '.tsx', '.jsx',
])

export class KnowledgeSourceError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

export interface KnowledgeSourceSearchOptions {
  readonly directory: string
  readonly manifest: KnowledgeSkillManifest
  readonly scope: 'manual' | 'sdk' | 'all'
  readonly query: string
  readonly limit?: number
  readonly path?: string
  readonly ignoreCase?: boolean
  readonly includesPath?: (path: string) => boolean
}

export interface KnowledgeSourceSearchHit {
  readonly scope: 'manual' | 'sdk'
  readonly sourceId: string
  readonly sourceSha256: string
  readonly chunkId?: string
  readonly sectionSlug?: string
  readonly ordinal?: number
  readonly title?: string
  readonly path: string
  readonly line: number
  readonly snippet: string
}

export interface KnowledgeSourceSearchResult {
  readonly hits: readonly KnowledgeSourceSearchHit[]
  readonly total: number
  readonly truncated: boolean
  readonly scanned: {
    readonly chunks: number
    readonly sdkFiles: number
    readonly sdkBytes: number
  }
}

export interface KnowledgeSourceReadOptions {
  readonly directory: string
  readonly manifest: KnowledgeSkillManifest
  readonly scope: 'manual' | 'sdk'
  readonly chunkId?: string
  readonly sectionSlug?: string
  readonly ordinal?: number
  readonly path?: string
  readonly line?: number
  readonly offset?: number
  readonly limit?: number
}

export type KnowledgeSourceReadResult =
  | {
    readonly scope: 'manual'
    readonly sourceId: string
    readonly sourceSha256: string
    readonly chunkId: string
    readonly sectionSlug: string
    readonly sectionPath?: string
    readonly ordinal: number
    readonly title: string
    readonly page?: number
    readonly text: string
    readonly offset: number
    readonly nextOffset?: number
    readonly truncated: boolean
  }
  | {
    readonly scope: 'sdk'
    readonly sourceId: string
    readonly sourceSha256: string
    readonly path: string
    readonly lineStart: number
    readonly lineEnd: number
    readonly text: string
    readonly truncated: boolean
  }

interface ChunkRecord {
  readonly chunk_id?: unknown
  readonly ordinal?: unknown
  readonly source_id?: unknown
  readonly source_sha256?: unknown
  readonly section_slug?: unknown
  readonly section_path?: unknown
  readonly title?: unknown
  readonly text?: unknown
  readonly peripheral?: unknown
  readonly kind?: unknown
  readonly page?: unknown
}

function fail(code: string, message: string): never {
  throw new KnowledgeSourceError(code, message)
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function safeRelativePath(path: string): boolean {
  if (path === '' || path.includes('\\') || path.includes(':') || path.startsWith('/')) return false
  return path.split('/').every(part => part !== '' && part !== '.' && part !== '..')
}

function declared(manifest: Pick<KnowledgeSkillManifest, 'files'>, path: string): ProjectSkillFile {
  const file = manifest.files.find(row => row.path === path)
  if (file === undefined) fail('source_not_declared', `source file is not declared by the manifest: ${path}`)
  return file
}

function readVerified(directory: string, manifest: Pick<KnowledgeSkillManifest, 'files'>, path: string): Buffer {
  if (!safeRelativePath(path)) fail('source_path_invalid', `invalid source path: ${path}`)
  const file = declared(manifest, path)
  const bytes = readFileSync(join(directory, ...path.split('/')))
  if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) {
    fail('source_tampered', `${path} changed after verification`)
  }
  return bytes
}

function decodeUtf8(bytes: Buffer, path: string): string {
  if (!isUtf8(bytes)) fail('source_not_text', `${path} is not valid UTF-8`)
  return bytes.toString('utf8')
}

export function readVerifiedSkillText(directory: string, manifest: Pick<KnowledgeSkillManifest, 'files'>, path: string): { text: string; version: string } {
  const file = declared(manifest, path)
  if (file.bytes > 1024 * 1024) fail('source_not_text', 'Skill reference exceeds the text size limit')
  const text = decodeUtf8(readVerified(directory, manifest, path), path)
  if (text.includes('\0')) fail('source_not_text', 'Skill reference contains a NUL character')
  return { text, version: file.sha256 }
}

function normalizeQuery(query: string, ignoreCase: boolean): string {
  if (query.trim() === '') fail('query_invalid', 'source query must not be empty')
  return ignoreCase ? query.toLowerCase() : query
}

function bound(value: number | undefined, fallback: number, maximum: number): number {
  if (value === undefined || !Number.isSafeInteger(value) || value < 1) return fallback
  return Math.min(value, maximum)
}

function snippet(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 80)
  const end = Math.min(text.length, index + length + 120)
  return text.slice(start, end).replace(/\s+/gu, ' ').trim()
}

function parseChunks(directory: string, manifest: KnowledgeSkillManifest): ChunkRecord[] {
  const text = decodeUtf8(readVerified(directory, manifest, MANUAL_CHUNKS), MANUAL_CHUNKS)
  const rows: ChunkRecord[] = []
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (line.trim() === '') continue
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch (error) {
      fail('source_invalid', `${MANUAL_CHUNKS}:${index + 1} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      fail('source_invalid', `${MANUAL_CHUNKS}:${index + 1} is not a JSON object`)
    }
    rows.push(value as ChunkRecord)
  }
  return rows
}

function chunkText(chunk: ChunkRecord): string | undefined {
  return typeof chunk.text === 'string' ? chunk.text : undefined
}

const manualPath = (chunkId: string): string => `manual/${encodeURIComponent(chunkId)}.md`

export function listKnowledgeSourcePaths(
  directory: string, manifest: KnowledgeSkillManifest, scope: KnowledgeSourceSearchOptions['scope'],
): string[] {
  const paths: string[] = []
  if (scope !== 'sdk' && manifest.files.some(file => file.path === MANUAL_CHUNKS)) {
    for (const row of parseChunks(directory, manifest)) {
      if (typeof row.chunk_id === 'string' && row.chunk_id !== '') paths.push(manualPath(row.chunk_id))
    }
  }
  if (scope !== 'manual') {
    for (const { path } of manifest.files) {
      if (path.startsWith(SDK_PREFIX) && isTextFile(path) && sdkSourceId(manifest, path) !== undefined) {
        paths.push(path.slice('references/sources/'.length))
      }
    }
  }
  return paths.sort()
}

function searchManual(options: KnowledgeSourceSearchOptions, query: string, limit: number): {
  hits: KnowledgeSourceSearchHit[]
  total: number
  scanned: number
} {
  const { directory, manifest, includesPath, ignoreCase = true } = options
  if (!manifest.files.some(file => file.path === MANUAL_CHUNKS)) return { hits: [], total: 0, scanned: 0 }
  const rows = parseChunks(directory, manifest)
  const hits: KnowledgeSourceSearchHit[] = []
  let total = 0
  for (const chunk of rows) {
    const text = chunkText(chunk)
    const chunkId = typeof chunk.chunk_id === 'string' ? chunk.chunk_id : ''
    const path = manualPath(chunkId)
    if (text === undefined || includesPath?.(path) === false) continue
    const index = (ignoreCase ? text.toLowerCase() : text).indexOf(query)
    if (index < 0) continue
    total += 1
    if (hits.length >= limit) continue
    const sourceId = typeof chunk.source_id === 'string' ? chunk.source_id : ''
    const sourceSha256 = typeof chunk.source_sha256 === 'string' ? chunk.source_sha256 : ''
    const sectionSlug = typeof chunk.section_slug === 'string' ? chunk.section_slug : ''
    const title = typeof chunk.title === 'string' ? chunk.title : undefined
    const ordinal = typeof chunk.ordinal === 'number' ? chunk.ordinal : undefined
    if (sourceId === '' || sourceSha256 === '' || chunkId === '') {
      fail('source_invalid', 'manual chunk is missing source_id, source_sha256 or chunk_id')
    }
    hits.push({
      scope: 'manual',
      sourceId,
      sourceSha256,
      chunkId,
      ...(sectionSlug === '' ? {} : { sectionSlug }),
      ...(ordinal === undefined ? {} : { ordinal }),
      ...(title === undefined ? {} : { title }),
      path,
      line: text.slice(0, index).split(/\r?\n/u).length,
      snippet: snippet(text, index, query.length),
    })
  }
  return { hits, total, scanned: rows.length }
}

function isTextFile(path: string): boolean {
  return TEXT_EXTENSIONS.has(extname(path).toLowerCase())
}

function normalizeSdkPath(path: string | undefined): string | undefined {
  if (path === undefined || path.trim() === '') return undefined
  const value = path.trim().replace(/\\/gu, '/')
  if (value.startsWith(SDK_PREFIX)) return value
  if (value.startsWith('sdk/')) return `${SDK_PREFIX}${value.slice(4)}`
  return `${SDK_PREFIX}${value.replace(/^\/+/u, '')}`
}

function sdkSourceId(manifest: KnowledgeSkillManifest, path: string): { sourceId: string } | undefined {
  for (const source of manifest.sources ?? []) {
    const sourceId = source['source_id']
    const original = typeof source['path'] === 'string' && source['path'].startsWith('references/sources/')
      ? source['path'].slice('references/sources/'.length) : source['original']
    if (typeof sourceId !== 'string' || typeof original !== 'string') continue
    const relative = original.replace(/^\/+/u, '').replace(/\\/gu, '/').replace(/\/+$/u, '')
    if (relative === '') continue
    const prefix = `references/sources/${relative}/`
    if (!path.startsWith(prefix)) continue
    return { sourceId }
  }
  return undefined
}

function searchSdk(options: KnowledgeSourceSearchOptions, query: string, limit: number): {
  hits: KnowledgeSourceSearchHit[]
  total: number
  truncated: boolean
  scannedFiles: number
  scannedBytes: number
} {
  const { directory, manifest, includesPath, ignoreCase = true } = options
  const normalizedFilter = normalizeSdkPath(options.path)
  const files = new Map(manifest.files.map(file => [file.path, file]))
  const candidates = [...files.keys()]
    .filter(path => path.startsWith(SDK_PREFIX) && isTextFile(path)
      && (normalizedFilter === undefined || path === normalizedFilter || path.startsWith(`${normalizedFilter}/`))
      && includesPath?.(path.slice('references/sources/'.length)) !== false)
    .sort((left, right) => left.localeCompare(right))
  const hits: KnowledgeSourceSearchHit[] = []
  let total = 0
  let scannedFiles = 0
  let scannedBytes = 0
  let truncated = false
  for (const path of candidates) {
    if (hits.length >= limit) { truncated = true; break }
    if (scannedFiles >= MAX_SDK_FILES || scannedBytes >= MAX_SDK_TOTAL_BYTES) { truncated = true; break }
    const file = files.get(path)
    if (file === undefined) continue
    if (file.bytes > MAX_SDK_FILE_BYTES || scannedBytes + file.bytes > MAX_SDK_TOTAL_BYTES) { truncated = true; continue }
    const bytes = readVerified(directory, manifest, path)
    let text: string
    try {
      text = decodeUtf8(bytes, path)
    } catch {
      continue
    }
    scannedFiles += 1
    scannedBytes += bytes.length
    const meta = sdkSourceId(manifest, path)
    if (meta === undefined) fail('source_invalid', `SDK file has no declared source: ${path}`)
    for (const [index, line] of text.split(/\r?\n/u).entries()) {
      const position = (ignoreCase ? line.toLowerCase() : line).indexOf(query)
      if (position < 0) continue
      total += 1
      if (hits.length >= limit) { truncated = true; break }
      hits.push({
        scope: 'sdk',
        sourceId: meta.sourceId,
        sourceSha256: `sha256:${file.sha256}`,
        path,
        line: index + 1,
        snippet: snippet(line, position, query.length),
      })
    }
  }
  return { hits, total, truncated, scannedFiles, scannedBytes }
}

export function searchKnowledgeSources(options: KnowledgeSourceSearchOptions): KnowledgeSourceSearchResult {
  const query = normalizeQuery(options.query, options.ignoreCase ?? true)
  const limit = bound(options.limit, DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT)
  let hits: KnowledgeSourceSearchHit[] = []
  let total = 0
  let truncated = false
  let chunks = 0
  let sdkFiles = 0
  let sdkBytes = 0
  if (options.scope === 'manual' || options.scope === 'all') {
    const manual = searchManual(options, query, limit)
    hits = [...manual.hits]
    total += manual.total
    truncated ||= manual.total > manual.hits.length
    chunks = manual.scanned
  }
  if (options.scope === 'sdk' || options.scope === 'all') {
    const remaining = limit - hits.length
    if (remaining <= 0) {
      truncated = true
    } else {
      const sdk = searchSdk(options, query, remaining)
      hits = [...hits, ...sdk.hits]
      total += sdk.total
      truncated ||= sdk.truncated
      sdkFiles = sdk.scannedFiles
      sdkBytes = sdk.scannedBytes
    }
  }
  return { hits: hits.slice(0, limit), total, truncated, scanned: { chunks, sdkFiles, sdkBytes } }
}

function manualChunk(rows: readonly ChunkRecord[], options: KnowledgeSourceReadOptions): ChunkRecord {
  if (options.chunkId !== undefined) {
    const chunk = rows.find(row => row.chunk_id === options.chunkId)
    if (chunk === undefined) fail('source_not_found', `chunk is not found: ${options.chunkId}`)
    return chunk
  }
  if (options.sectionSlug !== undefined) {
    const candidates = rows.filter(row => row.section_slug === options.sectionSlug)
      .filter(row => options.ordinal === undefined || row.ordinal === options.ordinal)
      .sort((left, right) => Number(left.ordinal ?? 0) - Number(right.ordinal ?? 0))
    if (candidates.length === 0) fail('source_not_found', `section is not found: ${options.sectionSlug}`)
    return candidates[0]!
  }
  fail('source_target_missing', 'manual source read requires chunkId or sectionSlug')
}

function manualDocument(options: KnowledgeSourceReadOptions) {
  const rows = parseChunks(options.directory, options.manifest)
  const chunk = manualChunk(rows, options)
  const text = chunkText(chunk)
  if (text === undefined) fail('source_invalid', 'manual chunk has no text')
  const sourceId = typeof chunk.source_id === 'string' ? chunk.source_id : ''
  const sourceSha256 = typeof chunk.source_sha256 === 'string' ? chunk.source_sha256 : ''
  const chunkId = typeof chunk.chunk_id === 'string' ? chunk.chunk_id : ''
  const sectionSlug = typeof chunk.section_slug === 'string' ? chunk.section_slug : ''
  const sectionPath = typeof chunk.section_path === 'string' ? chunk.section_path.trim() : ''
  const ordinal = typeof chunk.ordinal === 'number' ? chunk.ordinal : 0
  if (sourceId === '' || sourceSha256 === '' || chunkId === '') {
    fail('source_invalid', 'manual chunk is missing source_id, source_sha256 or chunk_id')
  }
  const page = typeof chunk.page === 'number' ? chunk.page : undefined
  return {
    scope: 'manual' as const,
    sourceId, sourceSha256, chunkId, sectionSlug, ordinal,
    ...(sectionPath !== '' ? { sectionPath } : {}),
    title: typeof chunk.title === 'string' ? chunk.title : sectionSlug,
    ...(page === undefined ? {} : { page }),
    text,
  }
}

function sdkDocument(options: KnowledgeSourceReadOptions) {
  if (options.path === undefined || options.path.trim() === '') fail('source_target_missing', 'SDK source read requires path')
  const path = normalizeSdkPath(options.path)
  if (path === undefined || !path.startsWith(SDK_PREFIX)) fail('source_path_invalid', `invalid SDK path: ${options.path}`)
  const meta = sdkSourceId(options.manifest, path)
  if (meta === undefined) fail('source_invalid', `SDK file has no declared source: ${path}`)
  if (declared(options.manifest, path).bytes > MAX_SDK_FILE_BYTES) fail('source_not_text', 'SDK file exceeds the text size limit')
  const bytes = readVerified(options.directory, options.manifest, path)
  return { scope: 'sdk' as const, sourceId: meta.sourceId, sourceSha256: `sha256:${sha256(bytes)}`, path, text: decodeUtf8(bytes, path) }
}

export function readKnowledgeDocument(options: KnowledgeSourceReadOptions) {
  return options.scope === 'manual' ? manualDocument(options) : sdkDocument(options)
}

export function readKnowledgeSource(options: KnowledgeSourceReadOptions): KnowledgeSourceReadResult {
  const document = readKnowledgeDocument(options)
  if (document.scope === 'manual') {
    const offset = Number.isSafeInteger(options.offset) && options.offset! >= 0 ? options.offset! : 0
    const limit = bound(options.limit, DEFAULT_READ_CHARS, MAX_READ_CHARS)
    const end = Math.min(document.text.length, offset + limit)
    return {
      ...document, text: document.text.slice(offset, end), offset,
      ...(end < document.text.length ? { nextOffset: end } : {}),
      truncated: end < document.text.length,
    }
  }
  const lines = document.text.split(/\r?\n/u)
  const offset = options.line !== undefined
    ? Math.max(0, options.line - 1)
    : Number.isSafeInteger(options.offset) && options.offset! >= 0 ? options.offset! : 0
  const limit = bound(options.limit, DEFAULT_READ_LINES, MAX_READ_LINES)
  const end = Math.min(lines.length, offset + limit)
  return {
    ...document,
    lineStart: offset + 1,
    lineEnd: end,
    text: lines.slice(offset, end).join('\n'),
    truncated: end < lines.length,
  }
}

export function readKnowledgeEvidence(
  target: Pick<KnowledgeSourceReadOptions, 'directory' | 'manifest'>,
  ref: KnowledgeEvidenceRef,
  page: Pick<KnowledgeSourceReadOptions, 'offset' | 'limit'> = {},
): KnowledgeSourceReadResult {
  const result = readKnowledgeSource('sdk_path' in ref
    ? { ...target, ...page, scope: 'sdk', path: ref.sdk_path, line: ref.line }
    : { ...target, ...page, scope: 'manual', ...('chunk_id' in ref ? { chunkId: ref.chunk_id } : { sectionSlug: ref.section_slug }) })
  if (result.sourceId !== ref.source_id || (result.scope === 'manual' && 'section_slug' in ref
    && ref.section_slug !== undefined && result.sectionSlug !== ref.section_slug)) {
    fail('source_identity_mismatch', 'source identity does not match the evidence reference')
  }
  if (result.scope === 'sdk' && result.lineStart > result.lineEnd) fail('source_not_found', 'SDK evidence line is out of range')
  return result
}
