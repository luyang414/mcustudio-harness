import { createHash } from 'node:crypto'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyLocalArchive, readLocalVendorCatalog } from '../src/vendor-sources/local.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function archive(bytes: Buffer) {
  return {
    archiveFormat: '7z' as const,
    sha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    bytes: bytes.length,
  }
}

function entry(version: string, path: string, bytes: Buffer) {
  return {
    assetId: 'puya.py32f072e',
    skillId: 'kb-mcu-puya-py32f072e',
    packageId: 'puya.py32f072e',
    kind: 'knowledge' as const,
    version,
    title: '普冉测试包',
    vendor: 'puya',
    distribution: 'local_only' as const,
    contentFingerprint: `sha256:${'a'.repeat(64)}`,
    target: { kind: 'mcu-series', vendor: 'puya', series: 'PY32F072E', parts: ['PY32F072R1BT7-E'] },
    contents: { documents: [], devicePacks: [] },
    tags: [],
    archive: { url: path, ...archive(bytes) },
  }
}

function fixture(catalogEntries: unknown[]) {
  const root = mkdtempSync(join(tmpdir(), 'local-vendor-'))
  roots.push(root)
  mkdirSync(join(root, 'knowledge'))
  writeFileSync(join(root, 'vendor-catalog.json'), JSON.stringify({
    format: 'mcustudio-vendor-catalog/1',
    vendor: { id: 'puya', name: '普冉' },
    generatedAt: '2026-12-09T00:00:00.000Z',
    entries: catalogEntries,
  }))
  return root
}

describe('local vendor catalog', () => {
  it('reads a local_only catalog and copies the verified archive', () => {
    const bytes = Buffer.from('abc')
    const root = fixture([entry('0.1.42', 'knowledge/a.7z', bytes)])
    writeFileSync(join(root, 'knowledge', 'a.7z'), bytes)
    const catalog = readLocalVendorCatalog(root)
    expect(catalog.vendor).toEqual({ id: 'puya', name: '普冉' })
    expect(catalog.entries).toHaveLength(1)
    const destination = join(root, 'copy.7z')
    copyLocalArchive(catalog, catalog.entries[0]!, destination)
    expect(createHash('sha256').update(readFileSync(destination)).digest('hex'))
      .toBe(createHash('sha256').update(bytes).digest('hex'))
  })

  it('rejects archive paths that escape the source directory', () => {
    const bytes = Buffer.from('abc')
    const root = fixture([entry('0.1.42', '../outside.7z', bytes)])
    expect(() => readLocalVendorCatalog(root)).toThrow(/附件信息无效|相对路径/u)
  })

  it('rejects a missing archive and a size mismatch', () => {
    const bytes = Buffer.from('abc')
    const root = fixture([entry('0.1.42', 'knowledge/missing.7z', bytes)])
    expect(() => readLocalVendorCatalog(root)).toThrow(/不存在/u)
    writeFileSync(join(root, 'knowledge', 'missing.7z'), 'ab')
    expect(() => readLocalVendorCatalog(root)).toThrow(/大小/u)
  })

  it('rejects symlinked archive files', () => {
    const bytes = Buffer.from('abc')
    const root = fixture([entry('0.1.42', 'knowledge/a.7z', bytes)])
    rmSync(join(root, 'knowledge'), { recursive: true })
    mkdirSync(join(root, 'knowledge'))
    const outside = join(root, 'outside.7z')
    writeFileSync(outside, bytes)
    try { symlinkSync(outside, join(root, 'knowledge', 'a.7z')) } catch { return }
    expect(() => readLocalVendorCatalog(root)).toThrow(/普通单链接/u)
  })

  it('rejects hardlinked archive files', () => {
    const bytes = Buffer.from('abc')
    const root = fixture([entry('0.1.42', 'knowledge/a.7z', bytes)])
    const outside = join(root, 'outside.7z')
    writeFileSync(outside, bytes)
    try { linkSync(outside, join(root, 'knowledge', 'a.7z')) } catch { return }
    expect(() => readLocalVendorCatalog(root)).toThrow(/普通单链接/u)
  })
})
