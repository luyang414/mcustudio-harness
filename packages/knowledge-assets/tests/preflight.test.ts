import { readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { KnowledgeAssetError, KnowledgeAssetStore, contentDigest, fingerprintInput, sha256Hex, type JsonValue } from '../src/index.ts'
import { validateAssetPath } from '../src/paths.ts'
import { buildSyntheticHardwarePackage, buildSyntheticSdkBinding, rewriteManifest, smuggleFile, tamperFile } from '../src/testing/index.ts'
import { cleanupTemps, counterInstalls, FIXED_NOW, refreshFingerprint, temp } from './helpers.ts'

afterEach(() => {
  cleanupTemps()
})

function storeAt(root: string): KnowledgeAssetStore {
  return KnowledgeAssetStore.open({ root, now: FIXED_NOW, installId: counterInstalls(), validateDataSchema: false })
}

async function planFor(directory: string, kind: 'hardware' | 'sdk-binding' | 'ruleset' = 'hardware', root = temp('kb-root-')) {
  const store = storeAt(root)
  const plan = await store.preflightImport({ kind, sourceDirectory: directory })
  return { store, plan }
}

function codes(plan: { issues: readonly { code: string }[] }): string[] {
  return plan.issues.map(issue => issue.code)
}

describe('manifest path validation', () => {
  const rejected = [
    ['/etc/passwd', 'absolute posix path'],
    ['C:/Windows/system32', 'drive letter'],
    ['c:payload.json', 'windows drive alias'],
    ['\\\\server\\share\\file.json', 'UNC path'],
    ['../outside.json', 'parent segment'],
    ['system/../outside.json', 'nested parent segment'],
    ['system/./core.json', 'dot segment'],
    ['system//core.json', 'empty segment'],
    ['system\\core.json', 'backslash separator'],
    ['system/a:b.json', 'alternate data stream'],
    ['system/../a.json ', 'trailing space'],
    ['system/core.json.', 'trailing dot'],
    ['CON', 'device name'],
    ['system/lpt1.json', 'device name with extension'],
    ['system/x*y.json', 'reserved character'],
    ['system/\u0000.json', 'control character'],
  ] as const

  it.each(rejected)('rejects %j (%s)', (path) => {
    expect(() => validateAssetPath(path)).toThrow(KnowledgeAssetError)
  })

  it('accepts normalized relative paths, including non-ASCII names', () => {
    for (const path of ['NOTICE.md', 'system/core.json', 'peripherals/usart/dialect.json', '证据/文档.json']) {
      expect(validateAssetPath(path)).toBe(path)
    }
  })
})

describe('preflight rejects unsafe candidates', () => {
  it('rejects an absolute, drive, parent-segment or backslash path inside the manifest', async () => {
    for (const unsafePath of ['/etc/passwd', 'C:/temp/x.json', '../x.json', 'system\\core.json']) {
      const workspace = temp('kb-src-')
      const directory = join(workspace, 'candidate')
      const built = buildSyntheticHardwarePackage(directory)
      rewriteManifest(directory, (manifest) => {
        const files = manifest['files'] as { path: string }[]
        files[0]!.path = unsafePath
      })
      const { plan } = await planFor(directory)
      expect(plan.action).toBe('rejected')
      expect(codes(plan)).toContain('unsafe_path')
      expect(built.ref.id).toBe('puya.demo')
    }
  })

  it('rejects Windows case collisions before touching the filesystem', async () => {
    const workspace = temp('kb-src-')
    const directory = join(workspace, 'candidate')
    buildSyntheticHardwarePackage(directory)
    rewriteManifest(directory, (manifest) => {
      const files = manifest['files'] as { path: string; sha256: string; bytes: number }[]
      files.push({ path: 'system/Core.json', sha256: files[0]!.sha256, bytes: files[0]!.bytes })
    })
    const { plan } = await planFor(directory)
    expect(plan.action).toBe('rejected')
    expect(codes(plan)).toContain('case_collision')
  })

  it('rejects a link or reparse point inside the candidate', async () => {
    const workspace = temp('kb-src-')
    const directory = join(workspace, 'candidate')
    const outside = temp('kb-outside-')
    writeFileSync(join(outside, 'core.json'), '{}', 'utf8')
    buildSyntheticHardwarePackage(directory)
    symlinkSync(outside, join(directory, 'system', 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
    const { plan } = await planFor(directory)
    expect(plan.action).toBe('rejected')
    expect(codes(plan)).toContain('link_not_allowed')
  })

  it('refuses to import from inside the managed knowledge root', async () => {
    const root = temp('kb-root-')
    const directory = join(root, 'candidate')
    buildSyntheticHardwarePackage(directory)
    const store = storeAt(root)
    await expect(store.preflightImport({ kind: 'hardware', sourceDirectory: directory }))
      .rejects.toMatchObject({ code: 'unsafe_path' })
  })

  it('rejects undeclared files and unlisted scripts', async () => {
    const workspace = temp('kb-src-')
    const withScript = join(workspace, 'script')
    buildSyntheticHardwarePackage(withScript, { undeclared: { 'run.cmd': 'echo hello\r\n' } })
    const scriptPlan = await planFor(withScript)
    expect(scriptPlan.plan.action).toBe('rejected')
    expect(codes(scriptPlan.plan)).toContain('unexpected_entry')

    const withListedScript = join(workspace, 'listed')
    buildSyntheticHardwarePackage(withListedScript, { files: { 'payload.js': 'while (true) {}\n' } })
    const listedPlan = await planFor(withListedScript)
    expect(listedPlan.plan.action).toBe('rejected')
    expect(codes(listedPlan.plan)).toContain('unsupported_extension')

    const withShebang = join(workspace, 'shebang')
    buildSyntheticHardwarePackage(withShebang, { notice: '#!/bin/sh\necho notice\n' })
    const shebangPlan = await planFor(withShebang)
    expect(shebangPlan.plan.action).toBe('rejected')
    expect(codes(shebangPlan.plan)).toContain('script_content')
  })
})

describe('preflight verifies actual bytes and the manifest contract', () => {
  it('rejects a forged content fingerprint', async () => {
    const workspace = temp('kb-src-')
    const directory = join(workspace, 'candidate')
    buildSyntheticHardwarePackage(directory, { contentFingerprint: `sha256:${'0'.repeat(64)}` })
    const { plan } = await planFor(directory)
    expect(plan.action).toBe('rejected')
    expect(codes(plan)).toContain('content_fingerprint_mismatch')
  })

  it('rejects a forged file digest and a file changed after the manifest was written', async () => {
    const workspace = temp('kb-src-')
    const forged = join(workspace, 'forged')
    buildSyntheticHardwarePackage(forged)
    rewriteManifest(forged, (manifest) => {
      const files = manifest['files'] as { path: string; sha256: string }[]
      files[0]!.sha256 = 'a'.repeat(64)
      refreshFingerprint(manifest)
    })
    expect(codes((await planFor(forged)).plan)).toContain('file_digest_mismatch')

    const changed = join(workspace, 'changed')
    buildSyntheticHardwarePackage(changed)
    tamperFile(changed, 'system/core.json', '{"format_version":"mcu-kb/0.3","scope":{"vendor":"puya","family":"DEMO"}}\n')
    expect(codes((await planFor(changed)).plan)).toContain('file_digest_mismatch')
  })

  it('rejects missing declared files and declared-but-absent files', async () => {
    const workspace = temp('kb-src-')
    const missing = join(workspace, 'missing')
    buildSyntheticHardwarePackage(missing, { missing: ['system/dialect.json'] })
    expect(codes((await planFor(missing)).plan)).toContain('missing_file')

    const smuggled = join(workspace, 'smuggled')
    buildSyntheticHardwarePackage(smuggled)
    smuggleFile(smuggled, 'NOTICE.md', 'replaced notice\n')
    // Extra file is caught; the replaced notice is still declared, so only the digest changes.
    expect(codes((await planFor(smuggled)).plan)).toContain('file_digest_mismatch')
  })

  it('rejects unsupported format, structure profile and query contract', async () => {
    const workspace = temp('kb-src-')
    const cases: { options: Record<string, string>; code: string }[] = [
      { options: { formatVersion: 'mcu-kb/9.9' }, code: 'unsupported_format' },
      { options: { structureProfile: 'mcu-kb-deep/9.9' }, code: 'unsupported_structure_profile' },
      { options: { queryContract: 'mcu-kb-query/9.9' }, code: 'unsupported_query_contract' },
    ]
    for (const [index, testCase] of cases.entries()) {
      const directory = join(workspace, `case-${index}`)
      buildSyntheticHardwarePackage(directory, testCase.options)
      expect(codes((await planFor(directory)).plan)).toContain(testCase.code)
    }
  })

  it('rejects dangling evidence and section references', async () => {
    const workspace = temp('kb-src-')
    const evidence = join(workspace, 'evidence')
    buildSyntheticHardwarePackage(evidence)
    rewriteManifest(evidence, (manifest) => {
      const evidenceFile = readFileSync(join(evidence, 'evidence.json'), 'utf8')
        .replace('"source_ref": "demo:ds"', '"source_ref": "demo:missing"')
      writeFileSync(join(evidence, 'evidence.json'), evidenceFile, 'utf8')
      const files = manifest['files'] as { path: string; sha256: string; bytes: number }[]
      const target = files.find(file => file.path === 'evidence.json')!
      const bytes = Buffer.from(evidenceFile, 'utf8')
      target.sha256 = sha256Hex(bytes)
      target.bytes = bytes.length
      refreshFingerprint(manifest)
    })
    expect(codes((await planFor(evidence)).plan)).toContain('reference_missing')

    const sections = join(workspace, 'sections')
    buildSyntheticHardwarePackage(sections)
    rewriteManifest(sections, (manifest) => {
      const list = manifest['sections'] as { files: string[] }[]
      list[0]!.files = ['system/core.json', 'system/unlisted.json']
      refreshFingerprint(manifest)
    })
    expect(codes((await planFor(sections)).plan)).toContain('reference_missing')
  })

  it('rejects an invalid license policy', async () => {
    const workspace = temp('kb-src-')
    const prohibited = join(workspace, 'prohibited')
    buildSyntheticHardwarePackage(prohibited, { distribution: { status: 'prohibited', basis: 'no' } })
    expect(codes((await planFor(prohibited)).plan)).toContain('license_prohibited')

    const inconsistent = join(workspace, 'inconsistent')
    buildSyntheticHardwarePackage(inconsistent, { distribution: { status: 'distributable', basis: 'public' } })
    expect(codes((await planFor(inconsistent)).plan)).toContain('license_inconsistent')

    const invalidPolicy = join(workspace, 'invalid-policy')
    buildSyntheticHardwarePackage(invalidPolicy, {
      inputs: [{ source_id: 'demo:ds', version: 'V1.0', sha256: 'a'.repeat(64), redistribution: 'bogus' }],
    })
    expect(codes((await planFor(invalidPolicy)).plan)).toContain('license_invalid')

    // 0.5 inputs may omit redistribution; that is acceptable only for local_only.
    const missingGrant = join(workspace, 'missing-grant')
    buildSyntheticHardwarePackage(missingGrant, {
      distribution: { status: 'distributable', basis: 'public' },
      inputs: [{ source_id: 'demo:ds', version: 'V1.0', sha256: 'a'.repeat(64) }],
    })
    expect(codes((await planFor(missingGrant)).plan)).toContain('license_inconsistent')
  })

  it('rejects a malformed manifest envelope (duplicate keys, NaN, float fingerprint input, BOM)', async () => {
    const workspace = temp('kb-src-')
    const base = join(workspace, 'base')
    buildSyntheticHardwarePackage(base)
    const raw = readFileSync(join(base, 'manifest.json'), 'utf8')

    const duplicate = join(workspace, 'duplicate')
    buildSyntheticHardwarePackage(duplicate)
    writeFileSync(join(duplicate, 'manifest.json'), raw.replace('{', '{"a":1,"a":2,'), 'utf8')
    expect(codes((await planFor(duplicate)).plan)).toContain('duplicate_key')

    const nonFinite = join(workspace, 'non-finite')
    buildSyntheticHardwarePackage(nonFinite)
    writeFileSync(join(nonFinite, 'manifest.json'), raw.replace('{', '{"a":NaN,'), 'utf8')
    expect(codes((await planFor(nonFinite)).plan)).toContain('non_finite_number')

    const floatInput = join(workspace, 'float-input')
    buildSyntheticHardwarePackage(floatInput)
    rewriteManifest(floatInput, (manifest) => {
      manifest['distribution'] = { status: 'local_only', basis: 'synthetic', ratio: 1.5 }
    })
    expect(codes((await planFor(floatInput)).plan)).toContain('unsupported_number_form')

    const bom = join(workspace, 'bom')
    buildSyntheticHardwarePackage(bom)
    writeFileSync(join(bom, 'manifest.json'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(raw, 'utf8')]))
    expect(codes((await planFor(bom)).plan)).toContain('bom_not_allowed')
  })

  it('rejects an SDK binding whose hardware dependency is not installed', async () => {
    const workspace = temp('kb-src-')
    const directory = join(workspace, 'sdk')
    buildSyntheticSdkBinding(directory, {
      hardwareRef: { id: 'puya.demo', version: '9.9.9', content_fingerprint: `sha256:${'1'.repeat(64)}` },
    })
    const { plan } = await planFor(directory, 'sdk-binding')
    expect(plan.action).toBe('rejected')
    expect(codes(plan)).toContain('dependency_missing')
  })

  it('accepts a clean candidate and reports the package facts without publishing', async () => {
    const workspace = temp('kb-src-')
    const directory = join(workspace, 'candidate')
    const built = buildSyntheticHardwarePackage(directory)
    const root = temp('kb-root-')
    const { store, plan } = await planFor(directory, 'hardware', root)
    expect(plan.action).toBe('install')
    expect(plan.ref).toEqual(built.ref)
    expect(plan.identity).toEqual({ id: 'puya.demo', version: '1.0.0' })
    expect(plan.record?.distribution.status).toBe('local_only')
    expect(plan.record?.coverage).toEqual({ complete: 0, partial: 2 })
    expect(plan.requires_confirmation).toBe(true)
    expect(plan.managed_location).toBe('hardware/puya.demo/1.0.0')
    expect(plan.issues).toEqual([])
    // Staged but invisible until commit.
    expect(store.list()).toEqual([])
    store.cancelImport(plan.candidate_id)
  })

  it('derives managed sizes for a 0.5 manifest that omits files[].bytes without touching the fingerprint', async () => {
    const workspace = temp('kb-src-')
    const directory = join(workspace, 'no-bytes')
    const built = buildSyntheticHardwarePackage(directory, { includeBytes: false })
    const raw = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')) as Record<string, JsonValue>
    const rawFiles = raw['files'] as { path: string; sha256: string; bytes?: number }[]
    expect(rawFiles.every(file => !('bytes' in file))).toBe(true)

    const { plan } = await planFor(directory)
    expect(plan.action).toBe('install')
    expect(plan.ref).toEqual(built.ref)
    for (const file of built.files) {
      expect(plan.record?.files.find(entry => entry.path === file.path)?.bytes).toBe(file.bytes)
    }
    expect(plan.record?.total_bytes).toBe(built.files.reduce((sum, file) => sum + file.bytes, 0))
    // The fingerprint is the digest of the manifest exactly as written: no derived bytes.
    expect(contentDigest(fingerprintInput(raw))).toBe(built.ref.content_fingerprint)
    expect(plan.ref?.content_fingerprint).toBe(built.ref.content_fingerprint)
  })

  it('still rejects a declared size that differs from the staged bytes or is invalid', async () => {
    const workspace = temp('kb-src-')
    const wrong = join(workspace, 'wrong-bytes')
    buildSyntheticHardwarePackage(wrong)
    rewriteManifest(wrong, (manifest) => {
      const files = manifest['files'] as { path: string; bytes?: number }[]
      const target = files.find(file => file.path === 'system/core.json')!
      target.bytes = (target.bytes ?? 0) + 3
      refreshFingerprint(manifest)
    })
    const wrongPlan = (await planFor(wrong)).plan
    expect(wrongPlan.action).toBe('rejected')
    expect(codes(wrongPlan)).toContain('file_size_mismatch')

    const invalid = join(workspace, 'invalid-bytes')
    buildSyntheticHardwarePackage(invalid)
    rewriteManifest(invalid, (manifest) => {
      const files = manifest['files'] as { path: string; bytes?: number }[]
      files[0]!.bytes = -1
      refreshFingerprint(manifest)
    })
    const invalidPlan = (await planFor(invalid)).plan
    expect(invalidPlan.action).toBe('rejected')
    expect(codes(invalidPlan)).toContain('invalid_manifest')
  })
})
