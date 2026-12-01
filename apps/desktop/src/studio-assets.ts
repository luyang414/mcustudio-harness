/**
 * 桌面资源目录 `studio-asset-catalog/1`：工程模板和器件知识共用目录。
 * 这里只做目录解析、下载与本地状态合并；安装动作由模板库/知识包库负责。
 */
import { createHash } from 'node:crypto'
import { copyFileSync, readFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { KnowledgeContentsView } from './knowledge-skills-contract.js'

const SHA256 = /^sha256:[a-f0-9]{64}$/u
const ID = /^[a-z0-9][a-z0-9._-]{0,127}$/iu
const VERSION = /^[0-9][0-9A-Za-z._+-]{0,63}$/u
const CATALOG_BYTES = 2 * 1024 * 1024
const ARCHIVE_BYTES = 512 * 1024 * 1024
const LIBRARIES = new Set(['HAL', 'LL'])
const TOOLCHAINS = new Set(['MDK-ARM', 'IAR', 'EIDE', 'Makefile', 'CMake'])
const TEMPLATE_KINDS = new Set(['starter', 'reference'])

export type StudioAssetKind = 'knowledge' | 'project-template'

export interface StudioAssetSupport {
  readonly series: string
  readonly part: string
  readonly packageName: string
  readonly library: 'HAL' | 'LL'
  readonly toolchain: 'MDK-ARM' | 'IAR' | 'EIDE' | 'Makefile' | 'CMake'
  readonly sdkVersion: string
  readonly devicePack?: string
}

export interface StudioAssetArchive {
  readonly url: string
  readonly archiveFormat: 'zip'
  readonly sha256: string
  readonly bytes: number
}

export interface StudioAssetCatalogEntry {
  readonly assetId: string
  readonly skillId?: string
  readonly packageId?: string
  readonly kind: StudioAssetKind
  readonly version: string
  readonly title: string
  readonly vendor: string
  readonly contentFingerprint: string
  readonly distribution: 'local_only' | 'distributable'
  readonly license?: string
  readonly templateKind?: 'starter' | 'reference'
  readonly category?: string
  readonly tags: readonly string[]
  readonly supports?: readonly StudioAssetSupport[]
  readonly target?: Readonly<Record<string, unknown>>
  readonly contents?: KnowledgeContentsView
  readonly archive: StudioAssetArchive
}

export interface LocalKnowledgeAsset {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
  readonly title?: string
  readonly vendor?: string
  readonly license?: string
  readonly distribution?: 'local_only' | 'distributable'
  readonly target?: Readonly<Record<string, unknown>>
  readonly contents?: KnowledgeContentsView
}

export interface LocalTemplateAsset {
  readonly templateId: string
  readonly version: string
  readonly contentFingerprint: string
  readonly title?: string
  readonly vendor?: string
  readonly templateKind?: 'starter' | 'reference'
  readonly supports?: readonly StudioAssetSupport[]
}

export interface StudioAssetLocalState {
  readonly knowledge?: readonly LocalKnowledgeAsset[]
  readonly templates?: readonly LocalTemplateAsset[]
}

export type StudioAssetRow = Omit<StudioAssetCatalogEntry, 'archive'> & {
  readonly archive?: StudioAssetArchive
  readonly installed?: boolean
  readonly conflict?: boolean
  readonly localOnly?: boolean
}

function record(input: unknown): Record<string, unknown> {
  return input !== null && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
}

function strings(input: unknown): string[] {
  return Array.isArray(input) ? input.filter((value): value is string => typeof value === 'string') : []
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function supportAt(value: unknown): StudioAssetSupport | undefined {
  const row = record(value)
  const series = text(row['series'])
  const part = text(row['part'])
  const packageName = text(row['packageName'])
  const library = row['library']
  const toolchain = row['toolchain']
  const sdkVersion = text(row['sdkVersion'])
  const devicePack = row['devicePack'] === undefined ? undefined : text(row['devicePack'])
  if (series === undefined || part === undefined || packageName === undefined || sdkVersion === undefined
    || typeof library !== 'string' || !LIBRARIES.has(library) || typeof toolchain !== 'string' || !TOOLCHAINS.has(toolchain)
    || (row['devicePack'] !== undefined && devicePack === undefined)) return undefined
  return {
    series, part, packageName,
    library: library as 'HAL' | 'LL',
    toolchain: toolchain as StudioAssetSupport['toolchain'],
    sdkVersion,
    ...(devicePack === undefined ? {} : { devicePack }),
  }
}

function contentsAt(value: unknown): KnowledgeContentsView | undefined {
  if (value === undefined) return undefined
  const row = record(value)
  if (row['documents'] !== undefined && !Array.isArray(row['documents'])) throw new Error('资源目录 contents.documents 无效')
  const documents = (Array.isArray(row['documents']) ? row['documents'] : []).flatMap(item => {
    const doc = record(item)
    const kind = doc['kind']
    const title = text(doc['title'])
    const version = doc['version'] === undefined ? undefined : text(doc['version'])
    if ((kind !== 'datasheet' && kind !== 'reference-manual' && kind !== 'manual' && kind !== 'other') || title === undefined
      || (doc['version'] !== undefined && version === undefined)) return []
    return [{ kind: kind as KnowledgeContentsView['documents'][number]['kind'], title, ...(version === undefined ? {} : { version }) }]
  })
  let sdk: { version: string; root: string } | undefined
  if (row['sdk'] !== undefined) {
    const value = record(row['sdk'])
    const version = text(value['version'])
    const root = text(value['root'])
    if (version === undefined || root === undefined) throw new Error('资源目录 contents.sdk 无效')
    sdk = { version, root }
  }
  const devicePacks = (Array.isArray(row['devicePacks']) ? row['devicePacks'] : []).flatMap(item => {
    const pack = record(item)
    const id = text(pack['id'])
    const version = text(pack['version'])
    return id === undefined || version === undefined ? [] : [{ id, version }]
  })
  return { documents, ...(sdk === undefined ? {} : { sdk }), devicePacks }
}

function archiveAt(value: unknown): StudioAssetArchive {
  const row = record(value)
  const url = text(row['url'])
  const archiveFormat = row['archiveFormat']
  const sha256 = row['sha256']
  const bytes = row['bytes']
  if (url === undefined || archiveFormat !== 'zip' || typeof sha256 !== 'string' || !SHA256.test(sha256)
    || typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > ARCHIVE_BYTES) {
    throw new Error('资源目录附件信息无效')
  }
  let parsed: URL | undefined
  try {
    parsed = new URL(url)
  } catch {
    parsed = undefined
  }
  const local = parsed?.protocol === 'file:' && process.env.MCU_STUDIO_ASSET_ALLOW_FILE === '1'
  if (parsed !== undefined && !local && (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '')) {
    throw new Error('资源目录附件必须使用 HTTPS')
  }
  return { url: parsed?.href ?? url, archiveFormat: 'zip', sha256, bytes }
}

function entryAt(value: unknown): StudioAssetCatalogEntry | undefined {
  const row = record(value)
  const assetId = text(row['assetId'])
  const kind = row['kind']
  const version = text(row['version'])
  const title = text(row['title'])
  const vendor = text(row['vendor'])
  const contentFingerprint = row['contentFingerprint']
  const distribution = row['distribution']
  const license = row['license'] === undefined ? undefined : text(row['license'])
  const templateKind = row['templateKind']
  const category = row['category'] === undefined ? undefined : text(row['category'])
  const tags = strings(row['tags'])
  if (assetId === undefined || !ID.test(assetId) || (kind !== 'knowledge' && kind !== 'project-template')
    || version === undefined || !VERSION.test(version) || title === undefined || vendor === undefined
    || typeof contentFingerprint !== 'string' || !SHA256.test(contentFingerprint)
    || (distribution !== 'distributable' && distribution !== 'local_only')
    || (row['license'] !== undefined && license === undefined)
    || (templateKind !== undefined && (typeof templateKind !== 'string' || !TEMPLATE_KINDS.has(templateKind)))
    || (row['category'] !== undefined && category === undefined)) return undefined
  if (distribution !== 'distributable') return undefined
  const archive = archiveAt(row['archive'])
  const template = kind === 'project-template'
  let supports: StudioAssetSupport[] | undefined
  if (template) {
    if (!Array.isArray(row['supports']) || row['supports'].length === 0) return undefined
    supports = row['supports'].map(supportAt).filter((support): support is StudioAssetSupport => support !== undefined)
    if (supports.length === 0) return undefined
  }
  const target = row['target'] === undefined ? undefined : record(row['target'])
  const contents = contentsAt(row['contents'])
  const skillId = row['skillId'] === undefined ? undefined : text(row['skillId'])
  const packageId = row['packageId'] === undefined ? undefined : text(row['packageId'])
  if ((row['skillId'] !== undefined && skillId === undefined) || (row['packageId'] !== undefined && packageId === undefined)) return undefined
  return {
    assetId, ...(skillId === undefined ? {} : { skillId }), ...(packageId === undefined ? {} : { packageId }),
    kind, version, title, vendor, contentFingerprint, distribution,
    ...(license === undefined ? {} : { license }),
    ...(templateKind === undefined ? {} : { templateKind: templateKind as 'starter' | 'reference' }),
    ...(category === undefined ? {} : { category }), tags,
    ...(supports === undefined ? {} : { supports }),
    ...(target === undefined ? {} : { target }),
    ...(contents === undefined ? {} : { contents }),
    archive,
  }
}

export function parseStudioAssetCatalog(input: unknown): readonly StudioAssetCatalogEntry[] {
  const { format, entries } = record(input)
  if (format !== 'studio-asset-catalog/1' || !Array.isArray(entries)) throw new Error('资源目录格式无效')
  const rows = new Map<string, StudioAssetCatalogEntry>()
  for (const value of entries) {
    const entry = entryAt(value)
    if (entry === undefined) continue
    const key = JSON.stringify([entry.kind, entry.assetId, entry.version])
    const previous = rows.get(key)
    if (previous !== undefined) {
      if (previous.contentFingerprint !== entry.contentFingerprint || previous.archive.sha256 !== entry.archive.sha256) {
        throw new Error(`资源目录存在版本冲突 ${entry.kind}:${entry.assetId}@${entry.version}`)
      }
      continue
    }
    rows.set(key, entry)
  }
  return [...rows.values()]
}

export function mergeStudioAssetRows(
  entries: readonly StudioAssetCatalogEntry[],
  local: StudioAssetLocalState = {},
): StudioAssetRow[] {
  const knowledge = new Map((local.knowledge ?? []).map(row => [`${row.skillId}\u0000${row.version}`, row]))
  const templates = new Map((local.templates ?? []).map(row => [`${row.templateId}\u0000${row.version}`, row]))
  const rows: StudioAssetRow[] = entries.map(entry => {
    const installed = entry.kind === 'knowledge'
      ? knowledge.get(`${entry.skillId ?? entry.assetId}\u0000${entry.version}`)
      : templates.get(`${entry.assetId}\u0000${entry.version}`)
    if (installed === undefined) return { ...entry }
    return {
      ...entry,
      ...(installed.contentFingerprint === entry.contentFingerprint ? { installed: true } : { conflict: true }),
    }
  })
  const known = new Set(rows.map(row => `${row.kind}\u0000${row.kind === 'knowledge' ? row.skillId ?? row.assetId : row.assetId}\u0000${row.version}`))
  for (const row of knowledge.values()) {
    if (known.has(`knowledge\u0000${row.skillId}\u0000${row.version}`)) continue
    rows.push({
      assetId: row.skillId, skillId: row.skillId, kind: 'knowledge', version: row.version,
      title: row.title ?? row.skillId, vendor: row.vendor ?? '其他', contentFingerprint: row.contentFingerprint,
      distribution: row.distribution ?? 'local_only', ...(row.license === undefined ? {} : { license: row.license }),
      tags: [], ...(row.target === undefined ? {} : { target: row.target }),
      ...(row.contents === undefined ? {} : { contents: row.contents }), installed: true, localOnly: true,
    })
  }
  for (const row of templates.values()) {
    if (known.has(`project-template\u0000${row.templateId}\u0000${row.version}`)) continue
    rows.push({
      assetId: row.templateId, kind: 'project-template', version: row.version,
      title: row.title ?? row.templateId, vendor: row.vendor ?? '其他', contentFingerprint: row.contentFingerprint,
      distribution: 'local_only', ...(row.templateKind === undefined ? {} : { templateKind: row.templateKind }),
      tags: [], ...(row.supports === undefined ? {} : { supports: row.supports }), installed: true, localOnly: true,
    })
  }
  return rows.sort((left, right) => left.kind === right.kind
    ? left.vendor.localeCompare(right.vendor) || left.title.localeCompare(right.title) || left.assetId.localeCompare(right.assetId)
      || left.version.localeCompare(right.version, undefined, { numeric: true })
    : left.kind.localeCompare(right.kind))
}

function receiveHttps(
  url: URL,
  limit: number,
  timeout: number,
  fetcher: typeof fetch,
  consume: (chunk: Uint8Array) => Promise<void>,
): Promise<number> {
  return (async () => {
    let current = url
    for (let hop = 0; hop <= 3; hop += 1) {
      if (current.protocol !== 'https:' || current.username !== '' || current.password !== '') throw new Error('资源源必须使用 HTTPS')
      const response = await fetcher(current, { signal: AbortSignal.timeout(timeout), redirect: 'manual' })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        if (location === null || location === '') throw new Error('资源源返回了空重定向')
        const next = new URL(location, current)
        if (next.protocol !== 'https:' || next.username !== '' || next.password !== '') throw new Error('资源重定向必须使用 HTTPS')
        current = next
        continue
      }
      if (!response.ok || response.body === null) throw new Error(`资源源不可用 (${response.status})`)
      const reader = response.body.getReader()
      let size = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.byteLength
          if (size > limit) throw new Error('下载内容超过声明大小')
          await consume(value)
        }
      } finally {
        await reader.cancel().catch(() => undefined)
        reader.releaseLock()
      }
      return size
    }
    throw new Error('资源重定向次数超过限制')
  })()
}

export async function fetchStudioAssetCatalog(url: URL, fetcher = fetch): Promise<readonly StudioAssetCatalogEntry[]> {
  const chunks: Uint8Array[] = []
  const size = await receiveHttps(url, CATALOG_BYTES, 15_000, fetcher, async chunk => { chunks.push(chunk) })
  const body = JSON.parse(Buffer.concat(chunks, size).toString('utf8')) as unknown
  const data = record(body)['data'] ?? body
  return parseStudioAssetCatalog(data)
}

/** 调用方拥有临时目录；目录 URL 用于解析附件固定地址。 */
export async function fetchStudioAssetArchive(
  catalogUrl: URL,
  entry: StudioAssetCatalogEntry,
  destination: string,
  fetcher = fetch,
): Promise<void> {
  const url = new URL(entry.archive.url, catalogUrl)
  if (url.protocol === 'file:') {
    if (process.env.MCU_STUDIO_ASSET_ALLOW_FILE !== '1') throw new Error('资源目录附件必须使用 HTTPS')
    copyFileSync(fileURLToPath(url), destination)
    const bytes = readFileSync(destination)
    if (bytes.length !== entry.archive.bytes) throw new Error('归档大小与目录不符')
    if (`sha256:${createHash('sha256').update(bytes).digest('hex')}` !== entry.archive.sha256) throw new Error('归档 SHA-256 与目录不符')
    return
  }
  const file = await open(destination, 'wx')
  const hash = createHash('sha256')
  try {
    const size = await receiveHttps(url, entry.archive.bytes, 180_000, fetcher, async chunk => {
      await file.writeFile(chunk)
      hash.update(chunk)
    })
    if (size !== entry.archive.bytes) throw new Error('归档大小与目录不符')
    if (`sha256:${hash.digest('hex')}` !== entry.archive.sha256) throw new Error('归档 SHA-256 与目录不符')
  } finally {
    await file.close()
  }
}
