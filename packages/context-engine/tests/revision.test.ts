import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAgentRevision, RevisionError, RevisionStore } from '../src/index.ts'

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

function revisionInput(policyVersion = 'policy-1') {
  return {
    model: 'offline-model',
    modelParams: { temperature: 0.2, maxTokens: 4096 },
    systemPrompt: 'You are a task agent.',
    tools: [
      { name: 'read', schemaVersion: '1' },
      { name: 'propose_edit', schemaVersion: '2' },
    ],
    skills: [{ name: 'mcu-review', contentHash: 'a'.repeat(64) }],
    mcpServers: [{ name: 'filesystem', configVersion: 'v1' }],
    policyVersion,
    runtimeVersion: 'pi-1.5.0',
  }
}

describe('AgentRevision 最小快照', () => {
  it('快照字段齐全（模型参数/提示词/工具 schema/Skill 哈希/MCP 版本）且深度冻结', () => {
    const revision = createAgentRevision(revisionInput(), () => new Date('2026-11-10T00:00:00.000Z'))
    expect(revision.revisionRef).toMatch(/^rev-[0-9a-f]{16}$/)
    expect(revision.hash).toHaveLength(64)
    expect(revision.snapshot).toMatchObject({
      model: { id: 'offline-model', params: { maxTokens: 4096, temperature: 0.2 } },
      systemPrompt: 'You are a task agent.',
      policyVersion: 'policy-1',
      runtimeVersion: 'pi-1.5.0',
      tools: [
        { name: 'propose_edit', schemaVersion: '2' },
        { name: 'read', schemaVersion: '1' },
      ],
      skills: [{ name: 'mcu-review', contentHash: 'a'.repeat(64) }],
      mcpServers: [{ name: 'filesystem', configVersion: 'v1' }],
    })
    expect(revision.snapshot.systemPromptHash).toHaveLength(64)
    expect(Object.isFrozen(revision.snapshot)).toBe(true)
    expect(Object.isFrozen(revision.snapshot.tools)).toBe(true)
    expect(Object.isFrozen(revision.snapshot.tools[0])).toBe(true)
  })

  it('模型参数、工具 schema、Skill 内容、MCP 版本任一变化都会改变 revisionRef', () => {
    const base = createAgentRevision(revisionInput())
    const modelParams = createAgentRevision({ ...revisionInput(), modelParams: { temperature: 0.9 } })
    const toolSchema = createAgentRevision({
      ...revisionInput(),
      tools: [{ name: 'read', schemaVersion: '2' }],
    })
    const skillBody = createAgentRevision({
      ...revisionInput(),
      skills: [{ name: 'mcu-review', contentHash: 'b'.repeat(64) }],
    })
    const mcpVersion = createAgentRevision({
      ...revisionInput(),
      mcpServers: [{ name: 'filesystem', configVersion: 'v2' }],
    })
    for (const candidate of [modelParams, toolSchema, skillBody, mcpVersion]) {
      expect(candidate.revisionRef).not.toBe(base.revisionRef)
    }
  })

  it('落盘后不可变；同 ref 幂等，篡改可检出', () => {
    const root = temp('mcu-rev-')
    const store = RevisionStore.open(root)
    const revision = createAgentRevision(revisionInput())
    const ref = store.write(revision)
    expect(ref).toBe(revision.revisionRef)
    expect(store.write(revision)).toBe(ref)
    const path = join(root, 'revisions', `${ref}.json`)
    expect(readFileSync(path, 'utf8')).toContain(revision.hash)

    const tampered = JSON.parse(readFileSync(path, 'utf8')) as { snapshot: { policyVersion: string } }
    tampered.snapshot.policyVersion = 'policy-evil'
    writeFileSync(path, JSON.stringify(tampered), 'utf8')
    expect(() => store.read(ref)).toThrow(RevisionError)
    expect(() => store.read('rev-0000000000000000')).toThrow(/not found/)
    expect(() => store.read('../escape')).toThrow(/invalid revisionRef/)
  })
})
