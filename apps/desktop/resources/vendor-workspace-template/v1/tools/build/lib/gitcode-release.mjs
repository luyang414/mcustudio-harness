import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const repositoryPattern = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/iu
const segmentPattern = /^[a-z0-9][a-z0-9._+-]*$/iu
const redirects = new Set([301, 302, 303, 307, 308])

function httpsUrl(value, label, base) {
  const url = URL.parse(value, base)
  if (!url || url.protocol !== 'https:' || url.username || url.password) {
    throw new Error(label + '必须使用 HTTPS')
  }
  return url
}

async function fetchDownload(fetcher, url, signal) {
  for (let i = 0; i <= 4; i += 1) {
    const response = await fetcher(url, { redirect: 'manual', signal })
    if (!redirects.has(response.status)) return response
    const location = response.headers.get('location')
    await response.body?.cancel()
    if (!location) throw new Error('GitCode 附件下载重定向缺少地址')
    url = httpsUrl(location, 'GitCode 附件下载地址', url)
  }
  throw new Error('GitCode 附件下载重定向次数过多')
}

async function verifyDownload(fetcher, url, expected, allowPropagation) {
  for (const wait of allowPropagation ? [0, 1000, 2000, 4000] : [0]) {
    if (wait) await delay(wait)
    const response = await fetchDownload(fetcher, url, AbortSignal.timeout(120_000))
    if (response.status === 404 && allowPropagation && wait !== 4000) {
      await response.body?.cancel()
      continue
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new Error('GitCode 附件无法匿名下载（HTTP ' + response.status + '）')
    }

    const hash = createHash('sha256')
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.byteLength
      if (bytes > expected.bytes) throw new Error('GitCode 同名附件大小不符，请升版本后上传')
      hash.update(chunk)
    }
    if (bytes !== expected.bytes || 'sha256:' + hash.digest('hex') !== expected.sha256) {
      throw new Error('GitCode 同名附件大小或 SHA-256 不符，请升版本后上传')
    }
    return
  }
}

export function createGitCodeRelease({ repository, tag, token }, fetcher = fetch) {
  if (!repositoryPattern.test(repository ?? '') || repository.split('/').some(part => part === '.' || part === '..')) {
    throw new Error('GITCODE_REPOSITORY 必须是 GitCode 的 owner/repo')
  }
  if (!segmentPattern.test(tag ?? '')) throw new Error('GITCODE_RELEASE_TAG 必须是已有的发行版 Tag')
  const repoPath = repository.split('/').map(encodeURIComponent).join('/')
  const releaseUrl = 'https://api.gitcode.com/api/v5/repos/' + repoPath + '/releases/' + encodeURIComponent(tag)

  function archiveUrl(filename) {
    return 'https://gitcode.com/' + repoPath + '/releases/download/' + encodeURIComponent(tag) + '/' + encodeURIComponent(filename)
  }

  async function ensureArchive({ filename, body, entry }) {
    const releaseRequest = new URL(releaseUrl)
    if (token) releaseRequest.searchParams.set('access_token', token)
    const response = await fetcher(releaseRequest, { redirect: 'error', signal: AbortSignal.timeout(30_000) })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('无法读取 GitCode 发行版 ' + tag + '（HTTP ' + response.status + '），请检查仓库是否公开及 Tag 是否已发布')
    }
    const release = await response.json()
    if (release?.tag_name !== tag || !Array.isArray(release.assets)) throw new Error('GitCode 发行版响应无效')
    const existing = release.assets.some(file => file?.name === filename)
    if (!existing) {
      if (!token) throw new Error('上传新附件需要设置 GITCODE_TOKEN')
      const request = new URL(releaseUrl + '/upload_url')
      request.searchParams.set('access_token', token)
      request.searchParams.set('file_name', filename)
      const signed = await fetcher(request, { redirect: 'error', signal: AbortSignal.timeout(30_000) })
      if (!signed.ok) {
        await signed.body?.cancel()
        throw new Error('GitCode 获取上传地址失败（HTTP ' + signed.status + '），请检查令牌及项目写权限')
      }
      const target = await signed.json()
      const address = httpsUrl(target?.url, 'GitCode 签发的上传地址')
      if (!target.headers || typeof target.headers !== 'object' || Array.isArray(target.headers)) {
        throw new Error('GitCode 上传地址缺少签发请求头')
      }
      const uploaded = await fetcher(address, {
        method: 'PUT', headers: target.headers, body, redirect: 'error', signal: AbortSignal.timeout(300_000),
      })
      await uploaded.body?.cancel()
      if (!uploaded.ok) throw new Error('GitCode 附件上传失败（HTTP ' + uploaded.status + '）')
    }

    const url = archiveUrl(filename)
    await verifyDownload(fetcher, new URL(url), entry.archive, !existing)
    return url
  }

  return { archiveUrl, ensureArchive }
}
