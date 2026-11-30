import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import type { KnowledgeCatalogRelease } from './knowledge-skills-contract.js'

const SHA256 = /^sha256:[a-f0-9]{64}$/u
const ID = /^[a-z0-9][a-z0-9.-]{0,127}$/iu
const ARCHIVE = /^[a-z0-9][a-z0-9._-]{0,249}\.zip$/iu
const CATALOG_BYTES = 2 * 1024 * 1024
const ARCHIVE_BYTES = 512 * 1024 * 1024

export interface KnowledgeCatalogEntry extends KnowledgeCatalogRelease {
  readonly archive: string
  readonly sha256: string
}

function record(input: unknown): Record<string, unknown> {
  return input !== null && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
}

function strings(input: unknown): string[] {
  return Array.isArray(input) ? input.filter((value): value is string => typeof value === 'string') : []
}

export function parseKnowledgeCatalog(input: unknown): readonly KnowledgeCatalogEntry[] {
  const { format, skills } = record(input)
  if (format !== 'mcustudio-knowledge-catalog/0.1' || !Array.isArray(skills)) throw new Error('知识包目录格式无效')
  const entries = new Map<string, KnowledgeCatalogEntry>()
  for (const raw of skills as unknown[]) {
    const { skill_id: skillId, version, title, target, capabilities, license, distribution,
      content_fingerprint: contentFingerprint, archive, sha256, bytes } = record(raw)
    const { vendor, series, parts } = record(target)
    if (distribution !== 'distributable' || typeof skillId !== 'string' || !ID.test(skillId)
      || typeof version !== 'string' || !ID.test(version) || typeof title !== 'string' || typeof vendor !== 'string'
      || typeof series !== 'string' || typeof license !== 'string' || typeof archive !== 'string' || !ARCHIVE.test(archive)
      || typeof sha256 !== 'string' || !SHA256.test(sha256) || typeof contentFingerprint !== 'string' || !SHA256.test(contentFingerprint)
      || typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > ARCHIVE_BYTES) continue
    const key = JSON.stringify([skillId, version])
    const previous = entries.get(key)
    if (previous !== undefined && (previous.contentFingerprint !== contentFingerprint || previous.sha256 !== sha256)) {
      throw new Error(`发布目录存在版本冲突 ${skillId}@${version}`)
    }
    entries.set(key, { skillId, version, title, vendor, series, parts: strings(parts), capabilities: strings(capabilities),
      license, contentFingerprint, archive, sha256, bytes })
  }
  return [...entries.values()]
}

async function receive(url: URL, limit: number, timeout: number, fetcher: typeof fetch, consume: (chunk: Uint8Array) => Promise<void>): Promise<number> {
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') throw new Error('知识包源必须使用 HTTPS')
  const response = await fetcher(url, { signal: AbortSignal.timeout(timeout), redirect: 'error' })
  if (!response.ok || response.body === null) throw new Error(`知识包源不可用 (${response.status})`)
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
    return size
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export async function fetchKnowledgeCatalog(url: URL, fetcher = fetch): Promise<readonly KnowledgeCatalogEntry[]> {
  const chunks: Uint8Array[] = []
  const size = await receive(url, CATALOG_BYTES, 15_000, fetcher, async chunk => { chunks.push(chunk) })
  return parseKnowledgeCatalog(JSON.parse(Buffer.concat(chunks, size).toString('utf8')))
}

/** The caller owns the temporary directory and removes it on success or failure. */
export async function fetchKnowledgeArchive(url: URL, release: KnowledgeCatalogEntry, destination: string, fetcher = fetch): Promise<void> {
  if (!ARCHIVE.test(release.archive)) throw new Error('发布目录中的 ZIP 文件名无效')
  const file = await open(destination, 'wx')
  const hash = createHash('sha256')
  try {
    const size = await receive(new URL(release.archive, url), release.bytes, 180_000, fetcher, async chunk => {
      await file.writeFile(chunk)
      hash.update(chunk)
    })
    if (size !== release.bytes) throw new Error('ZIP 大小与目录不符')
    if (`sha256:${hash.digest('hex')}` !== release.sha256) throw new Error('ZIP SHA-256 与目录不符')
  } finally { await file.close() }
}
