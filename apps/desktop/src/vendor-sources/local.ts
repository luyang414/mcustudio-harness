import { createHash } from 'node:crypto'
import { constants, copyFileSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import {
  parseLocalStudioAssetEntry,
  STUDIO_ASSET_ARCHIVE_MAX_BYTES,
  STUDIO_ASSET_CATALOG_MAX_BYTES,
  type StudioAssetCatalogEntry,
} from '../studio-assets.js'

export interface LocalVendorCatalog {
  readonly root: string
  readonly format: 'mcustudio-vendor-catalog/1'
  readonly vendor: {
    readonly id: string
    readonly name: string
    readonly homepage?: string
  }
  readonly generatedAt?: string
  readonly entries: readonly StudioAssetCatalogEntry[]
}

function invalid(path: string, reason: string): never {
  throw new Error(`本地厂商目录 ${path}：${reason}`)
}

function regularFile(path: string, label: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) invalid(label, '需要普通单链接文件')
  return stat
}

function safeRelativeArchive(url: string, entry: StudioAssetCatalogEntry): string {
  if (/^[a-z][a-z0-9+.-]*:/iu.test(url) || url.startsWith('/') || url.includes('\\') || url.includes('?') || url.includes('#')) {
    invalid(entry.assetId, '归档地址必须是相对路径')
  }
  const parts = url.split('/')
  if (parts.some(part => part === '' || part === '.' || part === '..')) invalid(entry.assetId, '归档地址包含非法路径')
  return parts.join(sep())
}

function sep() {
  return process.platform === 'win32' ? '\\' : '/'
}

function localArchivePath(root: string, entry: StudioAssetCatalogEntry): string {
  const relativePath = safeRelativeArchive(entry.archive.url, entry)
  const candidate = resolve(root, relativePath)
  const stat = lstatSync(candidate, { throwIfNoEntry: false })
  if (stat === undefined || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    invalid(entry.assetId, '归档文件不存在或不是普通单链接文件')
  }
  const actual = realpathSync.native(candidate)
  const rel = relative(root, actual)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) invalid(entry.assetId, '归档文件越出源目录')
  if (stat.size !== entry.archive.bytes || stat.size > STUDIO_ASSET_ARCHIVE_MAX_BYTES) invalid(entry.assetId, '归档大小与目录不符')
  const digest = `sha256:${createHash('sha256').update(readFileSync(actual)).digest('hex')}`
  if (digest !== entry.archive.sha256) invalid(entry.assetId, '归档 SHA-256 与目录不符')
  return actual
}

export function readLocalVendorCatalog(directory: string): LocalVendorCatalog {
  if (typeof directory !== 'string' || directory.trim() === '') invalid('<source>', '目录不能为空')
  const original = resolve(directory)
  const originalStat = lstatSync(original, { throwIfNoEntry: false })
  if (originalStat === undefined || !originalStat.isDirectory() || originalStat.isSymbolicLink()) {
    invalid(original, '需要普通目录')
  }
  const root = realpathSync.native(original)
  const catalogPath = join(root, 'vendor-catalog.json')
  const catalogStat = regularFile(catalogPath, 'vendor-catalog.json')
  if (catalogStat.size > STUDIO_ASSET_CATALOG_MAX_BYTES) invalid('vendor-catalog.json', '目录超过大小上限')
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(catalogPath, 'utf8'))
  } catch {
    invalid('vendor-catalog.json', 'JSON 无法解析')
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) invalid('vendor-catalog.json', '根对象无效')
  const value = raw as Record<string, unknown>
  const vendor = value['vendor']
  if (value['format'] !== 'mcustudio-vendor-catalog/1' || vendor === null || typeof vendor !== 'object' || Array.isArray(vendor)) {
    invalid('vendor-catalog.json', '格式或厂商身份无效')
  }
  const vendorRecord = vendor as Record<string, unknown>
  const id = vendorRecord['id']
  const name = vendorRecord['name']
  const homepage = vendorRecord['homepage']
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/u.test(id) || typeof name !== 'string' || name.trim() === ''
    || (homepage !== undefined && (typeof homepage !== 'string' || !/^https:\/\//iu.test(homepage)))) {
    invalid('vendor-catalog.json', '厂商 id、name 或 homepage 无效')
  }
  if (!Array.isArray(value['entries'])) invalid('vendor-catalog.json', 'entries 必须是数组')
  const entries: StudioAssetCatalogEntry[] = []
  for (const [index, entryValue] of (value['entries'] as unknown[]).entries()) {
    let entry: StudioAssetCatalogEntry
    try {
      entry = parseLocalStudioAssetEntry(entryValue)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      invalid(`entries[${index}]`, detail)
    }
    if (entry.vendor !== id) invalid(`entries[${index}]`, `厂商 ${entry.vendor} 与目录 ${id} 不一致`)
    localArchivePath(root, entry)
    entries.push(entry)
  }
  return {
    root,
    format: 'mcustudio-vendor-catalog/1',
    vendor: { id, name, ...(typeof homepage === 'string' ? { homepage } : {}) },
    ...(typeof value['generatedAt'] === 'string' ? { generatedAt: value['generatedAt'] } : {}),
    entries,
  }
}

export function localArchiveFile(catalog: LocalVendorCatalog, entry: StudioAssetCatalogEntry): string {
  return localArchivePath(catalog.root, entry)
}

export function copyLocalArchive(catalog: LocalVendorCatalog, entry: StudioAssetCatalogEntry, destination: string): void {
  const source = localArchiveFile(catalog, entry)
  copyFileSync(source, destination, constants.COPYFILE_EXCL)
  const copied = readFileSync(destination)
  const digest = `sha256:${createHash('sha256').update(copied).digest('hex')}`
  if (copied.length !== entry.archive.bytes || digest !== entry.archive.sha256) {
    throw new Error(`本地归档复制校验失败：${entry.assetId}`)
  }
}
