import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fetchStudioAssetArchive, type StudioAssetCatalogEntry } from '../src/studio-assets.ts'
import { mergeStudioAssetRows } from '../src/project-creation-ui.ts'

const bytes = Buffer.from('fixture archive')
const sha256 = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const entry: StudioAssetCatalogEntry = {
  assetId: 'puya',
  kind: 'project-template',
  version: '0.1.0',
  title: '普冉模板',
  vendor: 'puya',
  contentFingerprint: `sha256:${'a'.repeat(64)}`,
  distribution: 'distributable',
  tags: [],
  archive: { url: 'https://example.test/demo.zip', archiveFormat: 'zip', sha256, bytes: bytes.length },
}

describe('studio asset archive', () => {
  it('下载跟随受限 HTTPS 重定向并校验大小/摘要', async () => {
    const fetcher: typeof fetch = async (input, init) => {
      expect(init?.redirect).toBe('manual')
      if (String(input) === entry.archive.url) {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.example.test/demo.zip' } })
      }
      expect(String(input)).toBe('https://cdn.example.test/demo.zip')
      return new Response(bytes)
    }
    const root = await mkdtemp(join(tmpdir(), 'studio-assets-'))
    try {
      const output = join(root, 'demo.zip')
      await fetchStudioAssetArchive(new URL('https://example.test/catalog.json'), entry, output, fetcher)
      await expect(readFile(output)).resolves.toEqual(bytes)
      await expect(fetchStudioAssetArchive(new URL('https://example.test/catalog.json'), entry, join(root, 'wrong.zip'),
        async () => new Response(Buffer.alloc(bytes.length)))).rejects.toThrow(/SHA-256/u)
      await expect(fetchStudioAssetArchive(new URL('https://example.test/catalog.json'), entry, join(root, 'downgrade.zip'),
        async () => new Response(null, { status: 302, headers: { location: 'http://evil.test/demo.zip' } }))).rejects.toThrow(/HTTPS/u)
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  it('合并在线条目与已安装状态并标记冲突', () => {
    const rows = mergeStudioAssetRows([entry], {
      templates: [{ templateId: 'puya', version: '0.1.0', contentFingerprint: entry.contentFingerprint }],
    })
    expect(rows[0]).toMatchObject({ installed: true })
    expect(mergeStudioAssetRows([entry], {
      templates: [{ templateId: 'puya', version: '0.1.0', contentFingerprint: `sha256:${'b'.repeat(64)}` }],
    })[0]).toMatchObject({ conflict: true })
  })
})
