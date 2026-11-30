import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { fetchKnowledgeArchive, parseKnowledgeCatalog } from '../src/knowledge-catalog.ts'

const bytes = Buffer.from('fixture archive')
const sha256 = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const entry = {
  skill_id: 'kb-mcu-puya-demo', version: '1.0.0', title: '普冉 Demo', vendor: 'puya',
  target: { vendor: 'puya', series: 'DEMO', parts: ['DEMO-1'] },
  content_fingerprint: `sha256:${'a'.repeat(64)}`, archive: 'demo.zip', bytes: bytes.length,
  sha256, distribution: 'distributable', license: 'MIT', capabilities: ['tim'],
}
const catalog = (...skills: unknown[]) => ({ format: 'mcustudio-knowledge-catalog/0.1', skills })

it('keeps eligible releases and excludes local-only and escaping archives', () => {
  const releases = parseKnowledgeCatalog(catalog(entry, { ...entry, version: '1.1.0', distribution: 'local_only' },
    { ...entry, version: '1.2.0', archive: '../other.zip' }))
  expect(releases).toMatchObject([{ skillId: 'kb-mcu-puya-demo', version: '1.0.0', parts: ['DEMO-1'] }])
})

it('rejects two fingerprints for the same version', () => {
  expect(() => parseKnowledgeCatalog(catalog(entry, { ...entry, content_fingerprint: `sha256:${'b'.repeat(64)}` }))).toThrow(/版本冲突/u)
})

it('downloads only the expected bytes from a relative catalog URL', async () => {
  const [release] = parseKnowledgeCatalog(catalog(entry))
  const fetcher: typeof fetch = async (input, init) => {
    expect(String(input)).toBe('https://example.test/releases/demo.zip')
    expect(init?.redirect).toBe('error')
    return new Response(bytes)
  }
  const url = new URL('https://example.test/releases/catalog.json')
  const root = await mkdtemp(join(tmpdir(), 'knowledge-catalog-'))
  try {
    const output = join(root, 'output.zip')
    await fetchKnowledgeArchive(url, release!, output, fetcher)
    await expect(readFile(output)).resolves.toEqual(bytes)
    await expect(fetchKnowledgeArchive(url, release!, join(root, 'wrong.zip'), async () => new Response(Buffer.alloc(bytes.length)))).rejects.toThrow(/SHA-256/u)
    await expect(fetchKnowledgeArchive(url, release!, join(root, 'oversize.zip'), async () => new Response(Buffer.alloc(bytes.length + 1)))).rejects.toThrow(/大小/u)
  } finally { await rm(root, { recursive: true, force: true }) }
})
