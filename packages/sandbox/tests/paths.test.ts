import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import { defaultToolRegistry } from '@agent-desktop/tool-registry'
import { filePrecondition } from '@agent-desktop/proposal-store'
import { FileExecutor } from '../src/index.ts'

const roots: string[] = []
const temp = (prefix: string) => {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主沙箱可能拦截删除
    }
  }
})

function junctionCase() {
  const workspace = temp('mcu-ws-')
  const outside = temp('mcu-out-')
  mkdirSync(join(outside, 'secret'), { recursive: true })
  writeFileSync(join(outside, 'secret', 'target.txt'), 'secret', 'utf8')
  symlinkSync(outside, join(workspace, 'link'), 'junction')
  return { workspace, outside }
}

describe('B4 路径边界：junction / 跨盘符 / ..', () => {
  it('junction 指向工作区外 -> 策略拒绝', () => {
    const { workspace } = junctionCase()
    const policy = new PolicyEngine(defaultToolRegistry(), { workspaceRoot: workspace })
    expect(policy.decide({ toolName: 'apply_edit', paths: ['link/secret/target.txt'] })).toMatchObject({
      action: 'deny',
      rule: 'path-outside-workspace',
    })
  })

  it('junction 目标不能生成前置条件', () => {
    const { workspace } = junctionCase()
    expect(() => filePrecondition(workspace, [join(workspace, 'link', 'secret', 'target.txt')])).toThrow(/outside workspace/)
  })

  it('执行器拒绝 junction 别名', () => {
    const { workspace } = junctionCase()
    const fake = {
      proposalId: 'p',
      sessionId: 's',
      toolName: 'apply_edit',
      diff: '--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n-a\n+b\n',
      diffHash: 'x',
      precondition: { kind: 'files' as const, files: [{ path: 'link/secret/target.txt', size: 6, sha256: '0'.repeat(64) }], preconditionHash: '0'.repeat(64) },
      preconditionHash: '0'.repeat(64),
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      hash: 'x',
    }
    expect(() => new FileExecutor(workspace).execute(fake)).toThrow()
  })

  it('跨盘符绝对路径拒绝', () => {
    const { workspace } = junctionCase()
    const policy = new PolicyEngine(defaultToolRegistry(), { workspaceRoot: workspace })
    expect(policy.decide({ toolName: 'apply_edit', paths: ['C:/Windows/win.ini'] }).action).toBe('deny')
  })

  it('event-store 拒绝 sessionId "." 与 ".."', async () => {
    const { SemanticEventStore } = await import('@agent-desktop/event-store')
    const store = SemanticEventStore.open(temp('mcu-evt-'))
    expect(() => store.append('..', 'run.started', {})).toThrow(/invalid sessionId/)
    expect(() => store.append('.', 'run.started', {})).toThrow(/invalid sessionId/)
  })
})
