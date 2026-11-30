import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { KnowledgeSkillEntry, KnowledgeSkillManifest } from '@agent-desktop/desktop-host/knowledge'
import type { CodingKnowledgeBindingView } from '@agent-desktop/desktop-protocol'
import { afterAll, expect, it } from 'vitest'
import { hardwareKnowledgeTarget, projectPackFor } from '../src/hardware-knowledge-target.js'

const pins = [{ skillId: 'kb-mcu-puya-py32f072e', version: '0.1.0', contentFingerprint: `sha256:${'a'.repeat(64)}` }]
const project = { part: 'PY32F072C1BT7-E', packageName: 'LQFP48', skills: pins }
const roots: string[] = []

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function pack(skillId: string, version: string, part: string, packageName: string): {
  readonly entry: KnowledgeSkillEntry
  readonly manifest: KnowledgeSkillManifest
  readonly root: string
} {
  const root = mkdtempSync(join(tmpdir(), 'hardware-target-'))
  roots.push(root)
  const path = `references/knowledge/devices/${part}/pins.json`
  const file = join(root, ...path.split('/'))
  mkdirSync(dirname(file), { recursive: true })
  const bytes = Buffer.from(JSON.stringify({ package: packageName, pins: [] }), 'utf8')
  writeFileSync(file, bytes)
  const manifest = {
    target: { parts: [part] },
    files: [{ path, bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') }],
  } as unknown as KnowledgeSkillManifest
  return {
    root,
    manifest,
    entry: {
      skillId,
      version,
      contentFingerprint: `sha256:${'a'.repeat(64)}`,
      manifestSha256: 'b'.repeat(64),
      treeFingerprint: `sha256-tree:${'c'.repeat(64)}`,
      integrity: 'docs-only',
      installedAt: '2026-11-29T00:00:00.000Z',
      source: root,
    },
  }
}

it('distinguishes same-version project preview targets and keeps a session snapshot fixed', () => {
  const preview: CodingKnowledgeBindingView = { status: 'preview', sessionId: 'blank', skills: [] }
  const snapshot: CodingKnowledgeBindingView = { status: 'snapshot', sessionId: 'fixed', ...project }
  const changed = { ...project, part: 'PY32F072C1BU7-E', packageName: 'QFN48' }
  expect(hardwareKnowledgeTarget(preview, project)).not.toEqual(hardwareKnowledgeTarget(preview, changed))
  expect(hardwareKnowledgeTarget(snapshot, changed)).toEqual(hardwareKnowledgeTarget(snapshot, project))
})

it('selects the project lock package by current part and package', () => {
  const old = pack('kb-mcu-old-demo', '0.1.0', 'PY32F072C1BT7-E', 'LQFP48')
  const current = pack('kb-mcu-current-demo', '0.2.0', 'PY32F072R1BT7-E', 'LQFP64')
  const packages = [old, current]
  const store = {
    get: (skillId: string, version: string) => packages.find(item => item.entry.skillId === skillId
      && item.entry.version === version)?.entry,
    manifest: (entry: KnowledgeSkillEntry) => packages.find(item => item.entry === entry)!.manifest,
    directory: (entry: KnowledgeSkillEntry) => packages.find(item => item.entry === entry)!.root,
  }
  const projectSkills = packages.map(item => ({
    skillId: item.entry.skillId,
    version: item.entry.version,
    contentFingerprint: item.entry.contentFingerprint,
  }))

  expect(projectPackFor(store, projectSkills, 'PY32F072R1BT7-E', 'LQFP64')).toEqual({
    skillId: 'kb-mcu-current-demo',
    version: '0.2.0',
    fingerprint: `sha256:${'a'.repeat(64)}`,
  })
  expect(projectPackFor(store, projectSkills, 'PY32F072R1BT7-E', 'LQFP48')).toBeUndefined()
})
