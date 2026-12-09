/** GitHub / GitCode / Gitee Release 适配器。只负责创建发行版和上传归档。 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { createGitCodeRelease } from './gitcode-release.mjs'

const REPOSITORY = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/iu
const HTTPS = /^https:\/\//iu

function repositoryPath(repository) {
  if (typeof repository !== 'string' || !REPOSITORY.test(repository)) {
    throw new Error('--repository 必须是 owner/repo')
  }
  return repository.split('/').map(encodeURIComponent).join('/')
}

function https(value, label) {
  if (typeof value !== 'string' || !HTTPS.test(value)) throw new Error(`${label} 必须是 HTTPS 地址`)
  return value
}

async function verifyExisting(fetcher, url, entry) {
  const response = await fetcher(url, { redirect: 'follow' })
  if (!response.ok || response.body === null) throw new Error(`已有资产无法下载校验：${url}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  const sha = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
  if (bytes.length !== entry.archive.bytes || sha !== entry.archive.sha256) {
    throw new Error(`已有资产大小或 SHA-256 不符：${url}`)
  }
}

async function fetchWithRetry(fetcher, url, init, label) {
  let last
  for (let attempt = 0; attempt <= 2; attempt += 1) {
    const response = await fetcher(url, init)
    if (response.status !== 429 && response.status < 500) return response
    last = response
    await response.body?.cancel().catch(() => undefined)
    if (attempt < 2) await delay(500 * (attempt + 1))
  }
  throw new Error(`${label}失败（HTTP ${last?.status ?? 'unknown'}）`)
}

async function requestJson(fetcher, url, init, label) {
  const response = await fetchWithRetry(fetcher, url, init, label)
  if (!response.ok) throw new Error(`${label}失败（HTTP ${response.status}）`)
  return response.json()
}

function githubClient({ repository, token, fetcher, apiBase = 'https://api.github.com' }) {
  const repo = repositoryPath(repository)
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
  const releaseAt = tag => `${apiBase}/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`
  async function getRelease(tag) {
    const response = await fetchWithRetry(fetcher, releaseAt(tag), { headers }, '读取 GitHub 发行版')
    if (response.status === 404) return undefined
    if (!response.ok) throw new Error(`读取 GitHub 发行版失败（HTTP ${response.status}）`)
    return response.json()
  }
  async function createRelease(tag) {
    return requestJson(fetcher, `${apiBase}/repos/${repo}/releases`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag_name: tag, name: tag, draft: false, prerelease: false }),
    }, '创建 GitHub 发行版')
  }
  return {
    async ensureArchive({ tag, filename, file, entry }) {
      let release = await getRelease(tag)
      if (release === undefined) release = await createRelease(tag)
      const existing = Array.isArray(release.assets) ? release.assets.find(asset => asset?.name === filename) : undefined
      if (existing !== undefined) {
        if (existing.size !== entry.archive.bytes) throw new Error(`GitHub 同名资产大小不符：${filename}`)
        const existingUrl = https(existing.browser_download_url, 'GitHub 资产地址')
        await verifyExisting(fetcher, existingUrl, entry)
        return existingUrl
      }
      const uploadUrl = String(release.upload_url ?? '').replace(/\{.*$/u, '')
      if (uploadUrl === '') throw new Error('GitHub 发行版缺少 upload_url')
      const asset = await requestJson(fetcher, `${uploadUrl}?name=${encodeURIComponent(filename)}`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        body: readFileSync(file),
      }, '上传 GitHub 资产')
      return https(asset.browser_download_url, 'GitHub 资产地址')
    },
  }
}

function giteeClient({ repository, token, fetcher, apiBase = 'https://gitee.com/api/v5' }) {
  if (!token) throw new Error('发布到 Gitee 需要 GITEE_TOKEN')
  const repo = repositoryPath(repository)
  const base = `${apiBase}/repos/${repo}`
  const authQuery = `access_token=${encodeURIComponent(token)}`
  const releaseAt = tag => `${base}/releases/tags/${encodeURIComponent(tag)}?${authQuery}`
  async function getRelease(tag) {
    const response = await fetchWithRetry(fetcher, releaseAt(tag), undefined, '读取 Gitee 发行版')
    if (response.status === 404) return undefined
    if (!response.ok) throw new Error(`读取 Gitee 发行版失败（HTTP ${response.status}）`)
    return response.json()
  }
  async function createRelease(tag) {
    const body = new URLSearchParams({ access_token: token, tag_name: tag, name: tag })
    return requestJson(fetcher, `${base}/releases`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
    }, '创建 Gitee 发行版')
  }
  return {
    async ensureArchive({ tag, filename, file, entry }) {
      let release = await getRelease(tag)
      if (release === undefined) release = await createRelease(tag)
      const existing = Array.isArray(release.attach_files)
        ? release.attach_files.find(asset => asset?.name === filename || asset?.file_name === filename)
        : undefined
      if (existing !== undefined) {
        if (existing.size !== undefined && Number(existing.size) !== entry.archive.bytes) {
          throw new Error(`Gitee 同名附件大小不符：${filename}`)
        }
        const existingUrl = https(existing.browser_download_url ?? existing.download_url, 'Gitee 附件地址')
        await verifyExisting(fetcher, existingUrl, entry)
        return existingUrl
      }
      const form = new FormData()
      form.append('file', new Blob([readFileSync(file)]), filename)
      const uploaded = await requestJson(fetcher, `${base}/releases/${encodeURIComponent(release.id)}/attach_files?${authQuery}`, {
        method: 'POST', body: form,
      }, '上传 Gitee 附件')
      return https(uploaded.browser_download_url ?? uploaded.download_url, 'Gitee 附件地址')
    },
  }
}

export function createReleaseClient(platform, options) {
  if (platform === 'github') return githubClient(options)
  if (platform === 'gitcode') {
    return {
      async ensureArchive({ tag, filename, file, entry }) {
        const client = createGitCodeRelease({ repository: options.repository, tag, token: options.token }, options.fetcher)
        const url = await client.ensureArchive({ filename, body: readFileSync(file), entry })
        return https(url, 'GitCode 附件地址')
      },
    }
  }
  if (platform === 'gitee') return giteeClient(options)
  throw new Error('--platform 仅支持 github、gitcode、gitee')
}
