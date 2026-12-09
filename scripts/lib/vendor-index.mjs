const ID = /^[a-z][a-z0-9-]{0,47}$/u
const HTTPS = /^https:\/\//iu

function record(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('厂商索引格式无效')
  return value
}

export function parseVendorIndex(value) {
  const root = record(value)
  if (root['format'] !== 'mcustudio-vendor-index/1' || !Array.isArray(root['vendors'])) throw new Error('厂商索引格式无效')
  const entries = []
  const seen = new Set()
  for (const item of root['vendors']) {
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
