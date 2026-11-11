import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import { defaultToolRegistry } from '@agent-desktop/tool-registry'
import { CURRENT_PROPOSAL_SCHEMA_VERSION, filePrecondition, fingerprintFile } from '@agent-desktop/proposal-store'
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
      schemaVersion: CURRENT_PROPOSAL_SCHEMA_VERSION,
      toolName: 'apply_edit',
      diff: '--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n-a\n+b\n',
      diffHash: 'x',
      precondition: { kind: 'files' as const, files: [{ path: 'link/secret/target.txt', size: 6, sha256: '0'.repeat(64) }], preconditionHash: '0'.repeat(64) },
      preconditionHash: '0'.repeat(64),
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      policyVersion: '1',
      policyVersionStale: false,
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

  it('proposal-store 与 ApplyJournal 拒绝 "." / ".." sessionId', async () => {
    const { ProposalStore, nonePrecondition } = await import('@agent-desktop/proposal-store')
    const { ApplyJournal } = await import('@agent-desktop/approval-service')
    const parent = temp('mcu-session-parent-')
    const store = ProposalStore.open(join(parent, 'prop'))
    const journal = new ApplyJournal(join(parent, 'journal'))
    for (const sessionId of ['..', '.']) {
      expect(() => store.create({
        sessionId,
        toolName: 'apply_edit',
        diff: '+x',
        precondition: nonePrecondition(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })).toThrow(/invalid sessionId/)
      expect(() => journal.record(sessionId, 'p1', 'intent')).toThrow(/invalid sessionId/)
    }
    expect(existsSync(join(parent, 'proposals.jsonl'))).toBe(false)
    expect(existsSync(join(parent, 'apply-journal.jsonl'))).toBe(false)
  })

  it.skipIf(parse(process.cwd()).root.toLowerCase() === parse(tmpdir()).root.toLowerCase())(
    '跨盘符存在的绝对路径不能生成前置条件',
    () => {
      const workspace = temp('mcu-ws-')
      const outside = join(process.cwd(), 'package.json')
      expect(() => fingerprintFile(workspace, outside)).toThrow(/outside workspace/)
      expect(() => filePrecondition(workspace, [outside])).toThrow(/outside workspace/)
    },
  )
})
