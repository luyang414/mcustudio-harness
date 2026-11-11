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

describe('RegressionSet: S0 统计口径', () => {
  const hits = (tokens: readonly number[]) =>
    tokens.map((value, index) => ({
      id: `metric-${index}`,
      contract,
      context: makeContext({ files: { 'src/main.c': 'x' } }),
      metrics: { tokens: value, ttftMs: 100 + index * 10 },
      expected: { verdict: 'passed' as const },
    }))

  it('聚合 count/mean/p50/p95/max，并按基线判定', () => {
    const report = runRegressionSet({
      id: 'regression.metrics',
      cases: hits([10, 20, 30, 40, 50]),
      baseline: { metrics: { tokens: { p95: 50 }, ttftMs: { p95: 150 } } },
    })
    expect(report.passed).toBe(true)
    expect(report.metrics.tokens).toMatchObject({ count: 5, mean: 30, p50: 30, p95: 50, max: 50 })
    expect(report.metrics.ttftMs?.p95).toBe(140)
  })

  it('基线超标 → 失败，并报告具体指标', () => {
    const report = runRegressionSet({
      id: 'regression.metrics',
      cases: hits([10, 20, 30, 40, 50]),
      baseline: { metrics: { tokens: { p95: 45 } } },
    })
    expect(report.passed).toBe(false)
    expect(report.failures.join('\n')).toContain('baseline tokens: p95 50 > 45')
  })

  it('单用例指标越界或缺失 → 失败', () => {
    const report = runRegressionSet({
      id: 'regression.metrics',
      cases: [
        {
          id: 'too-many',
          contract,
          context: makeContext({ files: { 'src/main.c': 'x' } }),
          metrics: { tokens: 10 },
          expected: { verdict: 'passed', metrics: { tokens: { max: 5 } } },
        },
        {
          id: 'missing',
          contract,
          context: makeContext({ files: { 'src/main.c': 'x' } }),
          expected: { verdict: 'passed', metrics: { cost: { max: 1 } } },
        },
      ],
    })
    expect(report.passed).toBe(false)
    expect(report.failures.join('\n')).toContain('metric tokens: expected <= 5, got 10')
    expect(report.failures.join('\n')).toContain('metric cost: missing measured value')
  })
})
