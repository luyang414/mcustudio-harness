#!/usr/bin/env node
/**
 * 把 pack-studio-assets 生成的当前目录合并进仓库根 vendor-catalog.json。
 *
 * 用法：
 *   node tools/build/publish-release.mjs --platform github --repository owner/repo
 *   node tools/build/publish-release.mjs --dry-run --release-base-url https://example.test/releases
 *
 * 首次发布需要 --allow-new；仓库根目录是唯一权威目录，Release 只放归档。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { createReleaseClient } from './lib/release-platforms.mjs'
import { releaseTag } from './lib/vendor-version.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..', '..')
const vendorJson = JSON.parse(readFileSync(join(repoRoot, 'vendor.json'), 'utf8'))
const defaultArtifacts = join(repoRoot, 'build', 'release', `${vendorJson.vendor}-studio-assets`)
const { values } = parseArgs({
  options: {
    platform: { type: 'string' },
    repository: { type: 'string' },
    artifacts: { type: 'string', default: defaultArtifacts },
    previous: { type: 'string', default: join(repoRoot, 'vendor-catalog.json') },
    'catalog-out': { type: 'string' },
    'release-base-url': { type: 'string' },
    'dry-run': { type: 'boolean' },
    'allow-new': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
})
if (values.help) {
  console.log('用法：node tools/build/publish-release.mjs --platform github|gitcode|gitee --repository <owner/repo>\n'
    + '      [--artifacts <dir>] [--previous <vendor-catalog.json>] [--catalog-out <file>]\n'
    + '      [--dry-run --release-base-url <https-url>] [--allow-new]')
  process.exit(0)
}

const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
const artifacts = resolve(values.artifacts)
const previousPath = resolve(values.previous)
const catalogOut = resolve(values['catalog-out'] ?? values.previous)
const dryRun = values['dry-run'] === true
const platform = typeof values.platform === 'string' ? values.platform.toLowerCase() : undefined

function sha256File(path) {
  return `sha256:${createHash('sha256').update(readFileSync(path)).digest('hex')}`
}

function validEntry(entry) {
  return entry !== null && typeof entry === 'object' && !Array.isArray(entry)
    && typeof entry.assetId === 'string' && (entry.kind === 'knowledge' || entry.kind === 'project-template')
    && typeof entry.version === 'string' && typeof entry.contentFingerprint === 'string'
    && entry.distribution === 'distributable'
    && typeof entry.archive === 'object' && entry.archive !== null
    && typeof entry.archive.sha256 === 'string' && Number.isSafeInteger(entry.archive.bytes) && entry.archive.bytes > 0
}

function archiveFile(entry) {
  const url = entry.archive?.url
  if (typeof url !== 'string' || /^[a-z][a-z0-9+.-]*:/iu.test(url) || url.startsWith('/') || url.includes('\\')) {
    throw new Error(`当前目录的归档地址必须是相对路径：${entry.assetId}@${entry.version}`)
  }
  const path = resolve(artifacts, ...url.split('/'))
  const inside = relative(artifacts, path)
  if (inside.startsWith('..') || inside === '' || !existsSync(path)) {
    throw new Error(`归档文件不在 artifacts 目录内：${url}`)
  }
  const bytes = readFileSync(path)
  if (bytes.length !== entry.archive.bytes || sha256File(path) !== entry.archive.sha256) {
    throw new Error(`归档大小或 SHA-256 与目录不符：${url}`)
  }
  return { path, filename: basename(path) }
}

function entryKey(entry) {
  return `${entry.kind}\u0000${entry.assetId}\u0000${entry.version}`
}

function validateCatalog(catalog, label) {
  if (catalog?.format !== 'mcustudio-vendor-catalog/1' || catalog.vendor?.id !== vendorJson.vendor
    || typeof catalog.vendor?.name !== 'string' || !Array.isArray(catalog.entries)) {
    throw new Error(`${label} 目录格式或厂商身份无效`)
  }
  const seen = new Map()
  const identities = new Map()
  for (const entry of catalog.entries) {
    if (!validEntry(entry)) throw new Error(`${label} 目录包含无效条目`)
    const key = entryKey(entry)
    if (seen.has(key)) throw new Error(`${label} 目录包含重复条目：${entry.assetId}@${entry.version}`)
    seen.set(key, entry)
    const identity = JSON.stringify([entry.kind, entry.assetId, entry.version])
    const previous = identities.get(identity)
    if (previous !== undefined && previous !== entry.contentFingerprint) {
      throw new Error(`${label} 目录存在版本冲突：${entry.assetId}@${entry.version}`)
    }
    identities.set(identity, entry.contentFingerprint)
  }
}

const currentPath = join(artifacts, 'vendor-catalog.json')
if (!existsSync(currentPath)) throw new Error(`找不到当前厂商目录：${currentPath}`)
const currentCatalog = readJson(currentPath)
validateCatalog(currentCatalog, '当前')

let previousCatalog
if (existsSync(previousPath)) {
  previousCatalog = readJson(previousPath)
  validateCatalog(previousCatalog, '已有')
} else {
  if (values['allow-new'] !== true) throw new Error('仓库根 vendor-catalog.json 不存在；首次发布请显式传 --allow-new')
  previousCatalog = { format: 'mcustudio-vendor-catalog/1', vendor: currentCatalog.vendor, generatedAt: null, entries: [] }
}

const previous = new Map(previousCatalog.entries.map(entry => [entryKey(entry), entry]))
for (const entry of currentCatalog.entries) {
  if (!validEntry(entry)) throw new Error('当前目录包含无效条目')
  const old = previous.get(entryKey(entry))
  if (old !== undefined && (old.contentFingerprint !== entry.contentFingerprint
    || old.archive?.sha256 !== entry.archive.sha256 || old.archive?.bytes !== entry.archive.bytes)) {
    throw new Error(`同版本内容冲突：${entry.kind}:${entry.assetId}@${entry.version}`)
  }
}

if (dryRun && (typeof values['release-base-url'] !== 'string' || !/^https:\/\//iu.test(values['release-base-url']))) {
  throw new Error('--dry-run 需要合法的 --release-base-url HTTPS 地址')
}
const client = dryRun ? undefined : createReleaseClient(platform, {
  repository: values.repository,
  token: process.env[`${String(platform).toUpperCase()}_TOKEN`],
})

const next = new Map(previous)
for (const entry of currentCatalog.entries) {
  const key = entryKey(entry)
  const old = previous.get(key)
  if (old !== undefined) {
    next.set(key, { ...old, ...entry, archive: { ...entry.archive, url: old.archive.url } })
    continue
  }
  const { path, filename } = archiveFile(entry)
  const tag = releaseTag(entry.version)
  const url = dryRun
    ? `${values['release-base-url'].replace(/\/+$/u, '')}/${encodeURIComponent(tag)}/${encodeURIComponent(filename)}`
    : await client.ensureArchive({ tag, filename, file: path, entry })
  if (typeof url !== 'string' || !/^https:\/\//iu.test(url)) throw new Error(`平台返回的归档地址无效：${filename}`)
  next.set(key, { ...entry, archive: { ...entry.archive, url } })
}

const entries = [...next.values()].sort((left, right) =>
  left.kind.localeCompare(right.kind) || left.assetId.localeCompare(right.assetId)
  || left.version.localeCompare(right.version, undefined, { numeric: true }))
writeJson(catalogOut, {
  format: 'mcustudio-vendor-catalog/1',
  vendor: currentCatalog.vendor,
  generatedAt: new Date().toISOString(),
  entries,
})
console.log(JSON.stringify({
  format: 'mcu-vendor-publish/1',
  dryRun,
  catalog: catalogOut,
  added: [...next.keys()].filter(key => !previous.has(key)).length,
  retained: [...previous.keys()].filter(key => next.has(key)).length,
  entries: entries.map(entry => ({ kind: entry.kind, assetId: entry.assetId, version: entry.version, archive: entry.archive.url })),
}, null, 2))
