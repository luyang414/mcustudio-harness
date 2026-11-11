import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CURRENT_PROPOSAL_SCHEMA_VERSION,
  ProposalStore,
  sha256,
} from '../src/index.ts'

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

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>
    return `{${Object.keys(source)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(source[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function writeLegacyProposal(root: string, options: { schemaVersion?: unknown; policyVersion?: string } = {}): string {
  const dir = join(root, 's1')
  mkdirSync(dir, { recursive: true })
  const diff = '+x\n'
  const body: Record<string, unknown> = {
    proposalId: 'legacy-proposal-0000000000000000',
    sessionId: 's1',
    toolName: 'apply_edit',
    diff,
    diffHash: sha256(diff),
    precondition: { kind: 'none', preconditionHash: null },
    preconditionHash: null,
    createdAt: '2026-11-10T00:00:00.000Z',
    expiresAt: '2026-11-11T00:00:00.000Z',
  }
  if (options.schemaVersion !== undefined) body.schemaVersion = options.schemaVersion
  if (options.policyVersion !== undefined) body.policyVersion = options.policyVersion
  const line = JSON.stringify({ ...body, hash: sha256(canonical(body)) })
  writeFileSync(join(dir, 'proposals.jsonl'), `${line}\n`, 'utf8')
  return join(dir, 'proposals.jsonl')
}

describe('Proposal schema 升级链', () => {
  it('v1 记录升级为当前版本，policyVersion 用哨兵 0 强制重新生成', () => {
    const root = temp('mcu-prop-')
    const file = writeLegacyProposal(root)
    const before = readFileSync(file)
    const store = ProposalStore.open(root)
    const proposals = store.list('s1')
    expect(proposals).toHaveLength(1)
    expect(proposals[0]).toMatchObject({ schemaVersion: CURRENT_PROPOSAL_SCHEMA_VERSION, policyVersion: '0' })
    expect(readFileSync(file).equals(before)).toBe(true)
  })

  it('未来版本被拒绝且不破坏文件', () => {
    const root = temp('mcu-prop-')
    const file = writeLegacyProposal(root, { schemaVersion: 3 })
    const before = readFileSync(file)
    const store = ProposalStore.open(root)
    expect(() => store.list('s1')).toThrow(/newer than supported/)
    expect(readFileSync(file).equals(before)).toBe(true)
  })

  it.each([0, 1.5, '2', null])('非法版本 %s 被拒绝', (version) => {
    const root = temp('mcu-prop-')
    writeLegacyProposal(root, { schemaVersion: version })
    const store = ProposalStore.open(root)
    expect(() => store.list('s1')).toThrow(/invalid schemaVersion/)
  })

  it('未来版本记录拒绝新提案写入，且文件字节不变', () => {
    const root = temp('mcu-prop-')
    const file = writeLegacyProposal(root, { schemaVersion: 3 })
    const before = readFileSync(file)
    const store = ProposalStore.open(root)
    expect(() => store.create({
      sessionId: 's1',
      toolName: 'apply_edit',
      diff: '+x\n',
      precondition: { kind: 'none', preconditionHash: null },
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })).toThrow(/newer than supported/)
    expect(readFileSync(file).equals(before)).toBe(true)
  })

  it('缓存命中后外部写入的未来版本记录仍阻止追加，且文件字节不变', () => {
    const root = temp('mcu-prop-')
    const store = ProposalStore.open(root)
    const input = {
      sessionId: 's1',
      toolName: 'apply_edit' as const,
      diff: '+first\n',
      precondition: { kind: 'none' as const, preconditionHash: null },
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }
    store.create(input) // 填充内存缓存
    const file = join(root, 's1', 'proposals.jsonl')
    const future = {
      proposalId: 'future-proposal-0000000000000000',
      sessionId: 's1',
      schemaVersion: 3,
      toolName: 'apply_edit',
      diff: '+future\n',
      diffHash: sha256('+future\n'),
      precondition: { kind: 'none', preconditionHash: null },
      preconditionHash: null,
      createdAt: '2026-11-10T00:00:00.000Z',
      expiresAt: '2026-11-11T00:00:00.000Z',
      policyVersion: '1',
      policyVersionStale: false,
    }
    appendFileSync(file, `${JSON.stringify({ ...future, hash: sha256(canonical(future)) })}\n`, 'utf8')
    const before = readFileSync(file)
    expect(() => store.create({ ...input, diff: '+second\n' })).toThrow(/newer than supported/)
    expect(readFileSync(file).equals(before)).toBe(true)
  })

  it('junction 会话目录拒绝写入，不把 proposals.jsonl 落到根外', () => {
    const root = temp('mcu-prop-')
    const outside = temp('mcu-prop-out-')
    symlinkSync(outside, join(root, 's1'), 'junction')
    const store = ProposalStore.open(root)
    expect(() => store.create({
      sessionId: 's1',
      toolName: 'apply_edit',
      diff: '+x\n',
      precondition: { kind: 'none', preconditionHash: null },
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })).toThrow(/escapes store root/)
    expect(existsSync(join(outside, 'proposals.jsonl'))).toBe(false)
  })

  it('新提案写入 schemaVersion 与 policyVersion，哈希覆盖两者', () => {
    const root = temp('mcu-prop-')
    const store = ProposalStore.open(root)
    const proposal = store.create({
      sessionId: 's1',
      toolName: 'apply_edit',
      diff: '+y\n',
      precondition: { kind: 'none', preconditionHash: null },
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      policyVersion: 'policy-7',
    })
    expect(proposal).toMatchObject({ schemaVersion: CURRENT_PROPOSAL_SCHEMA_VERSION, policyVersion: 'policy-7' })
    const reopened = ProposalStore.open(root).get('s1', proposal.proposalId)
    expect(reopened?.policyVersion).toBe('policy-7')
    expect(reopened?.hash).toBe(proposal.hash)
  })
})
