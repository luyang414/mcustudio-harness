import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  captureKnowledgeSnapshot,
  KnowledgeSkillStore,
  parseKnowledgeSnapshot,
  projectSkillDigest,
  readKnowledgeSnapshotFromSessionFile,
  readProjectKnowledgeLock,
  resolveKnowledgeSnapshot,
} from '../src/knowledge/index.ts'

const roots: string[] = []
function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'knowledge-snapshot-'))
  roots.push(root)
  return root
}

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function buildSkill(): string {
  const root = temp()
  mkdirSync(join(root, 'references'))
  const skill = ['---', 'name: kb-mcu-demo-demo', 'description: Demo MCU knowledge skill.', '---', '', '# Demo'].join('\n')
  const notes = '# Notes\n'
  writeFileSync(join(root, 'SKILL.md'), skill, 'utf8')
  writeFileSync(join(root, 'references', 'notes.md'), notes, 'utf8')
  const files = [
    { path: 'SKILL.md', sha256: sha256(skill), bytes: Buffer.byteLength(skill) },
    { path: 'references/notes.md', sha256: sha256(notes), bytes: Buffer.byteLength(notes) },
  ]
  const manifest: Record<string, unknown> = {
    format: 'mcustudio-knowledge-skill/0.1',
    skill_id: 'kb-mcu-demo-demo',
    package_id: 'demo.mcu',
    version: '0.1.0',
    title: 'Demo MCU',
    domain: 'mcu',
    vendor: 'demo',
    subject: 'demo',
    target: { kind: 'mcu-series', vendor: 'demo', series: 'DEMO', parts: ['DEMO-1'] },
    entry: 'SKILL.md',
    capabilities: ['usart'],
    license: 'Demo license',
    distribution: 'local_only',
    files,
  }
  manifest.content_fingerprint = projectSkillDigest(manifest)
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  return root
}

function writeProject(workspace: string, value: Record<string, unknown>): void {
  writeFileSync(join(workspace, 'mcustudio.json'), JSON.stringify(value, null, 2), 'utf8')
}

describe('工程知识锁与会话快照', () => {
  it('读取工程锁、捕获快照并按用户库解析', () => {
    const store = new KnowledgeSkillStore({ root: temp() })
    const installed = store.install(buildSkill())
    const workspace = temp()
    writeProject(workspace, {
      hardware: { part: 'DEMO-1', packageName: 'LQFP48' },
      knowledgeTargets: [{ domain: 'mcu', vendor: 'demo', subject: 'demo' }],
      knowledgeSkills: [{
        skillId: installed.skillId,
        version: installed.version,
        contentFingerprint: installed.contentFingerprint,
      }],
    })

    const lock = readProjectKnowledgeLock(workspace)
    expect(lock).toMatchObject({ status: 'locked', part: 'DEMO-1', packageName: 'LQFP48' })
    expect(lock.skills).toHaveLength(1)
    const snapshot = captureKnowledgeSnapshot(workspace, '2026-11-29T00:00:00.000Z')
    expect(parseKnowledgeSnapshot(snapshot)).toEqual(snapshot)
    const resolved = resolveKnowledgeSnapshot(snapshot, store)
    expect(resolved.problems).toEqual([])
    expect(resolved.entries).toHaveLength(1)
    expect(resolved.paths).toEqual([store.directory(installed)])
  })

  it('缺包只报告问题，不替换版本', () => {
    const store = new KnowledgeSkillStore({ root: temp() })
    const workspace = temp()
    writeProject(workspace, {
      hardware: { part: 'DEMO-1', packageName: 'LQFP48' },
      knowledgeSkills: [{
        skillId: 'kb-mcu-demo-demo',
        version: '9.9.9',
        contentFingerprint: 'sha256:' + 'a'.repeat(64),
      }],
    })
    const snapshot = captureKnowledgeSnapshot(workspace)
    const resolved = resolveKnowledgeSnapshot(snapshot, store)
    expect(resolved.entries).toEqual([])
    expect(resolved.paths).toEqual([])
    expect(resolved.problems[0]).toMatch(/not installed/u)
  })

  it('重复 skill、缺封装和坏快照失败关闭', () => {
    const workspace = temp()
    const pin = { skillId: 'kb-mcu-demo-demo', version: '0.1.0', contentFingerprint: 'sha256:' + 'a'.repeat(64) }
    writeProject(workspace, {
      hardware: { part: 'DEMO-1', packageName: 'LQFP48' },
      knowledgeSkills: [pin, pin],
    })
    expect(readProjectKnowledgeLock(workspace).status).toBe('invalid')
    writeProject(workspace, { hardware: { part: 'DEMO-1' }, knowledgeSkills: [pin] })
    expect(readProjectKnowledgeLock(workspace)).toMatchObject({ status: 'invalid' })
    writeProject(workspace, { hardware: { part: 1 }, knowledgeSkills: [pin] })
    expect(readProjectKnowledgeLock(workspace)).toMatchObject({ status: 'invalid' })
    writeProject(workspace, { knowledgeTargets: {}, knowledgeSkills: [] })
    expect(readProjectKnowledgeLock(workspace)).toMatchObject({ status: 'invalid' })
    writeProject(workspace, { knowledgeSkills: {} })
    expect(readProjectKnowledgeLock(workspace)).toMatchObject({ status: 'invalid' })
    expect(() => parseKnowledgeSnapshot({ format: 'wrong' })).toThrow(/snapshot format/u)
    expect(() => parseKnowledgeSnapshot({
      format: 'mcu-knowledge-snapshot/0.1',
      capturedAt: '2026-11-29T00:00:00.000Z',
      part: 'DEMO-1',
      packageName: 'LQFP48',
      targets: [],
    })).toThrow(/skills are missing/u)
    expect(() => parseKnowledgeSnapshot({
      format: 'mcu-knowledge-snapshot/0.1',
      capturedAt: '2026-11-29T00:00:00.000Z',
      targets: [{ domain: 'mcu', vendor: 'demo', subject: 'demo' }],
      skills: [pin],
    })).toThrow(/part and packageName/u)
    expect(() => parseKnowledgeSnapshot({
      format: 'mcu-knowledge-snapshot/0.1',
      capturedAt: '2026-11-29T00:00:00.000Z',
      part: 'DEMO-1',
      packageName: 'LQFP48',
      targets: [{}],
      skills: [],
    })).toThrow(/targets\[0\]/u)
  })

  it('lstat 后发生原子保存时拒绝读取替换后的配置', () => {
    const workspace = temp()
    writeProject(workspace, { hardware: { part: 'DEMO-A', packageName: 'LQFP48' }, knowledgeSkills: [] })
    const replacement = join(workspace, '.mcustudio-replacement')
    writeFileSync(replacement, JSON.stringify({
      hardware: { part: 'DEMO-B', packageName: 'QFN48' },
      knowledgeSkills: [],
    }, null, 2), 'utf8')
    const result = readProjectKnowledgeLock(workspace, {
      testHooks: {
        afterLstat: () => renameSync(replacement, join(workspace, 'mcustudio.json')),
      },
    })
    expect(result).toMatchObject({ status: 'invalid' })
    expect(result.part).toBeUndefined()
    expect(readProjectKnowledgeLock(workspace)).toMatchObject({
      status: 'unbound',
      part: 'DEMO-B',
      packageName: 'QFN48',
    })
  })

  it('无锁工程捕获空快照', () => {
    const workspace = temp()
    writeProject(workspace, { hardware: { part: 'DEMO-1', packageName: 'LQFP48' } })
    expect(readProjectKnowledgeLock(workspace).status).toBe('unbound')
    const snapshot = captureKnowledgeSnapshot(workspace)
    expect(snapshot.skills).toEqual([])
    expect(snapshot.part).toBe('DEMO-1')
  })

  it('从会话 JSONL 头部读取快照并拒绝坏元数据', () => {
    const root = temp()
    const snapshot = {
      format: 'mcu-knowledge-snapshot/0.1',
      capturedAt: '2026-11-29T00:00:00.000Z',
      part: 'DEMO-1',
      packageName: 'LQFP48',
      targets: [{ domain: 'mcu', vendor: 'demo', subject: 'demo' }],
      skills: [{ skillId: 'kb-mcu-demo-demo', version: '0.1.0', contentFingerprint: 'sha256:' + 'a'.repeat(64) }],
    }
    const file = join(root, 'session.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'session', id: 's1' }),
      JSON.stringify({ type: 'custom', customType: 'desktop.knowledge.snapshot', data: snapshot }),
      JSON.stringify({ role: 'user', content: 'hi' }),
    ].join('\n'), 'utf8')
    expect(readKnowledgeSnapshotFromSessionFile(file).snapshot).toEqual(snapshot)
    writeFileSync(file, [
      JSON.stringify({ type: 'custom', customType: 'desktop.knowledge.snapshot', data: { format: 'wrong' } }),
    ].join('\n'), 'utf8')
    expect(readKnowledgeSnapshotFromSessionFile(file).problem).toMatch(/snapshot format/u)
    expect(readKnowledgeSnapshotFromSessionFile(join(root, 'missing.jsonl'))).toEqual({})
  })
})
