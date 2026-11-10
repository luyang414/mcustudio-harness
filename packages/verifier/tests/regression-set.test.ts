import { describe, expect, it } from 'vitest'
import { runRegressionSet, type RegressionSet, type SuccessContract } from '../src/index.ts'
import { makeContext } from './test-context.ts'

const contract: SuccessContract = {
  id: 'contract.regression',
  version: 1,
  items: [{ id: 'main', description: 'main.c 存在', required: true, check: { kind: 'file', path: 'src/main.c', exists: true } }],
}

describe('RegressionSet', () => {
  it('全部用例命中预期 -> passed', () => {
    const set: RegressionSet = {
      id: 'regression.l0',
      cases: [
        { id: 'hit', contract, context: makeContext({ files: { 'src/main.c': 'x' } }), expected: { verdict: 'passed' } },
        { id: 'miss', contract, context: makeContext(), expected: { verdict: 'failed', retryable: true, unmetItems: ['main'] } },
      ],
    }
    const report = runRegressionSet(set)
    expect(report.passed).toBe(true)
    expect(report.results.map((item) => item.caseId)).toEqual(['hit', 'miss'])
  })

  it('负向：预期不符会被报告，不吞错', () => {
    const set: RegressionSet = {
      id: 'regression.l0',
      cases: [
        {
          id: 'wrong-expectation',
          contract,
          context: makeContext({ files: { 'src/main.c': 'x' } }),
          expected: { verdict: 'failed' },
        },
      ],
    }
    const report = runRegressionSet(set)
    expect(report.passed).toBe(false)
    expect(report.failures[0]).toContain('verdict: expected failed, got passed')
  })

  it('负向：retryable / unmetItems 断言也生效', () => {
    const set: RegressionSet = {
      id: 'regression.l0',
      cases: [
        {
          id: 'retryable-mismatch',
          contract,
          context: makeContext(),
          expected: { verdict: 'failed', retryable: false },
        },
        {
          id: 'unmet-mismatch',
          contract,
          context: makeContext(),
          expected: { verdict: 'failed', unmetItems: ['other'] },
        },
      ],
    }
    const report = runRegressionSet(set)
    expect(report.passed).toBe(false)
    expect(report.failures.join('\n')).toContain('retryable: expected false, got true')
    expect(report.failures.join('\n')).toContain('unmetItems')
  })

  it('空集合与重复 id 直接抛错（不允许静默通过）', () => {
    expect(() => runRegressionSet({ id: 'empty', cases: [] })).toThrow()
    expect(() =>
      runRegressionSet({
        id: 'dup',
        cases: [
          { id: 'same', contract, context: makeContext(), expected: { verdict: 'failed' } },
          { id: 'same', contract, context: makeContext(), expected: { verdict: 'failed' } },
        ],
      }),
    ).toThrow()
  })
})
