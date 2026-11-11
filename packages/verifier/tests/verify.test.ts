import { describe, expect, it, vi } from 'vitest'
import {
  ContractError,
  verifyContract,
  type SuccessContract,
  type VerificationContext,
} from '../src/index.ts'
import { makeContext } from './test-context.ts'

const baseContract: SuccessContract = {
  id: 'contract.basic',
  version: 1,
  items: [
    { id: 'code', description: '代码写入', required: true, check: { kind: 'file', path: 'src/main.c', contains: 'delay_ms(100)' } },
    { id: 'test', description: '测试通过', required: true, check: { kind: 'command', commandId: 'unit', exitCode: 0 } },
  ],
}

describe('verifyContract: 三态', () => {
  it('required 全部达成 -> passed', () => {
    const result = verifyContract(
      baseContract,
      makeContext({
        files: { 'src/main.c': 'delay_ms(100);' },
        commands: { unit: { exitCode: 0, stdout: 'ok', stderr: '' } },
      }),
    )
    expect(result.verdict).toBe('passed')
    expect(result.retryable).toBe(false)
    expect(result.unmetItems).toEqual([])
  })

  it('部分 required 未达成 -> partial，且预算内可继续修复', () => {
    const result = verifyContract(
      baseContract,
      makeContext({
        files: { 'src/main.c': 'delay_ms(100);' },
        commands: { unit: { exitCode: 1, stdout: '', stderr: 'fail' } },
      }),
    )
    expect(result.verdict).toBe('partial')
    expect(result.unmetItems).toEqual(['test'])
    expect(result.retryable).toBe(true)
  })

  it('required 全部未达成 -> failed，预算未耗尽时可重试', () => {
    const result = verifyContract(baseContract, makeContext())
    expect(result.verdict).toBe('failed')
    expect(result.unmetItems).toEqual(['code', 'test'])
    expect(result.retryable).toBe(true)
  })

  it('gate 失败 -> failed 且仍可继续修复，unmetGates 单独列出', () => {
    const contract: SuccessContract = {
      ...baseContract,
      items: [
        { id: 'compile', description: '编译必须通过', required: true, tier: 'gate', check: { kind: 'command', commandId: 'unit', exitCode: 0 } },
        { id: 'code', description: '代码写入', required: true, tier: 'goal', check: { kind: 'file', path: 'src/main.c', contains: 'delay_ms(100)' } },
      ],
    }
    const result = verifyContract(
      contract,
      makeContext({ files: { 'src/main.c': 'delay_ms(100);' }, commands: { unit: { exitCode: 1, stdout: '', stderr: 'fail' } } }),
    )
    expect(result).toMatchObject({ verdict: 'failed', retryable: true, reason: 'hard gate unmet', unmetGates: ['compile'] })
    expect(result.itemResults.find((item) => item.itemId === 'compile')?.tier).toBe('gate')
  })

  it('仅 goal 未达成 -> partial 且可继续修复', () => {
    const contract: SuccessContract = {
      ...baseContract,
      items: [
        { id: 'code', description: '代码写入', required: true, tier: 'goal', check: { kind: 'file', path: 'src/main.c', contains: 'delay_ms(100)' } },
        { id: 'test', description: '测试通过', required: true, tier: 'goal', check: { kind: 'command', commandId: 'unit', exitCode: 0 } },
      ],
    }
    const result = verifyContract(
      contract,
      makeContext({ files: { 'src/main.c': 'delay_ms(100);' }, commands: { unit: { exitCode: 1, stdout: '', stderr: 'fail' } } }),
    )
    expect(result).toMatchObject({ verdict: 'partial', retryable: true, unmetGates: [] })
    expect(result.unmetItems).toEqual(['test'])
  })

  it('可选未达成不改变结论，但记录在 unmetOptional', () => {
    const contract: SuccessContract = {
      ...baseContract,
      items: [
        ...baseContract.items,
        { id: 'docs', description: '补充文档', required: false, check: { kind: 'file', path: 'README.md', exists: true } },
      ],
    }
    const result = verifyContract(
      contract,
      makeContext({
        files: { 'src/main.c': 'delay_ms(100);' },
        commands: { unit: { exitCode: 0, stdout: 'ok', stderr: '' } },
      }),
    )
    expect(result.verdict).toBe('passed')
    expect(result.unmetOptional).toEqual(['docs'])
  })
})

describe('verifyContract: 否决与预算', () => {
  it('一票否决 -> failed 且不重试，即使 required 全过', () => {
    const contract: SuccessContract = {
      ...baseContract,
      vetoes: [{ id: 'touch-secret', description: '禁止修改凭据', check: { kind: 'file', path: '.env', exists: true } }],
    }
    const result = verifyContract(
      contract,
      makeContext({
        files: { 'src/main.c': 'delay_ms(100);', '.env': 'KEY=1' },
        commands: { unit: { exitCode: 0, stdout: 'ok', stderr: '' } },
      }),
    )
    expect(result.verdict).toBe('failed')
    expect(result.vetoTriggered).toBe('touch-secret')
    expect(result.retryable).toBe(false)
  })

  it('预算耗尽 -> failed、retryable=false，且不评估任何 item', () => {
    const custom = vi.fn(() => ({ passed: true }))
    const contract: SuccessContract = {
      id: 'contract.budget',
      version: 1,
      budget: { maxTokens: 100 },
      items: [{ id: 'custom', description: '自定义', required: true, check: { kind: 'custom', id: 'spy', run: custom } }],
    }
    const result = verifyContract(contract, makeContext({ budget: { tokens: 100 } }))
    expect(result.verdict).toBe('failed')
    expect(result.budgetExhausted).toBe(true)
    expect(result.retryable).toBe(false)
    expect(result.itemResults).toEqual([])
    expect(custom).not.toHaveBeenCalled()
  })

  it.each([{ maxElapsedMs: 1 }, { maxCost: 0.5 }])('任一预算维度耗尽都生效: %o', (budget) => {
    const contract: SuccessContract = { ...baseContract, budget }
    const usage = 'maxElapsedMs' in budget ? { elapsedMs: 1 } : { cost: 0.5 }
    expect(verifyContract(contract, makeContext({ budget: usage })).budgetExhausted).toBe(true)
  })
})

describe('verifyContract: 假成功防线', () => {
  const contract: SuccessContract = {
    id: 'contract.fake-success',
    version: 1,
    items: [{ id: 'changed', description: '工作区必须有真实改动', required: true, check: { kind: 'workspace-change' } }],
  }

  it('模型声称完成但工作区无改动 -> failed', () => {
    const result = verifyContract(
      contract,
      makeContext({ modelClaim: { completionReported: true, text: '已完成' } }),
    )
    expect(result.verdict).toBe('failed')
    expect(result.unmetItems).toEqual(['changed'])
  })

  it('模型未声称完成但工作区确有改动 -> passed（只认世界证据）', () => {
    const result = verifyContract(contract, makeContext({ changed: ['src/main.c'] }))
    expect(result.verdict).toBe('passed')
  })

  it('minChangedFiles 生效', () => {
    const strict: SuccessContract = {
      ...contract,
      items: [
        { id: 'changed', description: '至少两个文件', required: true, check: { kind: 'workspace-change', minChangedFiles: 2 } },
      ],
    }
    expect(verifyContract(strict, makeContext({ changed: ['a.c'] })).verdict).toBe('failed')
    expect(verifyContract(strict, makeContext({ changed: ['a.c', 'b.c'] })).verdict).toBe('passed')
  })

  it('requireChange 只看变更证据', () => {
    const changeContract: SuccessContract = {
      id: 'contract.change',
      version: 1,
      items: [
        { id: 'main', description: 'main.c 必须变化', required: true, check: { kind: 'file', path: 'src/main.c', requireChange: true } },
      ],
    }
    expect(verifyContract(changeContract, makeContext({ files: { 'src/main.c': 'x' } })).verdict).toBe('failed')
    expect(
      verifyContract(changeContract, makeContext({ files: { 'src/main.c': 'x' }, changed: ['src/main.c'] })).verdict,
    ).toBe('passed')
  })
})

describe('verifyContract: 非法契约', () => {
  const cases: Array<[string, SuccessContract]> = [
    ['空 items', { id: 'x', version: 1, items: [] }],
    [
      '重复 item id',
      {
        id: 'x',
        version: 1,
        items: [
          { id: 'a', description: 'a', required: true, check: { kind: 'workspace-change' } },
          { id: 'a', description: 'a2', required: true, check: { kind: 'workspace-change' } },
        ],
      },
    ],
    ['没有 required', { id: 'x', version: 1, items: [{ id: 'a', description: 'a', required: false, check: { kind: 'workspace-change' } }] }],
    ['version 非法', { id: 'x', version: 0, items: [{ id: 'a', description: 'a', required: true, check: { kind: 'workspace-change' } }] }],
    [
      '预算非正数',
      {
        id: 'x',
        version: 1,
        budget: { maxTokens: 0 },
        items: [{ id: 'a', description: 'a', required: true, check: { kind: 'workspace-change' } }],
      },
    ],
  ]

  it.each(cases)('%s -> ContractError', (_label, contract) => {
    const ctx: VerificationContext = makeContext()
    expect(() => verifyContract(contract, ctx)).toThrow(ContractError)
  })
})
