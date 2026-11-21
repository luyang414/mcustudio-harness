import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { KnowledgeAssetStore, sha256Hex } from '../src/index.ts'
import { cleanupTemps, FIXED_NOW, temp } from './helpers.ts'

afterEach(cleanupTemps)

const source = { source_id: 'puya:rm', kind: 'pdf', version: '0.2' }
const scope = 'puya:series'
const evidence = 'puya:page'
const pdfPath = 'documents/originals/manual.pdf'
const sectionPath = 'documents/sections/rm/uart.md'
const encoded = (value: unknown): Buffer => Buffer.from(JSON.stringify(value))
const fingerprint = (jcs: string): string => 'sha256:' + sha256Hex(Buffer.from(jcs))

function fixture(options: { badChunk?: boolean; badAsset?: boolean; extraFile?: boolean; additionalDocuments?: number } = {}) {
  const directory = temp('kb-unified-source-')
  const pdf = Buffer.from('%PDF-1.4\n\u0000fixture')
  const input = {
    ...source, distribution: 'local_only', fingerprint: 'sha256:' + sha256Hex(pdf), license: 'unknown',
    publisher: 'Puya', title: 'Manual',
  }
  const paths: Record<string, Buffer> = {
    'NOTICE.md': Buffer.from('Local only'),
    'coverage.json': encoded({ gaps: [], records: ['documents', 'system'].map(section_ref => ({
      section_ref, scope_ref: scope, capability: 'fixture', status: 'complete', gap_refs: [],
    })) }),
    'documents/chunks.jsonl': Buffer.from(JSON.stringify({
      chunk_id: 'chunk', section_ref: options.badChunk ? 'missing' : 'uart', ordinal: 0, text: 'UART',
    }) + '\n'),
    'documents/index.json': encoded({
      documents: [{ source_ref: source.source_id, scope_refs: [scope], original: { mode: 'bundled', path: pdfPath } }],
      sections: [{ id: 'uart', source_ref: source.source_id, title: 'UART', slug: 'uart', path: sectionPath, evidence_ref: evidence }],
      guides: [],
    }),
    [pdfPath]: pdf,
    [sectionPath]: Buffer.from('# UART'),
    'documents/sections/rm/assets/timing.png': Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    'evidence.json': encoded({
      evidence: { [evidence]: { id: evidence, source_ref: source.source_id, locator: { kind: 'pdf', page_start: 2, page_end: 3 }, review: 'verified' } },
    }),
    'system/core.json': encoded({ scope: { scope_id: scope }, scopes: [] }),
    'system/dialect.json': encoded({}),
  }
  for (let index = 0; index < (options.additionalDocuments ?? 0); index++) {
    paths[`documents/sections/rm/section-${index}.md`] = Buffer.from('# Additional section')
  }
  const files = Object.entries(paths).sort(([a], [b]) => a < b ? -1 : 1).map(([path, bytes]) => ({
    bytes: bytes.length, path, sha256: sha256Hex(bytes),
  }))
  const systemFiles = ['system/core.json', 'system/dialect.json']
  const sections = [
    { id: 'documents', kind: 'documents', files: Object.keys(paths).filter(path => path.startsWith('documents/')).sort() },
    { id: 'system', kind: 'system', files: systemFiles },
  ].map(section => ({ ...section, schema: 'fixture/0.1', coverage: 'complete', scope_refs: [scope], source_refs: [source.source_id] }))
  const child = {
    dependency_refs: [], files: systemFiles, id: 'puya.hardware', kind: 'hardware',
    scope_refs: [scope], sections: ['system'], source_refs: [source.source_id], version: '1.0.0',
  }
  const childRef = {
    ...child,
    content_fingerprint: options.badAsset ? 'sha256:' + '0'.repeat(64) : fingerprint(JSON.stringify({
      ...child, files: files.filter(file => systemFiles.includes(file.path)),
      source_refs: [{ fingerprint: input.fingerprint, kind: source.kind, source_id: source.source_id, version: source.version }],
    })),
  }
  // Independent JCS fixture serializer, including UTF-16 key ordering.
  const jcs = (value: unknown): string => {
    if (Array.isArray(value)) return '[' + value.map(jcs).join(',') + ']'
    if (value !== null && typeof value === 'object') {
      const object = value as Record<string, unknown>
      return '{' + Object.keys(object).sort().map(key => JSON.stringify(key) + ':' + jcs(object[key])).join(',') + '}'
    }
    return JSON.stringify(value)
  }
  const manifest = {
    package: { id: 'puya.fixture', version: '1.0.0', vendor: 'Puya', series: 'Fixture' },
    format_version: 'mcu-kb/0.4', structure_profile: 'mcu-kb-series/0.4', query_contract: 'mcu-kb-query/0.3',
    files, sections, assets: [childRef], inputs: [input], dependencies: [], distribution: 'local_only', notice: 'NOTICE.md',
  }
  for (const [path, bytes] of Object.entries(paths)) {
    const target = join(directory, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, bytes)
  }
  if (options.extraFile) writeFileSync(join(directory, 'unlisted.json'), '{}')
  writeFileSync(join(directory, 'manifest.json'), encoded({
    ...manifest, files: [...files].reverse(), sections: [...sections].reverse(), content_fingerprint: fingerprint(jcs(manifest)),
  }))
  return { directory, childRef, pdf, root: temp('kb-unified-store-') }
}

it('preflights, commits, and reopens a versioned series with verified references', async () => {
  const { directory, childRef, pdf, root } = fixture()
  const store = KnowledgeAssetStore.open({ root })
  const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: directory })
  expect(plan.issues).toEqual([])
  expect(plan.action).toBe('install')
  const receipt = await store.commitImport({
    candidate_id: plan.candidate_id, plan_digest: plan.plan_digest,
    confirmation: { confirmed: true, confirmed_at: FIXED_NOW().toISOString(), confirmed_by: 'test' },
  })
  expect(receipt.status).toBe('installed')
  const reopened = KnowledgeAssetStore.open({ root })
  const ref = receipt.ref!
  expect(reopened.list('hardware')[0]).toMatchObject({ assets: [childRef], package: { series: 'Fixture' } })
  expect(reopened.readUnifiedManifest(ref)).toMatchObject({ status: 'ok', manifest: { inputs: [source] } })
  expect(reopened.resolveEmbeddedAsset(ref, 'hardware', childRef)).toMatchObject({ status: 'ok', asset: childRef })
  expect(reopened.resolveEmbeddedAsset(ref, 'ruleset', childRef)).toMatchObject({ status: 'error', code: 'reference_missing' })
  expect(reopened.readEvidence(ref, evidence)).toMatchObject({
    status: 'ok', source: { id: source.source_id }, evidence: { typed_locator: { kind: 'pdf', page_start: 2 } },
    original: { available: true },
  })
  expect(reopened.readBundledOriginal(ref, source.source_id, { offset: 1, maxBytes: 4 })).toMatchObject({
    status: 'ok', bytes: pdf.subarray(1, 5), next_offset: 5, integrity: 'verified',
  })
  expect(reopened.verifyAsset(ref)).toMatchObject({ status: 'ok', checked_files: 10 })
  writeFileSync(join(root, receipt.managed_location!, sectionPath), '# BAD!')
  expect(reopened.readManagedFile(ref, sectionPath)).toMatchObject({ status: 'error', code: 'asset_corrupt' })
  expect(reopened.verifyAsset(ref).status).toBe('corrupt')
})

it('supports over a thousand document files and honors an explicit lower limit', async () => {
  const { directory, root } = fixture({ additionalDocuments: 1024 })
  const limited = KnowledgeAssetStore.open({ root, limits: { maxFiles: 512 } })
  const rejected = await limited.preflightImport({ kind: 'hardware', sourceDirectory: directory })
  expect(rejected.action).toBe('rejected')
  expect(rejected.issues[0]?.code).toBe('too_many_files')

  const store = KnowledgeAssetStore.open({ root })
  const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: directory })
  expect(plan.issues).toEqual([])
  expect(plan.staged_files).toBe(1034)
  const receipt = await store.commitImport({
    candidate_id: plan.candidate_id, plan_digest: plan.plan_digest,
    confirmation: { confirmed: true, confirmed_at: FIXED_NOW().toISOString(), confirmed_by: 'test' },
  })
  expect(receipt.status).toBe('installed')
  expect(store.verifyAsset(receipt.ref!)).toMatchObject({ status: 'ok', checked_files: 1034 })
})

it.each([
  [{ badChunk: true }, 'reference_missing'],
  [{ badAsset: true }, 'content_fingerprint_mismatch'],
  [{ extraFile: true }, 'unexpected_entry'],
] as const)('rejects a malformed series candidate %j', async (options, code) => {
  const { directory, root } = fixture(options)
  const store = KnowledgeAssetStore.open({ root })
  const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: directory })
  expect(plan.action).toBe('rejected')
  expect(plan.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code })]))
  expect(store.list('hardware')).toEqual([])
})
