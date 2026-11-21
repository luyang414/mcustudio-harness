import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { sha256Hex } from '../src/canonical.js'
import { KnowledgeReferences } from '../src/references.js'
import type { KnowledgeAssetStore } from '../src/store.js'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true }) })

it('searches installed series packages without registering a second bundle', async () => {
  const { preferences, hardwareFingerprint } = fixture()
  const payload = new Map<string, string>([
    ['evidence.json', JSON.stringify({ evidence: { rx: { source_ref: 'puya:rm', review: 'source_checked', locator: { kind: 'pdf', page_start: 601, page_end: 602 } } } })],
    ['documents/index.json', JSON.stringify({ documents: [{ source_ref: 'puya:rm', original: { mode: 'local_reference' } }], sections: [{ id: 'section:rx', source_ref: 'puya:rm', title: '字符接收', section_number: '32.3.3.2', evidence_ref: 'rx' }], guides: [] })],
    ['documents/chunks.jsonl', JSON.stringify({ chunk_id: 'rx', section_ref: 'section:rx', ordinal: 0, text: 'USART RXNE' }) + '\n'],
  ])
  const record = { id: 'puya.py32f072e', version: '0.6.0-review.1', content_fingerprint: hardwareFingerprint,
    format_version: 'mcu-kb/0.4', package: { family: 'PY32F072E' }, files: [...payload.keys()].map(path => ({ path })) }
  const store = { list: vi.fn(() => [record]), readUnifiedManifest: vi.fn(() => ({ status: 'ok', manifest: {
    inputs: [{ source_id: 'puya:rm', version: '0.2', fingerprint: hardwareFingerprint }],
  } })), readManagedFile: vi.fn((_: unknown, path: string) => {
    const bytes = payload.get(path)
    return bytes === undefined ? { status: 'error', message: 'missing' } : { status: 'ok', bytes: Buffer.from(bytes) }
  }) } as unknown as KnowledgeAssetStore
  const reader = new KnowledgeReferences(preferences, () => store)
  const [bundle] = await reader.list()
  expect(bundle).toMatchObject({ version: '0.6.0-review.1', hardwareFingerprint })
  const [hit] = await reader.search(bundle?.id, '字符接收', { hardwareFingerprint })
  expect(hit).toMatchObject({ title: '字符接收', location: '§32.3.3.2 字符接收 · PDF 第 601–602 页' })
  await expect(reader.open(hit?.ref)).resolves.toMatchObject({ original: 'missing', text: 'USART RXNE' })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mcu-reference-'))
  roots.push(root)
  const preferences = join(root, 'preferences')
  const bundle = join(root, 'bundle')
  mkdirSync(bundle)
  const original = Buffer.from('%PDF-1.7 fixture')
  const source = sha256Hex(original)
  const hardwareFingerprint = `sha256:${'a'.repeat(64)}`
  const line = JSON.stringify({ chunk_id: 'abc123', source_id: 'rm', source_sha256: source,
    section_slug: 'rx', title: '字符接收', text: 'USART RXNE and DR' }) + '\n'
  writeFileSync(join(bundle, 'original.pdf'), original)
  writeFileSync(join(bundle, 'chunks.jsonl'), line)
  const manifest = { series: 'PY32F072E', distribution: 'local_only', hardwareFingerprint,
    sources: { rm: { version: '0.2', fingerprint: `sha256:${source}`, original: 'original.pdf' } },
    retrieval: { path: 'chunks.jsonl', sha256: sha256Hex(Buffer.from(line)), count: 1 } }
  writeFileSync(join(bundle, 'manifest.json'), JSON.stringify(manifest))
  return { bundle, preferences, manifest, hardwareFingerprint }
}

it('registers a local bundle and resolves search and open through its fixed identity', async () => {
  const { bundle, preferences, hardwareFingerprint } = fixture()
  const registered = await new KnowledgeReferences(preferences).register(bundle)
  const reader = new KnowledgeReferences(preferences)
  expect(await reader.list()).toEqual([registered])
  const hits = await reader.search(registered.id, 'USART 字符接收', { hardwareFingerprint })
  expect(hits).toMatchObject([{ title: '字符接收', sourceVersion: '0.2', ref: { bundle: registered.id, chunk: 'abc123' } }])
  await expect(reader.open(hits[0]?.ref)).resolves.toMatchObject({ text: 'USART RXNE and DR', original: 'available' })
  await expect(reader.search(registered.id, '不存在')).resolves.toEqual([])
  await expect(reader.search(registered.id, 'USART', { hardwareFingerprint: 'different' })).rejects.toThrow('reference_out_of_scope')
  rmSync(join(bundle, 'original.pdf'))
  await expect(reader.open(hits[0]?.ref)).resolves.toMatchObject({ original: 'missing' })
  writeFileSync(join(bundle, 'chunks.jsonl'), '{}\n')
  await expect(reader.open(hits[0]?.ref)).rejects.toThrow('reference_corrupt')
})

it('rejects arbitrary paths and refuses to relabel an old reference after publication', async () => {
  const { bundle, preferences, manifest } = fixture()
  const reader = new KnowledgeReferences(preferences)
  const registered = await reader.register(bundle)
  await expect(reader.open({ bundle: registered.id, chunk: '../manifest.json' })).rejects.toThrow('invalid_reference_request')
  writeFileSync(join(bundle, 'manifest.json'), JSON.stringify({ ...manifest, version: '2' }))
  await expect(reader.search(registered.id, 'USART')).rejects.toThrow('reference_version_unavailable')
})
