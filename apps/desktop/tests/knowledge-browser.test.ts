import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSyntheticHardwarePackage, SYNTHETIC_EVIDENCE_ID } from '@agent-desktop/knowledge-assets/testing'
import {
  importKnowledgePackage, listKnowledgePackages, openKnowledgeBrowserStore, readKnowledgeDocument, readKnowledgeEvidence,
} from '../src/knowledge-browser.js'

const roots: string[] = []
const sampleProfile = {
  structureProfile: 'mcu-kb-deep/0.4',
  formatVersion: 'mcu-kb/0.2',
  queryContract: 'mcu-kb-query/0.2',
}

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'mcu-knowledge-browser-'))
  roots.push(directory)
  const userData = join(directory, 'user')
  return {
    root: directory,
    store: openKnowledgeBrowserStore(userData, {}),
    storeRoot: join(userData, 'knowledge', 'assets'),
  }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('platform knowledge browser', () => {
  it('publishes only after confirmation and reads the installed fixed version and evidence', async () => {
    const { root, store } = fixture()
    const pack = buildSyntheticHardwarePackage(join(root, 'source'), sampleProfile)
    expect(listKnowledgePackages(store)).toEqual([])
    await expect(importKnowledgePackage(store, pack.directory, async () => false)).resolves.toEqual({ status: 'cancelled' })
    expect(listKnowledgePackages(store)).toEqual([])
    await expect(importKnowledgePackage(store, pack.directory, async plan => {
      expect(plan.ref).toEqual(pack.ref)
      expect(listKnowledgePackages(store)).toEqual([])
      return true
    })).resolves.toEqual({ status: 'installed', ref: pack.ref })
    expect(listKnowledgePackages(store)).toMatchObject([{ ...pack.ref, distribution: { status: 'local_only' } }])
    expect(readKnowledgeDocument(store, pack.ref, 'system/core.json')).toMatchObject({
      format: 'json', data: { pads: [{ name: 'PA9' }, { name: 'PA10' }] },
    })
    expect(readKnowledgeEvidence(store, pack.ref, SYNTHETIC_EVIDENCE_ID)).toMatchObject({
      source: { title: 'Synthetic demo datasheet' }, original: { available: false },
    })
    await expect(importKnowledgePackage(store, pack.directory, async () => true)).resolves.toEqual({ status: 'reused', ref: pack.ref })
  })

  it('rejects a corrupt package before confirmation and verifies installed reads', async () => {
    const { root, store, storeRoot } = fixture()
    const bad = buildSyntheticHardwarePackage(join(root, 'bad'), {
      ...sampleProfile, missing: ['system/core.json'],
    })
    const confirm = vi.fn(async () => true)
    await expect(importKnowledgePackage(store, bad.directory, confirm)).rejects.toThrow()
    expect(confirm).not.toHaveBeenCalled()
    expect(listKnowledgePackages(store)).toEqual([])

    const pack = buildSyntheticHardwarePackage(join(root, 'source'), sampleProfile)
    await importKnowledgePackage(store, pack.directory, confirm)
    expect(() => readKnowledgeDocument(store, pack.ref, '../manifest.json')).toThrow('文档未登记')
    expect(() => readKnowledgeDocument(store, { ...pack.ref, version: '9.0.0' }, 'system/core.json')).toThrow('版本已不可用')
    writeFileSync(join(storeRoot, 'hardware', pack.ref.id, pack.ref.version, 'system', 'core.json'), '{}')
    expect(() => readKnowledgeDocument(store, pack.ref, 'system/core.json')).toThrow()
  })
})
