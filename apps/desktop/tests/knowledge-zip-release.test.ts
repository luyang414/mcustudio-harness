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
const expectedZipSha = '375dcd2a37c208e68c7df5550950c115cd88e399bd55db329d514689aff9d628'
const expectedContentFingerprint = 'sha256:7a1462693bfa64a8180d0f4f455f41ee8e74acc68e277753d5bf9fcd76c95239'

it.skipIf(zipPath === undefined)('imports the pinned PY32F072E release ZIP with the desktop confirmation contract', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'knowledge-release-'))
  try {
    const library = join(temporary, 'library')
    const store = new KnowledgeSkillStore({ root: library })
    const extracted = extractKnowledgeZip(zipPath!, join(temporary, 'unpacked'))
    expect(extracted.sha256).toBe(expectedZipSha)
    const pending = prepareKnowledgeSkillInstall(store, extracted.directory)
    expect(pending.preview).toMatchObject({
      title: '普冉 PY32F072E MCU 知识库',
      skillId: 'kb-mcu-puya-py32f072e',
      version: '0.1.17',
      packageId: 'puya.py32f072e',
      target: expect.stringContaining('PY32F072E'),
    })
    expect(pending.preview.parts).toEqual([
      'PY32F072C1BT7-E', 'PY32F072C1BU7-E', 'PY32F072K3BU7-E', 'PY32F072R1BT7-E',
    ])
    expect(existsSync(library)).toBe(false)

    const installed = pending.install()
    expect(installed).toMatchObject({
      skillId: 'kb-mcu-puya-py32f072e',
      version: '0.1.17',
      contentFingerprint: expectedContentFingerprint,
      distribution: 'local_only',
    })
    expect(store.list()).toHaveLength(1)
    expect(store.verify(installed).sources).toHaveLength(3)
  } finally {
    rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}, 120_000)
