import { fetchRemoteJson } from './remote.js'

const REPOSITORY_HOSTS = new Map([
  ['github.com', (owner: string, repo: string, ref: string) => `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/vendor.json`],
  ['gitcode.com', (owner: string, repo: string, ref: string) => `https://raw.gitcode.com/${owner}/${repo}/raw/${ref}/vendor.json`],
  ['gitee.com', (owner: string, repo: string, ref: string) => `https://gitee.com/${owner}/${repo}/raw/${ref}/vendor.json`],
])

function parseHttps(value: string, label: string): URL {
  let url: URL
  try { url = new URL(value) } catch { throw new Error(`${label}不是有效 URL`) }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') throw new Error(`${label}必须使用 HTTPS 且不能包含账号信息`)
  return url
}

function vendorJsonCatalog(value: unknown): string {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('vendor.json 格式无效')
  const record = value as Record<string, unknown>
  const publish = record['publish']
  if (publish === null || typeof publish !== 'object' || Array.isArray(publish)) throw new Error('vendor.json 缺少 publish')
  const catalog = (publish as Record<string, unknown>)['catalog']
  if (typeof catalog !== 'string' || catalog.trim() === '') throw new Error('vendor.json 缺少 publish.catalog')
  return catalog
}

async function resolveFromVendorJson(url: URL, fetcher: typeof fetch): Promise<URL> {
  const value = await fetchRemoteJson(url, fetcher)
  return parseHttps(new URL(vendorJsonCatalog(value), url).href, '厂商目录地址')
}

/**
 * 解析用户输入的厂商源地址。
 * 支持厂商仓根、vendor.json 地址、vendor-catalog.json 地址。
 */
export async function resolveVendorCatalogUrl(location: string, fetcher: typeof fetch = fetch): Promise<URL> {
  const url = parseHttps(location, '厂商源地址')
  const path = url.pathname.replace(/\/+$/u, '')
  if (path.endsWith('/vendor.json') || path.endsWith('/vendor-catalog.json')) {
    if (path.endsWith('/vendor.json')) return resolveFromVendorJson(url, fetcher)
    return url
  }
  if (path.endsWith('.json')) return url
  const segments = path.split('/').filter(Boolean)
  if (segments.length !== 2 || !REPOSITORY_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error('无法解析厂商仓地址，请直接填写 vendor.json 或 vendor-catalog.json 地址')
  }
  const [owner, repo] = segments
  const make = REPOSITORY_HOSTS.get(url.hostname.toLowerCase())!
  let lastError: unknown
  for (const ref of ['HEAD', 'main', 'master']) {
    const vendorUrl = new URL(make(owner!, repo!, ref))
    try {
      return await resolveFromVendorJson(vendorUrl, fetcher)
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(`无法读取厂商仓的 vendor.json：${lastError instanceof Error ? lastError.message : String(lastError)}`)
}
