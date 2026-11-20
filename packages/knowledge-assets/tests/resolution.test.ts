import { rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { KnowledgeAssetError, KnowledgeAssetStore, createKnowledgeRelease, parseKnowledgeRelease, sha256Hex } from '../src/index.ts'
import {
  SYNTHETIC_EVIDENCE_ID,
  SYNTHETIC_SOURCE_ID,
  SYNTHETIC_SOURCE_TEXT,
  buildSyntheticHardwarePackage,
  installSyntheticPackage,
  tamperFile,
} from '../src/testing/index.ts'
import { cleanupTemps, counterInstalls, FIXED_NOW, temp } from './helpers.ts'

afterEach(() => {
  cleanupTemps()
})

function storeAt(root: string): KnowledgeAssetStore {
  return KnowledgeAssetStore.open({ root, now: FIXED_NOW, installId: counterInstalls(), validateDataSchema: false })
}

async function fixture() {
  const root = temp('kb-root-')
  const workspace = temp('kb-src-')
  const originals = temp('kb-original-')
  const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
  const store = storeAt(root)
  const { receipt } = await installSyntheticPackage(store, built.directory, 'hardware')
  return { root, workspace, originals, built, store, receipt }
}

describe('fixed triple resolution', () => {
  it('resolves only the exact installed triple', async () => {
    const { built, store, receipt } = await fixture()
    const resolved = store.resolve(built.ref)
    expect(resolved.status).toBe('ok')
    if (resolved.status === 'ok') {
      expect(resolved.location).toBe('hardware/puya.demo/1.0.0')
      expect(resolved.integrity).toBe('index')
      expect(resolved.record.files).toHaveLength(6)
    }
    const wrongFingerprint = store.resolve({ ...built.ref, content_fingerprint: `sha256:${'c'.repeat(64)}` })
    expect(wrongFingerprint.status).toBe('error')
    if (wrongFingerprint.status === 'error') expect(wrongFingerprint.code).toBe('asset_unavailable')
    const wrongVersion = store.resolve({ ...built.ref, version: '9.9.9' })
    expect(wrongVersion.status).toBe('error')
    expect(store.get(receipt.ref!)).toBeDefined()
    expect(store.get({ ...built.ref, content_fingerprint: `sha256:${'d'.repeat(64)}` })).toBeUndefined()
  })

  it('reports unavailable and corrupt states without falling back to another version', async () => {
    const { root, built, store } = await fixture()
    expect(store.verifyAsset({ ...built.ref, version: '2.0.0' }).status).toBe('unavailable')
    tamperFile(join(root, 'hardware', 'puya.demo', '1.0.0'), 'system/core.json', 'not json\n')
    expect(store.resolve(built.ref, { verify: 'content' }).status).toBe('error')
    expect(store.resolve(built.ref).status).toBe('ok')
  })

  it('resolves a project release independently of an unavailable SDK binding', async () => {
    const { built, store } = await fixture()
    const hardwareOnly = createKnowledgeRelease({ hardware: built.ref, createdAt: '2026-11-20T00:00:00.000Z' })
    const ok = store.resolveRelease(hardwareOnly)
    expect(ok.status).toBe('ok')
    expect(ok.sdk_binding.status).toBe('absent')

    const missingBinding = createKnowledgeRelease({
      hardware: built.ref,
      sdkBinding: { id: 'demo-sdk-binding', version: '9.9.9', content_fingerprint: `sha256:${'e'.repeat(64)}` },
      createdAt: '2026-11-20T00:00:00.000Z',
    })
    const degraded = store.resolveRelease(missingBinding)
    expect(degraded.status).toBe('degraded')
    expect(degraded.hardware.status).toBe('ok')
    expect(degraded.sdk_binding.status).toBe('error')
    expect(degraded.issues.map(issue => issue.code)).toContain('asset_unavailable')

    const missingHardware = createKnowledgeRelease({
      hardware: { ...built.ref, version: '9.9.9' },
      createdAt: '2026-11-20T00:00:00.000Z',
    })
    expect(store.resolveRelease(missingHardware).status).toBe('unavailable')
  })

  it('detects a rewritten knowledge release', async () => {
    const { built, store } = await fixture()
    const release = createKnowledgeRelease({ hardware: built.ref, createdAt: '2026-11-20T00:00:00.000Z' })
    expect(parseKnowledgeRelease(JSON.parse(JSON.stringify(release)))).toEqual(release)
    expect(() => parseKnowledgeRelease({ ...release, hardware: { ...built.ref, version: '2.0.0' } }))
      .toThrow(expect.objectContaining({ code: 'invalid_release' }))
    expect(() => store.resolveRelease({ ...release, release_id: `sha256:${'f'.repeat(64)}` }))
      .toThrow(KnowledgeAssetError)
  })
})

describe('managed evidence and originals', () => {
  it('returns the source locator even when the original is not registered or missing', async () => {
    const { built, store, originals } = await fixture()
    const before = store.readEvidence(built.ref, SYNTHETIC_EVIDENCE_ID)
    expect(before.status).toBe('ok')
    if (before.status !== 'ok') return
    expect(before.evidence.locator).toBe('USART1_TX L42-L44')
    expect(before.evidence.review).toBe('source_checked')
    expect(before.source?.title).toBe('Synthetic demo datasheet')
    expect(before.original).toEqual({ available: false, reason: 'not_registered' })

    const originalPath = join(originals, 'demo-datasheet.md')
    writeFileSync(originalPath, SYNTHETIC_SOURCE_TEXT, 'utf8')
    store.registerSourceOriginal({ source_id: SYNTHETIC_SOURCE_ID, path: originalPath, sha256: sha256Hex(Buffer.from(SYNTHETIC_SOURCE_TEXT, 'utf8')) })
    const registered = store.readEvidence(built.ref, SYNTHETIC_EVIDENCE_ID)
    expect(registered.status).toBe('ok')
    if (registered.status !== 'ok') return
    expect(registered.original.available).toBe(true)
    expect(registered.original.sha256).toMatch(/^[a-f0-9]{64}$/u)

    rmSync(originalPath)
    const missing = store.readEvidence(built.ref, SYNTHETIC_EVIDENCE_ID)
    expect(missing.status).toBe('ok')
    if (missing.status !== 'ok') return
    expect(missing.evidence.locator).toBe('USART1_TX L42-L44')
    expect(missing.original).toEqual({ available: false, reason: 'source_missing' })
  })

  it('rejects unknown evidence ids and undeclared managed files', async () => {
    const { built, store } = await fixture()
    const unknown = store.readEvidence(built.ref, 'demo:ev-missing')
    expect(unknown.status).toBe('error')
    if (unknown.status === 'error') expect(unknown.code).toBe('reference_missing')
    const undeclared = store.readManagedFile(built.ref, 'system/unlisted.json')
    expect(undeclared.status).toBe('error')
    if (undeclared.status === 'error') expect(undeclared.code).toBe('reference_missing')
    const tooLarge = store.readManagedFile(built.ref, 'system/core.json', { maxBytes: 8 })
    expect(tooLarge.status).toBe('error')
    if (tooLarge.status === 'error') expect(tooLarge.code).toBe('too_large')
    const evidence = store.readManagedFile(built.ref, 'evidence.json')
    expect(evidence.status).toBe('ok')
    if (evidence.status === 'ok') expect(evidence.integrity).toBe('verified')
  })

  it('registers, pages and verifies a source original through an opaque id', async () => {
    const { built, store, originals } = await fixture()
    const originalPath = join(originals, 'datasheet.md')
    writeFileSync(originalPath, SYNTHETIC_SOURCE_TEXT, 'utf8')
    const record = store.registerSourceOriginal({ source_id: SYNTHETIC_SOURCE_ID, path: originalPath, sha256: sha256Hex(Buffer.from(SYNTHETIC_SOURCE_TEXT, 'utf8')) })
    expect(record.bytes).toBe(Buffer.byteLength(SYNTHETIC_SOURCE_TEXT, 'utf8'))
    const page = store.readSourceOriginal(SYNTHETIC_SOURCE_ID, { offset: 0, maxBytes: 10 })
    expect(page.status).toBe('ok')
    if (page.status === 'ok') {
      expect(page.bytes.toString('utf8')).toBe(SYNTHETIC_SOURCE_TEXT.slice(0, 10))
      expect(page.next_offset).toBe(10)
      expect(page.integrity).toBe('verified')
    }
    const rest = store.readSourceOriginal(SYNTHETIC_SOURCE_ID, { offset: 10, maxBytes: 4096 })
    expect(rest.status).toBe('ok')
    if (rest.status === 'ok') expect(rest.bytes.toString('utf8')).toBe(SYNTHETIC_SOURCE_TEXT.slice(10))

    tamperFile(originals, 'datasheet.md', SYNTHETIC_SOURCE_TEXT.replace('Synthetic', 'Tampered!'))
    const mismatch = store.readSourceOriginal(SYNTHETIC_SOURCE_ID)
    expect(mismatch.status).toBe('error')
    if (mismatch.status === 'error') expect(mismatch.code).toBe('file_sha256_mismatch')
    // A same-size rewrite is invisible to the cheap stat probe; digest verification catches it.
    expect(store.readEvidence(built.ref, SYNTHETIC_EVIDENCE_ID, { verifyOriginal: 'digest' }))
      .toMatchObject({ status: 'ok', original: { available: false, reason: 'file_sha256_mismatch' } })
    expect(store.readEvidence(built.ref, SYNTHETIC_EVIDENCE_ID)).toMatchObject({ status: 'ok', original: { available: true } })

    expect(store.unregisterSourceOriginal(SYNTHETIC_SOURCE_ID)).toBe(true)
    expect(store.unregisterSourceOriginal(SYNTHETIC_SOURCE_ID)).toBe(false)
    const gone = store.readSourceOriginal(SYNTHETIC_SOURCE_ID)
    expect(gone.status).toBe('error')
    if (gone.status === 'error') expect(gone.code).toBe('source_missing')
  })

  it('rejects unsafe original registrations', async () => {
    const { store, originals } = await fixture()
    const path = join(originals, 'document.md')
    writeFileSync(path, 'content\n', 'utf8')
    expect(() => store.registerSourceOriginal({ source_id: SYNTHETIC_SOURCE_ID, path: 'relative.md' }))
      .toThrow(expect.objectContaining({ code: 'original_invalid' }))
    expect(() => store.registerSourceOriginal({ source_id: SYNTHETIC_SOURCE_ID, path, sha256: 'a'.repeat(64) }))
      .toThrow(expect.objectContaining({ code: 'file_sha256_mismatch' }))
    const outside = temp('kb-outside-')
    writeFileSync(join(outside, 'target.md'), 'content\n', 'utf8')
    const linked = join(originals, 'linked')
    symlinkSync(outside, linked, process.platform === 'win32' ? 'junction' : 'dir')
    expect(() => store.registerSourceOriginal({ source_id: SYNTHETIC_SOURCE_ID, path: linked }))
      .toThrow(expect.objectContaining({ code: 'link_not_allowed' }))
  })
})
