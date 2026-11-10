import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  filePrecondition,
  nonePrecondition,
  ProposalError,
  ProposalStore,
  sha256,
  type CreateProposalInput,
} from '../src/index.ts'

const roots: string[] = []

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'mcu-ws-'))
  roots.push(root)
  return root
}

function openStore(): ProposalStore {
  const root = mkdtempSync(join(tmpdir(), 'mcu-prop-'))
  roots.push(root)
  return ProposalStore.open(root)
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

function future(minutes = 5): string {
  return new Date(Date.now() + minutes * 60_000).toISOString()
}

function input(overrides: Partial<CreateProposalInput> = {}): CreateProposalInput {
  return {
    sessionId: 's1',
    toolName: 'apply_edit',
    diff: '--- a\n+++ b\n+delay_ms(100)\n',
    precondition: nonePrecondition(),
    expiresAt: future(),
    ...overrides,
  }
}

describe('ProposalStore: 不可变提案', () => {
  it('create 生成稳定哈希，返回冻结对象', () => {
    const store = openStore()
    const proposal = store.create(input())
    expect(proposal.diffHash).toMatch(/^[0-9a-f]{64}$/)
    expect(proposal.preconditionHash).toBeNull()
    expect(Object.isFrozen(proposal)).toBe(true)
    expect(Object.isFrozen(proposal.precondition)).toBe(true)
    expect(store.get('s1', proposal.proposalId)).toEqual(proposal)
  })

  it('apply 不修改提案文件，只追加决策', () => {
    const store = openStore()
    const proposal = store.create(input())
    const before = readFileSync(join(store.root, 's1', 'proposals.jsonl'), 'utf8')
    const decision = store.apply('s1', proposal.proposalId, {
      diffHash: proposal.diffHash,
      preconditionHash: proposal.preconditionHash,
    })
    const after = readFileSync(join(store.root, 's1', 'proposals.jsonl'), 'utf8')
    expect(decision.decision).toBe('applied')
    expect(after).toBe(before)
    expect(store.isApplied('s1', proposal.proposalId)).toBe(true)
    expect(store.decisions('s1', proposal.proposalId)).toHaveLength(1)
  })

  it('负向：重复执行被拒绝', () => {
    const store = openStore()
    const proposal = store.create(input())
    store.apply('s1', proposal.proposalId, { diffHash: proposal.diffHash, preconditionHash: proposal.preconditionHash })
    expect(() =>
      store.apply('s1', proposal.proposalId, { diffHash: proposal.diffHash, preconditionHash: proposal.preconditionHash }),
    ).toThrow(ProposalError)
    expect(store.decisions('s1', proposal.proposalId)).toHaveLength(1)
  })
})

describe('ProposalStore: prepare / reject', () => {
  it('prepare 只校验不记账，执行失败可重试', () => {
    const store = openStore()
    const proposal = store.create(input())
    const hashes = { diffHash: proposal.diffHash, preconditionHash: proposal.preconditionHash }
    store.prepare('s1', proposal.proposalId, hashes)
    expect(store.isApplied('s1', proposal.proposalId)).toBe(false)
    expect(store.decisions('s1', proposal.proposalId)).toHaveLength(0)
    expect(() => store.prepare('s1', proposal.proposalId, { diffHash: 'x', preconditionHash: null })).toThrow(/diffHash/)
  })

  it('reject 追加拒绝记录但不消费提案', () => {
    const store = openStore()
    const proposal = store.create(input())
    store.reject('s1', proposal.proposalId, { diffHash: proposal.diffHash, preconditionHash: null }, 'apply failed')
    expect(store.decisions('s1', proposal.proposalId)[0]).toMatchObject({ decision: 'rejected', reason: 'apply failed' })
    expect(store.isApplied('s1', proposal.proposalId)).toBe(false)
  })
})

describe('ProposalStore: 审批后篡改防线', () => {
  it('diffHash 不符 -> 拒绝并留痕', () => {
    const store = openStore()
    const proposal = store.create(input())
    expect(() => store.apply('s1', proposal.proposalId, { diffHash: 'deadbeef', preconditionHash: null })).toThrow(
      /diffHash/,
    )
    expect(store.decisions('s1', proposal.proposalId)[0]).toMatchObject({ decision: 'rejected' })
    expect(store.isApplied('s1', proposal.proposalId)).toBe(false)
  })

  it('preconditionHash 不符 -> 拒绝', () => {
    const store = openStore()
    const ws = workspace()
    writeFileSync(join(ws, 'src.c'), 'int main(void){}', 'utf8')
    const proposal = store.create(input({ precondition: filePrecondition(ws, [join(ws, 'src.c')]) }))
    expect(() =>
      store.apply('s1', proposal.proposalId, { diffHash: proposal.diffHash, preconditionHash: 'stale' }),
    ).toThrow(/preconditionHash/)
  })

  it('过期提案 -> 拒绝，且过期判断优先于哈希', () => {
    const store = openStore()
    const proposal = store.create(input({ expiresAt: future(1) }))
    const later = new Date(Date.now() + 120_000).toISOString()
    expect(() =>
      store.apply('s1', proposal.proposalId, { diffHash: 'wrong', preconditionHash: null, now: later }),
    ).toThrow(/expired/)
  })
})

describe('ProposalStore: 前置条件哈希', () => {
  it('单文件使用内容哈希，多文件按路径排序且与顺序无关', () => {
    const ws = workspace()
    writeFileSync(join(ws, 'b.c'), 'b', 'utf8')
    writeFileSync(join(ws, 'a.c'), 'a', 'utf8')
    const single = filePrecondition(ws, [join(ws, 'a.c')])
    expect(single.kind).toBe('files')
    if (single.kind === 'files') expect(single.preconditionHash).toBe(sha256('a'))

    const one = filePrecondition(ws, [join(ws, 'a.c'), join(ws, 'b.c')])
    const two = filePrecondition(ws, [join(ws, 'b.c'), join(ws, 'a.c')])
    expect(one.preconditionHash).toBe(two.preconditionHash)
  })

  it('负向：工作区外路径被拒绝', () => {
    const ws = workspace()
    expect(() => filePrecondition(ws, [join(ws, '..', 'outside.c')])).toThrow()
  })

  it('负向：篡改提案文件 -> 加载即报 corrupt', () => {
    const store = openStore()
    const proposal = store.create(input())
    const file = join(store.root, 's1', 'proposals.jsonl')
    const line = readFileSync(file, 'utf8')
    writeFileSync(file, line.replace('delay_ms(100)', 'delay_ms(999)'), 'utf8')
    const reopened = ProposalStore.open(store.root)
    expect(() => reopened.get('s1', proposal.proposalId)).toThrow(/hash mismatch/)
  })
})

describe('ProposalStore: 输入校验', () => {
  it.each([
    ['空 diff', { diff: '   ' }],
    ['过去时间', { expiresAt: new Date(Date.now() - 1000).toISOString() }],
    ['空工具名', { toolName: '' }],
  ] as const)('%s -> invalid', (_label, patch) => {
    const store = openStore()
    expect(() => store.create(input(patch))).toThrow(ProposalError)
  })

  it.each(['..', '.', '../x', 'a/b'])('非法 sessionId %s 被拒绝', (sessionId) => {
    const store = openStore()
    expect(() => store.create(input({ sessionId }))).toThrow(ProposalError)
  })

  it.each(['..', '.'])('%s sessionId 不在 store root 之外落盘', (sessionId) => {
    const parent = mkdtempSync(join(tmpdir(), 'mcu-prop-parent-'))
    roots.push(parent)
    const store = ProposalStore.open(join(parent, 'store'))
    expect(() => store.create(input({ sessionId }))).toThrow(ProposalError)
    expect(existsSync(join(parent, 'proposals.jsonl'))).toBe(false)
  })
})
