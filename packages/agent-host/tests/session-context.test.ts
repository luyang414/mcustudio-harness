import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RevisionStore } from '@agent-desktop/context-engine'
import { buildSessionContext } from '../src/index.ts'

const roots: string[] = []

function temp(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主删除保护可能拦截
    }
  }
})

function workspace(body = 'REVIEW_BODY_MARKER'): string {
  const root = temp('mcu-sctx-')
  const skillDir = join(root, '.agents', 'skills', 'review')
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(
    join(skillDir, 'SKILL.md'),
    `---\nname: mcu-review\ndescription: Review MCU C changes\n---\n\n${body}\n`,
    'utf8',
  )
  return root
}

interface BuildOptions {
  store?: RevisionStore
  modelParams?: Record<string, string | number | boolean>
}

function build(root: string, options: BuildOptions = {}) {
  const store = options.store ?? RevisionStore.open(temp('mcu-sctx-rev-'))
  const result = buildSessionContext({
    staticBase: 'You are a task agent.',
    toolNames: ['read', 'propose_edit'],
    skills: { cwd: root, agentDir: join(root, 'agent'), skillPaths: [join(root, '.agents', 'skills')] },
    status: { state: 'running', runId: 'run-1' },
    revision: {
      store,
      model: 'offline-model',
      ...(options.modelParams === undefined ? { modelParams: { temperature: 0.2 } } : { modelParams: options.modelParams }),
      policyVersion: 'policy-1',
      runtimeVersion: 'pi-1.5.0',
      mcpServers: [{ name: 'filesystem', configVersion: 'v1' }],
    },
  })
  return { ...result, store }
}

describe('buildSessionContext: 生产装配入口', () => {
  it('生成 provider、revision 与完整配置快照', () => {
    const root = workspace()
    const { provider, revision, revisionRef } = build(root)
    expect(provider.staticPrefix).toContain('mcu-review')
    expect(provider.staticPrefix).not.toContain('REVIEW_BODY_MARKER')
    expect(provider.dynamicSuffix().at(-1)).toContain('[mcu-status]')
    expect(revision.snapshot).toMatchObject({
      model: { id: 'offline-model', params: { temperature: 0.2 } },
      policyVersion: 'policy-1',
      runtimeVersion: 'pi-1.5.0',
      tools: [
        { name: 'propose_edit', schemaVersion: '1' },
        { name: 'read', schemaVersion: '1' },
      ],
      mcpServers: [{ name: 'filesystem', configVersion: 'v1' }],
    })
    expect(revision.snapshot.skills[0]?.name).toBe('mcu-review')
    expect(revision.snapshot.skills[0]?.contentHash).toHaveLength(64)
    expect(provider.revisionRef).toBe(revisionRef)
  })

  it('快照落盘并可读回', () => {
    const root = workspace()
    const { revision, revisionRef, store } = build(root)
    const path = join(store.root, 'revisions', `${revisionRef}.json`)
    expect(existsSync(path)).toBe(true)
    expect(readFileSync(path, 'utf8')).toContain(revision.hash)
    expect(store.read(revisionRef).hash).toBe(revision.hash)
  })

  it('同配置重复构建命中同一 revisionRef；改未命中 Skill 正文或模型参数会改变 revisionRef', () => {
    const shared = RevisionStore.open(temp('mcu-sctx-rev-'))
    const root = workspace()
    const first = build(root, { store: shared })
    const second = build(root, { store: shared })
    expect(second.revisionRef).toBe(first.revisionRef)

    const changedSkill = build(workspace('CHANGED_BODY'), { store: shared })
    expect(changedSkill.revisionRef).not.toBe(first.revisionRef)

    const changedParams = build(root, { store: shared, modelParams: { temperature: 0.9 } })
    expect(changedParams.revisionRef).not.toBe(first.revisionRef)
  })
})
