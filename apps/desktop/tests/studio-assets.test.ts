import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  fetchStudioAssetArchive,
  fetchStudioAssetCatalog,
  mergeStudioAssetRows,
  parseStudioAssetCatalog,
  type StudioAssetCatalogEntry,
} from '../src/studio-assets.ts'

const bytes = Buffer.from('fixture archive')
const sha256 = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const archive = {
  url: 'https://example.test/releases/demo.zip',
  archiveFormat: 'zip',
  sha256,
  bytes: bytes.length,
}
const template = {
  assetId: 'puya', kind: 'project-template', version: '0.1.0', title: '普冉模板', vendor: 'puya',
  contentFingerprint: `sha256:${'a'.repeat(64)}`, distribution: 'distributable', license: 'MIT',
  templateKind: 'starter', tags: ['mcu'],
  supports: [{ series: 'PY32F072E', part: 'PY32F072R1BT7-E', packageName: 'LQFP64', library: 'HAL', toolchain: 'MDK-ARM', sdkVersion: '1.1.2' }],
  archive,
}
const knowledge = {
  assetId: 'kb-mcu-puya-py32f072e', skillId: 'kb-mcu-puya-py32f072e', kind: 'knowledge', version: '0.1.23',
  title: 'PY32F072E 知识包', vendor: 'puya', contentFingerprint: `sha256:${'b'.repeat(64)}`,
  distribution: 'distributable', license: 'Vendor terms', category: 'MCU',
  target: { kind: 'mcu-series', vendor: 'puya', series: 'PY32F072E', parts: ['PY32F072R1BT7-E'] },
  contents: {
    documents: [{ kind: 'datasheet', title: 'PY32F072E 数据手册', version: '1.2' }],
    sdk: { version: '1.1.2', root: 'references/sources/sdk/PY32F072E_Firmware_V1.1.2' },
    devicePacks: [],
  },
  archive,
}
const catalog = (...entries: unknown[]) => ({ format: 'studio-asset-catalog/1', entries })

describe('studio-asset-catalog/1', () => {
  it('解析两种资源、跳过不可分发条目并保留支持组合和 contents', () => {
    const entries = parseStudioAssetCatalog(catalog(template, knowledge, { ...knowledge, version: '0.1.24', distribution: 'local_only' }))
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({
      assetId: 'puya', kind: 'project-template', templateKind: 'starter',
      supports: [{ part: 'PY32F072R1BT7-E', sdkVersion: '1.1.2' }],
    })
    expect(entries[1]).toMatchObject({
      kind: 'knowledge', skillId: 'kb-mcu-puya-py32f072e',
      contents: { sdk: { version: '1.1.2' }, documents: [{ kind: 'datasheet' }] },
    })
  })

  it('拒绝同版本不同指纹/摘要', () => {
    expect(() => parseStudioAssetCatalog(catalog(template, { ...template, contentFingerprint: `sha256:${'c'.repeat(64)}` })))
      .toThrow(/版本冲突/u)
  })

  it('合并已安装和在线条目，标记冲突和本地独占', () => {
    const entries = parseStudioAssetCatalog(catalog(template, knowledge))
    const rows = mergeStudioAssetRows(entries, {
      knowledge: [
        { skillId: 'kb-mcu-puya-py32f072e', version: '0.1.23', contentFingerprint: knowledge.contentFingerprint },
        { skillId: 'kb-mcu-puya-py32f072e', version: '0.1.24', contentFingerprint: `sha256:${'d'.repeat(64)}` },
      ],
      templates: [{ templateId: 'puya', version: '0.1.0', contentFingerprint: template.contentFingerprint }],
    })
    expect(rows.find(row => row.kind === 'project-template')).toMatchObject({ installed: true })
    expect(rows.find(row => row.kind === 'knowledge' && row.version === '0.1.23')).toMatchObject({ installed: true })
    expect(rows.find(row => row.kind === 'knowledge' && row.version === '0.1.24')).toMatchObject({ localOnly: true, installed: true })
    const conflict = mergeStudioAssetRows([entries[0]!], {
      templates: [{ templateId: 'puya', version: '0.1.0', contentFingerprint: `sha256:${'e'.repeat(64)}` }],
    })
    expect(conflict[0]).toMatchObject({ conflict: true })
  })

  it('下载跟随受限 HTTPS 重定向并校验大小/摘要', async () => {
    const [entry] = parseStudioAssetCatalog(catalog(template))
    const fetcher: typeof fetch = async (input, init) => {
      expect(init?.redirect).toBe('manual')
      if (String(input) === archive.url) {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.example.test/demo.zip' } })
      }
      expect(String(input)).toBe('https://cdn.example.test/demo.zip')
      return new Response(bytes)
    }
    const root = await mkdtemp(join(tmpdir(), 'studio-assets-'))
    try {
      const output = join(root, 'demo.zip')
      await fetchStudioAssetArchive(new URL('https://example.test/catalog.json'), entry!, output, fetcher)
      await expect(readFile(output)).resolves.toEqual(bytes)
      await expect(fetchStudioAssetArchive(new URL('https://example.test/catalog.json'), entry!, join(root, 'wrong.zip'),
        async () => new Response(Buffer.alloc(bytes.length)))).rejects.toThrow(/SHA-256/u)
      await expect(fetchStudioAssetArchive(new URL('https://example.test/catalog.json'), entry!, join(root, 'downgrade.zip'),
        async () => new Response(null, { status: 302, headers: { location: 'http://evil.test/demo.zip' } }))).rejects.toThrow(/HTTPS/u)
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  it('读取目录时同样支持受限重定向', async () => {
    const fetcher: typeof fetch = async (input, init) => {
      expect(init?.redirect).toBe('manual')
      if (String(input) === 'https://example.test/catalog.json') {
        return new Response(null, { status: 307, headers: { location: '/catalog-v1.json' } })
      }
      return new Response(JSON.stringify(catalog(template)))
    }
    const entries = await fetchStudioAssetCatalog(new URL('https://example.test/catalog.json'), fetcher)
    expect(entries).toHaveLength(1)
  })
})

export type { StudioAssetCatalogEntry }
