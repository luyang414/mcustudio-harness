import { readFileSync } from 'node:fs'

export interface VendorIndexEntry {
  readonly vendor: string
  readonly name: string
  readonly repository: string
  readonly catalog?: string
}

const ID = /^[a-z][a-z0-9-]{0,47}$/u
const HTTPS = /^https:\/\//iu

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('厂商索引格式无效')
  return value as Record<string, unknown>
}

export function parseVendorIndex(value: unknown): readonly VendorIndexEntry[] {
  const root = record(value)
  if (root['format'] !== 'mcustudio-vendor-index/1' || !Array.isArray(root['vendors'])) throw new Error('厂商索引格式无效')
  const entries: VendorIndexEntry[] = []
  const seen = new Set<string>()
  for (const item of root['vendors'] as unknown[]) {
    const row = record(item)
    const vendor = row['vendor']
    const name = row['name']
    const repository = row['repository']
    const catalog = row['catalog']
    if (typeof vendor !== 'string' || !ID.test(vendor) || typeof name !== 'string' || name.trim() === ''
      || typeof repository !== 'string' || !HTTPS.test(repository)
      || (catalog !== undefined && (typeof catalog !== 'string' || !HTTPS.test(catalog)))
      || seen.has(vendor)) throw new Error('厂商索引条目无效或重复')
    seen.add(vendor)
    entries.push({ vendor, name, repository, ...(typeof catalog === 'string' ? { catalog } : {}) })
  }
  return entries
}

export function readVendorIndex(file: string): readonly VendorIndexEntry[] {
  try {
    return parseVendorIndex(JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    console.warn(`vendor-index.json ignored: ${error instanceof Error ? error.message : String(error)}`)
    return []
  }
}
