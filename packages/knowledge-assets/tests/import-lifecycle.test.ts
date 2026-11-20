import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { KnowledgeAssetError, KnowledgeAssetStore, contentDigest, createKnowledgeRelease, fingerprintInput, type JsonValue } from '../src/index.ts'
import {
  SYNTHETIC_EVIDENCE_ID,
  buildSyntheticHardwarePackage,
  buildSyntheticSdkBinding,
  syntheticConfirmation,
  tamperFile,
} from '../src/testing/index.ts'
import { cleanupTemps, counterInstalls, FIXED_NOW, temp } from './helpers.ts'

afterEach(() => {
  cleanupTemps()
})

interface Options {
  readonly hooks?: Parameters<typeof KnowledgeAssetStore.open>[0]['hooks']
}

function storeAt(root: string, options: Options = {}): KnowledgeAssetStore {
  return KnowledgeAssetStore.open({
    root,
    now: FIXED_NOW,
    installId: counterInstalls(),
    validateDataSchema: false,
    ...(options.hooks === undefined ? {} : { hooks: options.hooks }),
  })
}

function stagingEntries(root: string): string[] {
  const staging = join(root, '.staging')
  return existsSync(staging) ? readdirSync(staging) : []
}

async function install(store: KnowledgeAssetStore, directory: string, kind: 'hardware' | 'sdk-binding' | 'ruleset' = 'hardware') {
  const plan = await store.preflightImport({ kind, sourceDirectory: directory })
  expect(plan.action).toBe('install')
  const receipt = await store.commitImport({
    candidate_id: plan.candidate_id,
    plan_digest: plan.plan_digest,
    confirmation: syntheticConfirmation(),
  })
  expect(receipt.status).toBe('installed')
  return { plan, receipt }
}

describe('staging, confirmation and atomic publish', () => {
  it('keeps the staged candidate invisible until the index commit', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
    const store = storeAt(root)
    const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory })
    expect(plan.action).toBe('install')
    expect(plan.record?.files).toHaveLength(6)
    expect(plan.staged_bytes).toBe(plan.record?.total_bytes)
    expect(stagingEntries(root)).toHaveLength(1)
    expect(store.list()).toEqual([])
    await expect(store.commitImport({
      candidate_id: plan.candidate_id,
      plan_digest: plan.plan_digest,
      confirmation: { confirmed: false as unknown as true, confirmed_at: '2026-11-20T00:00:00.000Z', confirmed_by: 'nobody' },
    })).rejects.toMatchObject({ code: 'confirmation_required' })
    const receipt = await store.commitImport({
      candidate_id: plan.candidate_id,
      plan_digest: plan.plan_digest,
      confirmation: syntheticConfirmation(),
    })
    expect(receipt.status).toBe('installed')
    expect(receipt.index_revision).toBe(1)
    expect(receipt.managed_location).toBe('hardware/puya.demo/1.0.0')
    expect(store.list()).toHaveLength(1)
    expect(store.get(built.ref)).toBeDefined()
    expect(existsSync(join(root, 'hardware', 'puya.demo', '1.0.0', 'system', 'core.json'))).toBe(true)
    expect(stagingEntries(root)).toEqual([])
    const index = JSON.parse(readFileSync(join(root, 'index.json'), 'utf8')) as { revision: number; assets: unknown[] }
    expect(index.revision).toBe(1)
    expect(index.assets).toHaveLength(1)
  })

  it('rejects a commit whose plan digest or candidate was not confirmed', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
    const store = storeAt(root)
    const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory })
    await expect(store.commitImport({
      candidate_id: plan.candidate_id,
      plan_digest: `sha256:${'b'.repeat(64)}`,
      confirmation: syntheticConfirmation(),
    })).rejects.toMatchObject({ code: 'plan_changed' })
    await expect(store.commitImport({
      candidate_id: `cand_${'0'.repeat(32)}`,
      plan_digest: plan.plan_digest,
      confirmation: syntheticConfirmation(),
    })).rejects.toMatchObject({ code: 'candidate_unknown' })
    expect(store.list()).toEqual([])
  })

  it('installs a package shaped like the 0.5 prototype (no bytes, no input redistribution, bare dialect files)', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'), {
      includeBytes: false,
      files: {
        'system/core.json': `${JSON.stringify({
          scope: { scope_id: 'demo:scope.series', vendor: 'puya', family: 'DEMO', part_numbers: [], revisions: [] },
          pads: [{ id: 'pad:pa9', name: 'PA9' }],
          routes: [],
        })}\n`,
        'system/dialect.json': '{}\n',
        'peripherals/usart/core.json': `${JSON.stringify({ class: 'usart', scope_ref: 'demo:scope.series', instances: [] })}\n`,
        'peripherals/usart/dialect.json': '{}\n',
      },
      inputs: [{ source_id: 'demo:ds', version: 'V1.0', sha256: 'a'.repeat(64) }],
      sections: [
        { id: 'system', kind: 'system', files: ['system/core.json', 'system/dialect.json'], scope_refs: ['demo:scope.series'], source_refs: ['demo:ds'], coverage: 'partial' },
        { id: 'peripherals/usart', kind: 'peripheral', files: ['peripherals/usart/core.json', 'peripherals/usart/dialect.json'], scope_refs: ['demo:scope.series'], source_refs: ['demo:ds'], coverage: 'partial' },
      ],
    })
    const store = storeAt(root)
    const { receipt } = await install(store, built.directory)
    const record = receipt.record!
    expect(record.content_fingerprint).toBe(built.ref.content_fingerprint)
    expect(record.files.find(file => file.path === 'system/dialect.json')?.bytes).toBe(3)
    expect(record.files.find(file => file.path === 'system/core.json')?.bytes)
      .toBe(built.files.find(file => file.path === 'system/core.json')?.bytes)
    expect(record.total_bytes).toBe(record.files.reduce((sum, file) => sum + file.bytes, 0))
    expect(store.verifyAsset(built.ref).status).toBe('ok')
    expect(store.readEvidence(built.ref, SYNTHETIC_EVIDENCE_ID).status).toBe('ok')
  })

  it('installs a 0.5 package without files[].bytes and records the actual sizes', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'), { includeBytes: false })
    const raw = JSON.parse(readFileSync(join(built.directory, 'manifest.json'), 'utf8')) as Record<string, JsonValue>
    expect((raw['files'] as { bytes?: number }[]).every(file => !('bytes' in file))).toBe(true)
    const store = storeAt(root)
    const { receipt } = await install(store, built.directory)
    const record = receipt.record!
    expect(record.content_fingerprint).toBe(built.ref.content_fingerprint)
    for (const file of built.files) {
      expect(record.files.find(entry => entry.path === file.path)).toEqual({
        path: file.path,
        sha256: file.sha256,
        bytes: file.bytes,
      })
    }
    expect(record.total_bytes).toBe(built.files.reduce((sum, file) => sum + file.bytes, 0))
    // Deriving sizes must not change the fingerprint input: the manifest bytes win.
    expect(contentDigest(fingerprintInput(raw))).toBe(built.ref.content_fingerprint)
    expect(store.verifyAsset(built.ref)).toMatchObject({ status: 'ok' })
    const managed = store.readManagedFile(built.ref, 'system/core.json')
    expect(managed.status).toBe('ok')
    if (managed.status === 'ok') expect(managed.bytes.length).toBe(record.files.find(file => file.path === 'system/core.json')?.bytes)
    const again = await store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory })
    expect(again.action).toBe('reuse')
  })

  it('reuses the installed copy for the same identity and fingerprint', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
    const store = storeAt(root)
    const first = await install(store, built.directory)
    const second = await store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory })
    expect(second.action).toBe('reuse')
    expect(second.reuse).toEqual(first.receipt.ref)
    const receipt = await store.commitImport({
      candidate_id: second.candidate_id,
      plan_digest: second.plan_digest,
      confirmation: syntheticConfirmation(),
    })
    expect(receipt.status).toBe('reused')
    expect(receipt.reused).toBe(true)
    expect(receipt.index_revision).toBe(first.receipt.index_revision)
    expect(store.list()).toHaveLength(1)
    expect(stagingEntries(root)).toEqual([])
  })

  it('refuses to overwrite the same identity with a different fingerprint', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const original = buildSyntheticHardwarePackage(join(workspace, 'original'))
    const changed = buildSyntheticHardwarePackage(join(workspace, 'changed'), {
      files: {
        'system/core.json': `${JSON.stringify({
          format_version: 'mcu-kb/0.3',
          scope: { vendor: 'puya', family: 'DEMO', part_numbers: ['DEMO001'] },
          pads: [{ id: 'pad:pa9', name: 'PA9' }, { id: 'pad:pa10', name: 'PA10' }, { id: 'pad:pa11', name: 'PA11' }],
          routes: [],
        })}\n`,
      },
    })
    expect(changed.ref.id).toBe(original.ref.id)
    expect(changed.ref.version).toBe(original.ref.version)
    expect(changed.ref.content_fingerprint).not.toBe(original.ref.content_fingerprint)
    const store = storeAt(root)
    const { receipt } = await install(store, original.directory)
    const conflict = await store.preflightImport({ kind: 'hardware', sourceDirectory: changed.directory })
    expect(conflict.action).toBe('conflict')
    expect(conflict.issues.map(issue => issue.code)).toContain('asset_conflict')
    expect(stagingEntries(root)).toEqual([])
    // The published version is untouched and still the only visible one.
    expect(store.list()).toHaveLength(1)
    expect(store.resolve(receipt.ref!).status).toBe('ok')
    const missing = store.resolve(changed.ref)
    expect(missing.status).toBe('error')
    await expect(store.commitImport({
      candidate_id: conflict.candidate_id,
      plan_digest: conflict.plan_digest,
      confirmation: syntheticConfirmation(),
    })).rejects.toMatchObject({ code: 'candidate_unknown' })
  })
})

describe('fixed references across versions', () => {
  it('keeps V1 project and history bindings on V1 after V2 is published', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const v1 = buildSyntheticHardwarePackage(join(workspace, 'v1'), { version: '1.0.0' })
    const v2 = buildSyntheticHardwarePackage(join(workspace, 'v2'), {
      version: '2.0.0',
      files: {
        'system/core.json': `${JSON.stringify({
          format_version: 'mcu-kb/0.3',
          scope: { vendor: 'puya', family: 'DEMO', part_numbers: ['DEMO001'] },
          pads: [{ id: 'pad:pa9', name: 'PA9' }, { id: 'pad:pa10', name: 'PA10' }],
          routes: [{ id: 'route:usart1.rx', signal: 'usart1.rx', pad_ref: 'pad:pa10' }],
        })}\n`,
      },
    })
    const store = storeAt(root)
    await install(store, v1.directory)
    const releaseV1 = createKnowledgeRelease({ hardware: v1.ref, createdAt: '2026-11-20T00:00:00.000Z' })
    await install(store, v2.directory)
    const releaseV2 = createKnowledgeRelease({ hardware: v2.ref, createdAt: '2026-11-20T00:00:00.000Z' })

    expect(store.list('hardware')).toHaveLength(2)
    const resolvedV1 = store.resolveRelease(releaseV1)
    expect(resolvedV1.status).toBe('ok')
    expect(resolvedV1.hardware.status).toBe('ok')
    if (resolvedV1.hardware.status === 'ok') {
      expect(resolvedV1.hardware.ref.content_fingerprint).toBe(v1.ref.content_fingerprint)
      expect(resolvedV1.hardware.location).toBe('hardware/puya.demo/1.0.0')
    }
    const resolvedV2 = store.resolveRelease(releaseV2)
    expect(resolvedV2.hardware.status).toBe('ok')
    if (resolvedV2.hardware.status === 'ok') {
      expect(resolvedV2.hardware.ref.content_fingerprint).toBe(v2.ref.content_fingerprint)
      expect(resolvedV2.hardware.location).toBe('hardware/puya.demo/2.0.0')
    }
    // A history binding written before V2 still resolves to V1 and never upgrades.
    const persisted = JSON.parse(JSON.stringify(releaseV1)) as unknown
    const reread = store.resolveRelease(persisted)
    expect(reread.hardware.status).toBe('ok')
    if (reread.hardware.status === 'ok') expect(reread.hardware.ref.version).toBe('1.0.0')
  })
})

describe('cancel and interruption windows', () => {
  it('drops a staged candidate when the user declines', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
    const store = storeAt(root)
    const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory })
    expect(store.cancelImport(plan.candidate_id)).toBe(true)
    expect(store.cancelImport(plan.candidate_id)).toBe(false)
    expect(stagingEntries(root)).toEqual([])
    await expect(store.commitImport({
      candidate_id: plan.candidate_id,
      plan_digest: plan.plan_digest,
      confirmation: syntheticConfirmation(),
    })).rejects.toMatchObject({ code: 'candidate_unknown' })
    expect(store.list()).toEqual([])
  })

  it('cancels during preflight and removes the staging copy', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
    const store = storeAt(root)
    const controller = new AbortController()
    controller.abort()
    await expect(store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory, signal: controller.signal }))
      .rejects.toMatchObject({ code: 'cancelled' })
    expect(stagingEntries(root)).toEqual([])
  })

  it('leaves only staging when interrupted before publish, and recover clears it', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
    const store = storeAt(root, {
      hooks: {
        beforePublish: () => {
          throw new Error('simulated crash before publish')
        },
      },
    })
    const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory })
    await expect(store.commitImport({
      candidate_id: plan.candidate_id,
      plan_digest: plan.plan_digest,
      confirmation: syntheticConfirmation(),
    })).rejects.toThrow(/simulated crash/u)
    expect(existsSync(join(root, 'hardware', 'puya.demo', '1.0.0'))).toBe(false)
    expect(stagingEntries(root)).toHaveLength(1)
    expect(store.list()).toEqual([])
    const recovery = store.recover()
    expect(recovery.removed_staging).toHaveLength(1)
    expect(recovery.removed_orphans).toEqual([])
    expect(stagingEntries(root)).toEqual([])
  })

  it('leaves an unindexed directory when interrupted before the index commit, and recover removes it', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
    const store = storeAt(root, {
      hooks: {
        beforeIndexCommit: () => {
          throw new Error('simulated crash before index commit')
        },
      },
    })
    const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory })
    await expect(store.commitImport({
      candidate_id: plan.candidate_id,
      plan_digest: plan.plan_digest,
      confirmation: syntheticConfirmation(),
    })).rejects.toThrow(/simulated crash/u)
    // Directory committed, index not: still invisible.
    expect(existsSync(join(root, 'hardware', 'puya.demo', '1.0.0'))).toBe(true)
    expect(store.resolve(built.ref).status).toBe('error')
    expect(store.list()).toEqual([])
    const recovery = store.recover()
    expect(recovery.removed_orphans).toEqual(['hardware/puya.demo/1.0.0'])
    expect(existsSync(join(root, 'hardware', 'puya.demo', '1.0.0'))).toBe(false)
    expect(stagingEntries(root)).toEqual([])
  })

  it('rolls a prepared candidate back when the index write fails', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const first = buildSyntheticHardwarePackage(join(workspace, 'first'))
    const second = buildSyntheticHardwarePackage(join(workspace, 'second'), { version: '2.0.0' })
    const store = storeAt(root)
    await install(store, first.directory)
    const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: second.directory })
    const indexPath = join(root, 'index.json')
    let readOnly = false
    try {
      chmodSync(indexPath, 0o444)
      readOnly = true
      const receipt = await store.commitImport({
        candidate_id: plan.candidate_id,
        plan_digest: plan.plan_digest,
        confirmation: syntheticConfirmation(),
      })
      if (receipt.status === 'installed') {
        // Some filesystems allow replacing a read-only file; the invariant is that
        // the index never ends up with a half-published asset.
        expect(store.list()).toHaveLength(2)
      } else {
        expect(receipt.status).toBe('failed')
        expect(receipt.code).toBe('index_commit_failed')
        expect(store.list()).toHaveLength(1)
        expect(store.resolve(second.ref).status).toBe('error')
      }
    } finally {
      if (readOnly) chmodSync(indexPath, 0o666)
    }
  })

  it('keeps the asset visible when interrupted after the index commit, and sweeps staging', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
    const store = storeAt(root, {
      hooks: {
        afterIndexCommit: () => {
          throw new Error('simulated crash after index commit')
        },
      },
    })
    const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory })
    await expect(store.commitImport({
      candidate_id: plan.candidate_id,
      plan_digest: plan.plan_digest,
      confirmation: syntheticConfirmation(),
    })).rejects.toThrow(/simulated crash/u)
    expect(store.list()).toHaveLength(1)
    expect(store.resolve(built.ref).status).toBe('ok')
    const recovery = store.recover()
    expect(recovery.removed_staging).toHaveLength(1)
    expect(recovery.removed_orphans).toEqual([])
    expect(store.list()).toHaveLength(1)
  })

  it('keeps a referenced orphan during recovery instead of deleting evidence', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
    const store = storeAt(root, {
      hooks: {
        beforeIndexCommit: () => {
          throw new Error('simulated crash')
        },
      },
    })
    const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory })
    await expect(store.commitImport({
      candidate_id: plan.candidate_id,
      plan_digest: plan.plan_digest,
      confirmation: syntheticConfirmation(),
    })).rejects.toThrow(/simulated crash/u)
    const recovery = store.recover({ references: [built.ref] })
    expect(recovery.retained_referenced).toEqual(['hardware/puya.demo/1.0.0'])
    expect(recovery.removed_orphans).toEqual([])
    expect(existsSync(join(root, 'hardware', 'puya.demo', '1.0.0'))).toBe(true)
  })
})

describe('integrity and removal', () => {
  it('fails closed on a corrupted index and detects a tampered installed file', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
    const store = storeAt(root)
    const { receipt } = await install(store, built.directory)
    const corePath = join(root, 'hardware', 'puya.demo', '1.0.0', 'system', 'core.json')
    tamperFile(join(root, 'hardware', 'puya.demo', '1.0.0'), 'system/core.json', readFileSync(corePath, 'utf8').replace('PA9', 'PA8'))
    const report = store.verifyAsset(receipt.ref!)
    expect(report.status).toBe('corrupt')
    expect(report.issues.map(issue => issue.code)).toContain('file_digest_mismatch')
    expect(store.resolve(receipt.ref!, { verify: 'content' }).status).toBe('error')
    expect(store.readManagedFile(receipt.ref!, 'system/core.json').status).toBe('error')

    writeFileSync(join(root, 'index.json'), '{"format":"nope"}\n', 'utf8')
    expect(() => store.list()).toThrow(expect.objectContaining({ code: 'index_corrupt' }))
    expect(() => store.recover()).toThrow(expect.objectContaining({ code: 'index_corrupt' }))
  })

  it('refuses to reuse an installed copy whose bytes no longer match', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
    const store = storeAt(root)
    await install(store, built.directory)
    const corePath = join(root, 'hardware', 'puya.demo', '1.0.0', 'system', 'core.json')
    tamperFile(join(root, 'hardware', 'puya.demo', '1.0.0'), 'system/core.json', readFileSync(corePath, 'utf8').replace('PA9', 'PA8'))
    const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory })
    expect(plan.action).toBe('rejected')
    expect(plan.issues.map(issue => issue.code)).toContain('asset_corrupt')
  })

  it('protects assets still referenced by a project, history or dependency', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const hardware = buildSyntheticHardwarePackage(join(workspace, 'hardware'))
    const store = storeAt(root)
    const hardwareReceipt = await install(store, hardware.directory)
    const sdk = buildSyntheticSdkBinding(join(workspace, 'sdk'), { hardwareRef: hardware.ref })
    const sdkReceipt = await install(store, sdk.directory, 'sdk-binding')

    const dependencyRefusal = store.removeAsset(hardwareReceipt.receipt.ref!)
    expect(dependencyRefusal.status).toBe('refused')
    expect(dependencyRefusal.code).toBe('referenced_asset')
    expect(dependencyRefusal.message).toMatch(/depends on/u)

    const referenceRefusal = store.removeAsset(sdkReceipt.receipt.ref!, { kind: 'sdk-binding', references: [sdk.ref] })
    expect(referenceRefusal.status).toBe('refused')

    expect(store.removeAsset(sdkReceipt.receipt.ref!, { kind: 'sdk-binding' }).status).toBe('removed')
    const removed = store.removeAsset(hardwareReceipt.receipt.ref!, { kind: 'hardware' })
    expect(removed.status).toBe('removed')
    expect(removed.cleanup).toBe('done')
    expect(store.list()).toEqual([])
    expect(existsSync(join(root, 'hardware', 'puya.demo', '1.0.0'))).toBe(false)
  })

  it('reports a candidate that was staged and then tampered with as changed', async () => {
    const root = temp('kb-root-')
    const workspace = temp('kb-src-')
    const built = buildSyntheticHardwarePackage(join(workspace, 'candidate'))
    const store = storeAt(root)
    const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: built.directory })
    const staged = stagingEntries(root)[0]!
    const stagedCore = join(root, '.staging', staged, 'payload', 'system', 'core.json')
    tamperFile(join(root, '.staging', staged, 'payload'), 'system/core.json', readFileSync(stagedCore, 'utf8').replace('PA9', 'PA8'))
    const receipt = await store.commitImport({
      candidate_id: plan.candidate_id,
      plan_digest: plan.plan_digest,
      confirmation: syntheticConfirmation(),
    })
    expect(receipt.status).toBe('failed')
    expect(receipt.code).toBe('file_digest_mismatch')
    expect(store.list()).toEqual([])
    expect(stagingEntries(root)).toEqual([])
  })
})

describe('unsupported candidates', () => {
  it('rejects an unknown asset kind', async () => {
    const root = temp('kb-root-')
    const store = storeAt(root)
    await expect(store.preflightImport({ kind: 'skill' as never, sourceDirectory: temp('kb-src-') }))
      .rejects.toThrow(KnowledgeAssetError)
  })
})
