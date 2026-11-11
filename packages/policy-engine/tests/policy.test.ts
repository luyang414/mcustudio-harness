import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultToolRegistry } from '@agent-desktop/tool-registry'
import { PolicyEngine } from '../src/index.ts'

const roots: string[] = []

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'mcu-policy-'))
  roots.push(root)
  return root
}

function engine(root: string): PolicyEngine {
  return new PolicyEngine(defaultToolRegistry(), { workspaceRoot: root })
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

describe('policyVersion 绑定实际规则', () => {
  it('同配置同版本，规则变化即版本变化', () => {
    const root = workspace()
    const first = new PolicyEngine(defaultToolRegistry(), { workspaceRoot: root })
    const second = new PolicyEngine(defaultToolRegistry(), { workspaceRoot: root })
    expect(first.policyVersion).toBe(second.policyVersion)
    expect(first.policyVersion).toMatch(/^policy-[0-9a-f]{16}$/)
    const changed = new PolicyEngine(defaultToolRegistry(), {
      workspaceRoot: root,
      deniedPathSegments: ['.git', '.secret'],
    })
    expect(changed.policyVersion).not.toBe(first.policyVersion)
  })
})

describe('PolicyEngine: 分级', () => {
  it('只读工具与 propose/report_completion 直接放行', () => {
    const policy = engine(workspace())
    for (const toolName of ['read', 'grep', 'find', 'ls', 'propose_edit', 'report_completion']) {
      expect(policy.decide({ toolName }).action).toBe('allow')
    }
  })

  it('apply / exec 必须审批', () => {
    const policy = engine(workspace())
    expect(policy.decide({ toolName: 'apply_edit' })).toMatchObject({ action: 'require_approval' })
    expect(policy.decide({ toolName: 'exec_command' }).rule).toBe('approval-required:exec')
  })

  it('未注册工具一律拒绝', () => {
    expect(engine(workspace()).decide({ toolName: 'shell' })).toMatchObject({ action: 'deny', rule: 'unknown-tool' })
    expect(engine(workspace()).decide({ toolName: '' }).rule).toBe('invalid-tool')
  })
})

describe('PolicyEngine: 路径边界', () => {
  it('工作区外路径拒绝', () => {
    const root = workspace()
    const decision = engine(root).decide({ toolName: 'apply_edit', paths: [join(root, '..', 'outside.txt')] })
    expect(decision).toMatchObject({ action: 'deny', rule: 'path-outside-workspace' })
  })

  it('敏感路径拒绝（.env / .git / .workbuddy）', () => {
    const root = workspace()
    const policy = engine(root)
    for (const path of ['.env', '.git/config', 'nested/.workbuddy/x.json']) {
      expect(policy.decide({ toolName: 'apply_edit', paths: [path] })).toMatchObject({
        action: 'deny',
        rule: 'denied-path',
      })
    }
  })

  it('相对路径按 workspaceRoot 解析，正常路径不误杀', () => {
    const root = workspace()
    const decision = engine(root).decide({ toolName: 'apply_edit', paths: ['src/main.c', 'docs/readme.md'] })
    expect(decision.action).toBe('require_approval')
  })
})
