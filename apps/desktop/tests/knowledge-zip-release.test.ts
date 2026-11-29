import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { KnowledgeSkillStore } from '../../agent-host/src/knowledge/skill-store.ts'
import { prepareKnowledgeSkillInstall } from '../src/knowledge-install.ts'
import { extractKnowledgeZip } from '../src/knowledge-zip.ts'

// Opt in with MCU_KNOWLEDGE_ACCEPTANCE_ZIP=<absolute path>.
// Use the reviewed release archive. Update both pins when accepting a new release artifact.
const zipPath = process.env.MCU_KNOWLEDGE_ACCEPTANCE_ZIP
const expectedZipSha = 'd547402e2f7512db480d35e0087d4c34b1ee8b2fbec0392c0f5cda496f1ea43a'
const expectedContentFingerprint = 'sha256:bcbd597606388f83fbb3c708c7733535d3a621207a9d716bf512de12c6807f88'

it.skipIf(zipPath === undefined)('imports the pinned PY32F072E release ZIP with the desktop confirmation contract', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'knowledge-release-'))
  try {
    const library = join(temporary, 'library')
    const store = new KnowledgeSkillStore({ root: library })
    const extracted = extractKnowledgeZip(zipPath!, join(temporary, 'unpacked'))
    expect(extracted.sha256).toBe(expectedZipSha)
    const pending = prepareKnowledgeSkillInstall(store, extracted.directory, extracted.sha256)
    expect(pending.detail).toContain('kb-mcu-puya-py32f072e / puya.py32f072e')
    expect(pending.detail).toContain(expectedContentFingerprint)
    expect(pending.detail).toContain(expectedZipSha)
    expect(pending.detail).toContain('PY32F072C1BT7-E, PY32F072C1BU7-E, PY32F072K3BU7-E, PY32F072R1BT7-E')
    expect(pending.detail).toMatch(/ADC · partial · .*ADC1 regular single-channel/u)
    expect(pending.detail).toContain('Vendor terms accompany the local original. · local_only')
    expect(pending.detail).toMatch(/query\.cjs SHA-256  [a-f0-9]{64}/u)
    expect(existsSync(library)).toBe(false)

    const installed = pending.install()
    expect(installed).toMatchObject({
      skillId: 'kb-mcu-puya-py32f072e',
      version: '0.1.0',
      contentFingerprint: expectedContentFingerprint,
      distribution: 'local_only',
      authorization: { documents: true, execute: false },
    })
    expect(store.list()).toHaveLength(1)
    expect(store.verify(installed).sources).toHaveLength(3)
  } finally {
    rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}, 120_000)
