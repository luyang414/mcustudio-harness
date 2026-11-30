import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { KnowledgeSkillEntry } from '@agent-desktop/desktop-host/knowledge'
import { installedHardwareTargets, knowledgeTargetProblem } from '../src/knowledge-targets.ts'

const roots: string[] = []
function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'knowledge-targets-'))
  roots.push(root)
  return root
}

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function fixture(part: string, packageName: string): {
  root: string
  entry: KnowledgeSkillEntry
  store: {
    list: () => readonly KnowledgeSkillEntry[]
    manifest: () => never
    directory: () => string
  }
} {
  const root = temp()
  const path = `references/knowledge/devices/${part}/pins.json`
  const file = join(root, ...path.split('/'))
  mkdirSync(dirname(file), { recursive: true })
  const bytes = Buffer.from(JSON.stringify({ package: packageName, pins: [] }), 'utf8')
  writeFileSync(file, bytes)
  const manifest = {
    target: { parts: [part] },
    files: [{ path, bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') }],
  }
  const entry: KnowledgeSkillEntry = {
    skillId: 'kb-mcu-puya-py32f072e',
    version: '0.1.0',
    contentFingerprint: `sha256:${'a'.repeat(64)}`,
    manifestSha256: 'b'.repeat(64),
    treeFingerprint: `sha256-tree:${'c'.repeat(64)}`,
    integrity: 'docs-only',
    installedAt: '2026-11-29T00:00:00.000Z',
    source: root,
  }
  return {
    root, entry,
    store: {
      list: () => [entry],
      manifest: () => manifest as never,
      directory: () => root,
    },
  }
}

describe('知识包硬件目标候选', () => {
  it('列出已装知识包的料号与封装', () => {
    const { store } = fixture('PY32F072R1BT7-E', 'LQFP64')
    expect(installedHardwareTargets(store)).toEqual([{
      skillId: 'kb-mcu-puya-py32f072e', version: '0.1.0', contentFingerprint: `sha256:${'a'.repeat(64)}`,
      part: 'PY32F072R1BT7-E', packageName: 'LQFP64',
    }])
  })

  it('锁定前校验料号与封装，不接受错误系列', () => {
    const { store, entry } = fixture('PY32F072R1BT7-E', 'LQFP64')
    expect(knowledgeTargetProblem(store, entry, 'PY32F072R1BT7-E', 'LQFP64')).toBeUndefined()
    expect(knowledgeTargetProblem(store, entry, 'PY32F072R1BT7-E', 'LQFP48')).toContain('封装不匹配')
    expect(knowledgeTargetProblem(store, entry, 'PY32F072C1BT7-E', 'LQFP64')).toContain('不支持料号')
  })

  it('引脚定义被改动时返回错误，不把候选当可用目标', () => {
    const { root, store, entry } = fixture('PY32F072R1BT7-E', 'LQFP64')
    writeFileSync(join(root, 'references/knowledge/devices/PY32F072R1BT7-E/pins.json'), '{}')
    expect(knowledgeTargetProblem(store, entry, 'PY32F072R1BT7-E', 'LQFP64')).toContain('无法读取')
  })
})
