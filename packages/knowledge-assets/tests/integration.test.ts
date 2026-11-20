import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// Task 3 consumes these two entry points exactly as they are imported here.
import { parseKnowledgeRelease } from '@agent-desktop/knowledge-assets'
import {
  SYNTHETIC_EVIDENCE_ID,
  SYNTHETIC_SOURCE_ID,
  SYNTHETIC_SOURCE_TEXT,
  installSyntheticKnowledgeAssets,
} from '@agent-desktop/knowledge-assets/testing'
import { cleanupTemps, temp } from './helpers.ts'

afterEach(() => {
  cleanupTemps()
})

async function installedFixture() {
  const workspace = temp('kb-ws-')
  const root = join(workspace, 'knowledge')
  const installed = await installSyntheticKnowledgeAssets({ root, workspace })
  return { workspace, root, installed }
}

/**
 * Integration entry for task 3: the synthetic fixture set below is installed
 * through the same preflight → confirmation → publish → index path the host
 * uses, so query/host tests can rely on real index records and real files.
 */
describe('installed synthetic knowledge fixture', () => {
  it('publishes hardware, SDK bindings and a rule set with fixed references', async () => {
    const { installed } = await installedFixture()
    const { store } = installed
    const snapshot = store.snapshot()
    // Five asset installs plus the merged original registration share one index.
    expect(snapshot.revision).toBe(6)
    expect(snapshot.originals.map(original => original.source_id)).toEqual([SYNTHETIC_SOURCE_ID])
    expect(store.list()).toHaveLength(5)
    expect(store.list('hardware')).toHaveLength(2)
    expect(store.list('sdk-binding')).toHaveLength(2)
    expect(store.list('ruleset')).toHaveLength(1)

    const v1 = store.resolveRelease(installed.release_v1)
    expect(v1.status).toBe('ok')
    expect(v1.hardware.status).toBe('ok')
    if (v1.hardware.status === 'ok') {
      expect(v1.hardware.location).toBe('hardware/puya.demo/1.0.0')
      expect(v1.hardware.record.format_version).toBe('mcu-kb/0.3')
      expect(v1.hardware.record.structure_profile).toBe('mcu-kb-deep/0.5-review')
      expect(v1.hardware.record.query_contract).toBe('mcu-kb-query/0.3')
      expect(v1.hardware.record.distribution).toEqual({ status: 'local_only', basis: 'synthetic fixture' })
    }
    const v2 = store.resolveRelease(installed.release_v2)
    expect(v2.status).toBe('ok')
    if (v2.hardware.status === 'ok') expect(v2.hardware.location).toBe('hardware/puya.demo/2.0.0')

    // A project/history value survives a JSON round trip and stays on V1.
    const reread = store.resolveRelease(parseKnowledgeRelease(JSON.parse(JSON.stringify(installed.release_v1))))
    expect(reread.hardware.status).toBe('ok')
    if (reread.hardware.status === 'ok') {
      expect(reread.hardware.ref.version).toBe('1.0.0')
      expect(reread.hardware.ref.content_fingerprint).toBe(installed.hardware_v1.content_fingerprint)
    }
    expect(existsSync(installed.sourceDirectory('puya.demo/1.0.0'))).toBe(true)
    expect(store.get(installed.hardware_v1)).toMatchObject({
      kind: 'hardware',
      id: 'puya.demo',
      version: '1.0.0',
      content_fingerprint: installed.hardware_v1.content_fingerprint,
    })
  })

  it('serves evidence with a managed original and keeps the locator when it disappears', async () => {
    const { installed } = await installedFixture()
    const { store } = installed
    const evidence = store.readEvidence(installed.hardware_v1, SYNTHETIC_EVIDENCE_ID)
    expect(evidence.status).toBe('ok')
    if (evidence.status !== 'ok') return
    expect(evidence.evidence.locator).toBe('USART1_TX L42-L44')
    expect(evidence.original.available).toBe(true)

    const original = store.readSourceOriginal(SYNTHETIC_SOURCE_ID)
    expect(original.status).toBe('ok')
    if (original.status === 'ok') expect(original.bytes.toString('utf8')).toBe(SYNTHETIC_SOURCE_TEXT)

    store.unregisterSourceOriginal(SYNTHETIC_SOURCE_ID)
    rmSync(installed.original_path, { force: true })
    const afterRemoval = store.readEvidence(installed.hardware_v1, SYNTHETIC_EVIDENCE_ID)
    expect(afterRemoval.status).toBe('ok')
    if (afterRemoval.status !== 'ok') return
    expect(afterRemoval.evidence.locator).toBe('USART1_TX L42-L44')
    expect(afterRemoval.original).toEqual({ available: false, reason: 'not_registered' })
  })

  it('keeps hardware queryable after its SDK binding is removed', async () => {
    const { installed } = await installedFixture()
    const { store } = installed
    expect(store.resolveRelease(installed.release_v1).status).toBe('ok')
    const removal = store.removeAsset(installed.sdk_binding_v1, { kind: 'sdk-binding' })
    expect(removal.status).toBe('removed')
    const degraded = store.resolveRelease(installed.release_v1)
    expect(degraded.status).toBe('degraded')
    expect(degraded.hardware.status).toBe('ok')
    expect(degraded.sdk_binding.status).toBe('error')
    if (degraded.hardware.status === 'ok') {
      expect(degraded.hardware.record.id).toBe('puya.demo')
      expect(degraded.hardware.ref.version).toBe('1.0.0')
    }
  })
})
