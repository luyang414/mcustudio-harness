import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { VendorCatalogRegistry, VendorSourceStore, resolveVendorCatalogUrl } from '../src/vendor-sources/index.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function sha256(bytes: Buffer) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

function localCatalog({ version = '0.1.42', fingerprint = `sha256:${'a'.repeat(64)}`, text = 'abc' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'vendor-registry-'))
  roots.push(root)
  const bytes = Buffer.from(text)
  mkdirSync(join(root, 'knowledge'))
  writeFileSync(join(root, 'knowledge', 'a.7z'), bytes)
  writeFileSync(join(root, 'vendor-catalog.json'), JSON.stringify({
    format: 'mcustudio-vendor-catalog/1',
    vendor: { id: 'puya', name: '普冉' },
    entries: [{
      assetId: 'puya.py32f072e', skillId: 'kb-mcu-puya-py32f072e', packageId: 'puya.py32f072e',
      kind: 'knowledge', version, title: '普冉测试包', vendor: 'puya',
      distribution: 'local_only', contentFingerprint: fingerprint,
      target: { kind: 'mcu-series', vendor: 'puya', series: 'PY32F072E', parts: ['PY32F072R1BT7-E'] },
      contents: { documents: [], devicePacks: [] }, tags: [],
      archive: { url: 'knowledge/a.7z', archiveFormat: '7z', sha256: sha256(bytes), bytes: bytes.length },
    }],
  }))
  return root
}

describe('vendor source store', () => {
  it('adds, updates and removes sources with an incremented revision', () => {
    const root = mkdtempSync(join(tmpdir(), 'vendor-store-'))
    roots.push(root)
    const store = new VendorSourceStore(root)
    expect(store.read()).toMatchObject({ revision: 0, sources: [] })
    const source = store.add({ kind: 'directory', location: localCatalog(), label: '本地' })
    expect(store.read()).toMatchObject({ revision: 1, sources: [{ id: source.id, enabled: true }] })
    store.update(source.id, { enabled: false })
    expect(store.read().sources[0]).toMatchObject({ id: source.id, enabled: false })
    store.remove(source.id)
    expect(store.read()).toMatchObject({ revision: 3, sources: [] })
  })
})

describe('vendor source resolver', () => {
  it('resolves a GitHub repository to its vendor catalog', async () => {
    const fetcher = async (url: URL | RequestInfo) => {
      expect(String(url)).toBe('https://raw.githubusercontent.com/owner/repo/HEAD/vendor.json')
      return Response.json({ publish: { catalog: 'vendor-catalog.json' } })
    }
    await expect(resolveVendorCatalogUrl('https://github.com/owner/repo', fetcher as typeof fetch))
      .resolves.toMatchObject({ href: 'https://raw.githubusercontent.com/owner/repo/HEAD/vendor-catalog.json' })
  })

  it('resolves GitCode and Gitee repositories with their raw URL formats', async () => {
    const gitcode = async (url: URL | RequestInfo) => {
      expect(String(url)).toBe('https://raw.gitcode.com/owner/repo/raw/HEAD/vendor.json')
      return Response.json({ publish: { catalog: 'vendor-catalog.json' } })
    }
    await expect(resolveVendorCatalogUrl('https://gitcode.com/owner/repo', gitcode as typeof fetch))
      .resolves.toMatchObject({ href: 'https://raw.gitcode.com/owner/repo/raw/HEAD/vendor-catalog.json' })
    const gitee = async (url: URL | RequestInfo) => {
      expect(String(url)).toBe('https://gitee.com/owner/repo/raw/HEAD/vendor.json')
      return Response.json({ publish: { catalog: 'vendor-catalog.json' } })
    }
    await expect(resolveVendorCatalogUrl('https://gitee.com/owner/repo', gitee as typeof fetch))
      .resolves.toMatchObject({ href: 'https://gitee.com/owner/repo/raw/HEAD/vendor-catalog.json' })
  })
})

describe('vendor catalog registry', () => {
  it('aggregates a local source and downloads its archive', async () => {
    const catalogRoot = localCatalog()
    const root = mkdtempSync(join(tmpdir(), 'vendor-registry-home-'))
    roots.push(root)
    const store = new VendorSourceStore(root)
    const source = store.add({ kind: 'directory', location: catalogRoot, label: '本地' })
    const registry = new VendorCatalogRegistry(store)
    const view = await registry.refresh()
    expect(view.sources).toMatchObject([{ sourceId: source.id, vendor: 'puya', vendorName: '普冉', status: 'ok', entryCount: 1 }])
    expect(view.entries[0]).toMatchObject({ assetId: 'puya.py32f072e', vendorDisplayName: '普冉', sourceIds: [source.id] })
    const entry = await registry.find({ kind: 'knowledge', skillId: 'kb-mcu-puya-py32f072e', version: '0.1.42', contentFingerprint: `sha256:${'a'.repeat(64)}` })
    expect(entry?.sourceIds).toEqual([source.id])
    const destination = join(root, 'copy.7z')
    await registry.downloadArchive(entry!, destination)
    expect(readFileSync(destination).toString()).toBe('abc')
  })

  it('marks same version with different fingerprints as a conflict', async () => {
    const first = localCatalog()
    const second = localCatalog({ fingerprint: `sha256:${'b'.repeat(64)}`, text: 'different' })
    const root = mkdtempSync(join(tmpdir(), 'vendor-registry-home-'))
    roots.push(root)
    const store = new VendorSourceStore(root)
    store.add({ kind: 'directory', location: first, label: '源一' })
    store.add({ kind: 'directory', location: second, label: '源二' })
    const view = await new VendorCatalogRegistry(store).refresh()
    expect(view.entries).toHaveLength(2)
    expect(view.entries.every(entry => entry.conflict === true)).toBe(true)
  })

  it('merges the same fingerprint from multiple sources', async () => {
    const first = localCatalog()
    const second = localCatalog()
    const root = mkdtempSync(join(tmpdir(), 'vendor-registry-home-'))
    roots.push(root)
    const store = new VendorSourceStore(root)
    const firstSource = store.add({ kind: 'directory', location: first, label: '源一' })
    const secondSource = store.add({ kind: 'directory', location: second, label: '源二' })
    const view = await new VendorCatalogRegistry(store).refresh(true)
    expect(view.entries).toHaveLength(1)
    expect(view.entries[0]?.sourceIds).toEqual([firstSource.id, secondSource.id])
    expect(view.entries[0]?.conflict).not.toBe(true)
  })

  it('keeps one failing source isolated from a healthy source', async () => {
    const healthy = localCatalog()
    const root = mkdtempSync(join(tmpdir(), 'vendor-registry-home-'))
    roots.push(root)
    const store = new VendorSourceStore(root)
    store.add({ kind: 'directory', location: healthy, label: '正常源' })
    store.add({ kind: 'https', location: 'https://127.0.0.1/vendor.json', label: '坏源' })
    const view = await new VendorCatalogRegistry(store).refresh(true)
    expect(view.sources.some(source => source.status === 'ok' && source.label === '正常源')).toBe(true)
    expect(view.sources.some(source => source.status === 'error' && source.label === '坏源')).toBe(true)
    expect(view.entries).toHaveLength(1)
  })
})
