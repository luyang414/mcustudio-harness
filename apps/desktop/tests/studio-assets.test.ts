import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  fetchStudioAssetArchive,
  fetchStudioAssetCatalog,
  parseStudioAssetCatalog,
  type StudioAssetCatalogEntry,
} from '../src/studio-assets.ts'
import { mergeStudioAssetRows } from '../src/project-creation-ui.ts'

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
  it('仍可接收超过 15 秒才返回的在线目录', async () => {
    vi.useFakeTimers()
    try {
      const url = new URL('https://studio.example.test/app-api/studio-assets/v1/catalog')
      const fetcher: typeof fetch = async (_, init) => {
        await new Promise<void>(resolve => setTimeout(resolve, 20_000))
        init?.signal?.throwIfAborted()
        return Response.json(catalog(knowledge, template))
      }
      const result = fetchStudioAssetCatalog(url, fetcher)
      const assertion = expect(result).resolves.toHaveLength(2)
      await Promise.all([assertion, vi.runAllTimersAsync()])
    } finally { vi.useRealTimers() }
  })

  it('向后台声明支持两种归档格式，并保留 7z 格式', async () => {
    const url = new URL('https://studio.example.test/app-api/studio-assets/v1/catalog')
    const fetcher: typeof fetch = async input => {
      expect(new URL(String(input)).searchParams.get('archiveFormats')).toBe('7z,zip')
      return Response.json(catalog({ ...knowledge, archive: { ...archive, archiveFormat: '7z' } }, template))
    }
    const entries = await fetchStudioAssetCatalog(url, fetcher)
    expect(entries.map(entry => entry.archive.archiveFormat)).toEqual(['7z', 'zip'])
    expect(url.search).toBe('')
  })

  it('允许测试后台在 45 秒后返回目录', async () => {
    vi.useFakeTimers()
    try {
      const url = new URL('https://studio.example.test/app-api/studio-assets/v1/catalog')
      const result = fetchStudioAssetCatalog(url, async (_input, init) => new Promise<Response>((resolve, reject) => {
        const signal = init?.signal
        const timer = setTimeout(() => resolve(Response.json(catalog(template))), 45_000)
        signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(signal.reason)
        }, { once: true })
      }))
      const receipt = result.then(entries => entries.map(entry => entry.assetId), error => error)
      await vi.advanceTimersByTimeAsync(45_000)
      expect(await receipt).toEqual(['puya'])
    } finally { vi.useRealTimers() }
  })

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

  it('保留厂商显示名、SDK 库类型与工具链，并识别 STD 模板', () => {
    const sdk = { ...knowledge.contents.sdk, libraries: ['STD'], toolchains: ['IAR'] }
    const entries = parseStudioAssetCatalog(catalog(
      { ...template, supports: [{ ...template.supports[0], library: 'STD', toolchain: 'IAR' }] },
      { ...knowledge, vendorDisplayName: '厂商名', contents: { ...knowledge.contents, sdk } },
    ))
    expect(entries[0]?.supports?.[0]).toMatchObject({ library: 'STD', toolchain: 'IAR' })
    expect(entries[1]).toMatchObject({ vendorDisplayName: '厂商名', contents: { sdk } })
  })

  it('保留未声明器件 Pack 的工具链支持组合', () => {
    const mdk = { ...template.supports[0]!, devicePack: 'Puya.PY32F0xx_DFP.1.2.7' }
    const cmake = { ...template.supports[0]!, toolchain: 'CMake' }
    const iar = { ...template.supports[0]!, toolchain: 'IAR' }
    const standalone = { ...template.supports[0]!, toolchain: 'Makefile' }
    const [entry] = parseStudioAssetCatalog(catalog({ ...template, supports: [
      mdk, { ...cmake, devicePack: '' }, { ...iar, devicePack: ' ' }, standalone,
      { ...cmake, devicePack: 123 },
    ] }))
    expect(entry?.supports).toEqual([mdk, cmake, iar, standalone])
  })

  it('目录不接收仅限本机的发布记录或 file 附件', () => {
    const localCatalog = new URL('file:///fixtures/catalog.json')
    const input = catalog(
      { ...template, distribution: 'local_only', archive: { ...archive, url: './template.zip' } },
      { ...knowledge, distribution: 'local_only' },
    )
    expect(parseStudioAssetCatalog(input)).toEqual([])
    expect(parseStudioAssetCatalog(input, localCatalog)).toEqual([])
    expect(() => parseStudioAssetCatalog(catalog({ ...template, archive: { ...archive, url: 'file:///fixtures/template.zip' } })))
      .toThrow(/HTTPS/u)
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

  it('HTTP 200 中的业务错误保留后台错误码', async () => {
    const url = new URL('https://studio.example.test/app-api/studio-assets/v1/catalog')
    await expect(fetchStudioAssetCatalog(url, async () => Response.json({ code: 500, msg: 'The system is busy' })))
      .rejects.toThrow(/500.*The system is busy/u)
  })

  it('读取本机后台目录并解析同源附件，拒绝其他 HTTP 源', async () => {
    const url = new URL('http://localhost:8000/app-api/studio-assets/v1/catalog')
    const path = '/app-api/studio-assets/v1/releases/1/archive'
    const row = { ...template, archive: { ...archive, url: path } }
    const fetcher = vi.fn(async () => Response.json({ code: 200, data: catalog(row, { ...knowledge, distribution: 'local_only' }) }))
    const entries = await fetchStudioAssetCatalog(url, fetcher)
    expect(entries).toMatchObject([{ archive: { url: `http://localhost:8000${path}` } }])
    await expect(fetchStudioAssetCatalog(url, async () => Response.json(catalog({ ...row,
      archive: { ...archive, url: 'http://localhost:8001/archive' },
    })))).rejects.toThrow(/HTTPS/u)
  })

  it('仅从回环后台接收直接提供的 local_only ZIP', async () => {
    const url = new URL('http://localhost:8000/app-api/studio-assets/v1/catalog')
    const path = '/app-api/studio-assets/v1/releases/1/archive'
    const localTemplate = { ...template, distribution: 'local_only', archive: { ...archive, url: path } }
    const input = catalog(localTemplate, { ...localTemplate, version: '0.1.1', archive })
    const entries = parseStudioAssetCatalog(input, url)
    expect(entries).toMatchObject([{ archive: { url: `http://localhost:8000${path}` } }])
    expect(parseStudioAssetCatalog(input, new URL('https://studio.example.test/app-api/studio-assets/v1/catalog'))).toEqual([])
    const root = await mkdtemp(join(tmpdir(), 'studio-local-assets-'))
    try {
      await expect(fetchStudioAssetArchive(url, entries[0]!, join(root, 'redirect.zip'),
        async () => new Response(null, { status: 302, headers: { location: archive.url } }))).rejects.toThrow(/同源后台/u)
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  it.each(['http', 'https'])('读取 %s 网关的目录并下载同源附件', async (scheme) => {
    const base = `${scheme}://studio.example.test/stage-api`
    const url = new URL(`${base}/app-api/studio-assets/v1/catalog`)
    const path = '/app-api/studio-assets/v1/releases/1/archive'
    const expectedArchiveUrl = `${base}${path}`
    const row = { ...template, archive: { ...archive, url: path } }
    const entries = await fetchStudioAssetCatalog(url, async () => Response.json(catalog(row)))
    expect(entries).toMatchObject([{ archive: { url: expectedArchiveUrl } }])
    const root = await mkdtemp(join(tmpdir(), 'studio-gateway-assets-'))
    try {
      const output = join(root, 'demo.zip')
      await fetchStudioAssetArchive(url, entries[0]!, output, async (input) => {
        expect(String(input)).toBe(expectedArchiveUrl)
        return new Response(bytes)
      })
      await expect(readFile(output)).resolves.toEqual(bytes)
      await expect(fetchStudioAssetArchive(url, entries[0]!, join(root, 'redirect.zip'), async () =>
        new Response(null, { status: 302, headers: { location: 'http://other.example.test/demo.zip' } })))
        .rejects.toThrow(/HTTPS/u)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})

export type { StudioAssetCatalogEntry }
