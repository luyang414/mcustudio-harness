import { STUDIO_ASSET_CATALOG_MAX_BYTES, parseRemoteStudioAssetEntry } from '../studio-assets.js'
import type { VendorCatalogDocument } from './contract.js'

const ID = /^[a-z][a-z0-9-]{0,47}$/u

function privateHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === '::1' || host === '[::1]' || /^fe80:/u.test(host) || /^(?:fc|fd)[0-9a-f]{2}:/u.test(host)) return true
  if (host.startsWith('127.') || host.startsWith('10.') || host.startsWith('169.254.') || host.startsWith('192.168.')) return true
  const match = /^172\.(\d{1,2})\./u.exec(host)
  return match !== null && Number(match[1]) >= 16 && Number(match[1]) <= 31
}

function networkUrl(url: URL): void {
  if (url.protocol !== 'https:' || url.href.includes('@') || privateHost(url.hostname)) {
    throw new Error('厂商源目录必须使用 HTTPS 且不能指向本机或内网地址')
  }
}

async function readLimited(response: Response, limit: number): Promise<Buffer> {
  if (response.body === null) throw new Error('厂商源目录响应没有正文')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw new Error('厂商源目录超过大小上限')
      chunks.push(value)
    }
    return Buffer.concat(chunks, size)
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

async function fetchJson(url: URL, fetcher: typeof fetch): Promise<unknown> {
  let current = url
  for (let hop = 0; hop <= 3; hop += 1) {
    networkUrl(current)
    const response = await fetcher(current, { redirect: 'manual', signal: AbortSignal.timeout(15_000) })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel().catch(() => undefined)
      const location = response.headers.get('location')
      if (location === null || location === '') throw new Error('厂商源目录重定向缺少地址')
      current = new URL(location, current)
      continue
    }
    if (!response.ok || response.body === null) throw new Error(`厂商源目录不可用（HTTP ${response.status}）`)
    const bytes = await readLimited(response, STUDIO_ASSET_CATALOG_MAX_BYTES)
    try {
      return JSON.parse(bytes.toString('utf8'))
    } catch {
      throw new Error('厂商源目录不是有效 JSON')
    }
  }
  throw new Error('厂商源目录重定向次数过多')
}

export async function fetchRemoteJson(url: URL, fetcher: typeof fetch = fetch): Promise<unknown> {
  return fetchJson(url, fetcher)
}

export async function fetchRemoteVendorCatalog(catalogUrl: URL, fetcher: typeof fetch = fetch): Promise<VendorCatalogDocument> {
  const raw = await fetchJson(catalogUrl, fetcher)
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('厂商源目录根对象无效')
  const value = raw as Record<string, unknown>
  const vendor = value['vendor']
  if (value['format'] !== 'mcustudio-vendor-catalog/1' || vendor === null || typeof vendor !== 'object' || Array.isArray(vendor)) {
    throw new Error('厂商源目录格式无效')
  }
  const vendorRecord = vendor as Record<string, unknown>
  const id = vendorRecord['id']
  const name = vendorRecord['name']
  const homepage = vendorRecord['homepage']
  if (typeof id !== 'string' || !ID.test(id) || typeof name !== 'string' || name.trim() === ''
    || (homepage !== undefined && (typeof homepage !== 'string' || !/^https:\/\//iu.test(homepage)))) {
    throw new Error('厂商源目录的厂商身份无效')
  }
  if (!Array.isArray(value['entries'])) throw new Error('厂商源目录 entries 无效')
  const entries = (value['entries'] as unknown[]).map((entry, index) => {
    try {
      const parsed = parseRemoteStudioAssetEntry(entry, catalogUrl)
      if (parsed.vendor !== id) throw new Error(`条目厂商 ${parsed.vendor} 与目录 ${id} 不一致`)
      return parsed
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(`厂商源目录条目 ${index} 无效：${detail}`)
    }
  })
  return {
    format: 'mcustudio-vendor-catalog/1',
    vendor: { id, name, ...(typeof homepage === 'string' ? { homepage } : {}) },
    ...(typeof value['generatedAt'] === 'string' ? { generatedAt: value['generatedAt'] } : {}),
    entries,
  }
}
