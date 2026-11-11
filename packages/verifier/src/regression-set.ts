import type { SuccessContract, VerificationContext, Verdict } from './types.js'
import { verifyContract } from './verify.js'

/** S0 承诺的统计口径：token / 成本 / 首 token 时延 / 总耗时。 */
export type RegressionMetric = 'tokens' | 'cost' | 'ttftMs' | 'elapsedMs'

export type RegressionMetrics = Partial<Record<RegressionMetric, number>>

export interface MetricBound {
  min?: number
  max?: number
}

export interface RegressionExpectation {
  verdict: Verdict
  retryable?: boolean
  unmetItems?: readonly string[]
  /** 单用例指标边界；缺指标即视为不满足。 */
  metrics?: Partial<Record<RegressionMetric, MetricBound>>
}

export interface RegressionCase {
  id: string
  description?: string
  contract: SuccessContract
  context: VerificationContext
  /** 本次实测指标；用于统计 p50/p95/均值。 */
  metrics?: RegressionMetrics
  expected: RegressionExpectation
}

/** 基线阈值：按用例聚合后的 p95/mean/max 比较。 */
export interface RegressionBaseline {
  metrics?: Partial<Record<RegressionMetric, Pick<MetricBound, 'max'> & { p95?: number; mean?: number }>>
}

/** 契约行为的可执行基线：任何行为变更都必须让这里的用例显式更新。 */
export interface RegressionSet {
  id: string
  cases: readonly RegressionCase[]
  baseline?: RegressionBaseline
}

export interface MetricSummary {
  count: number
  mean: number
  p50: number
  p95: number
  max: number
}

export interface RegressionCaseResult {
  caseId: string
  expected: Verdict
  actual: Verdict
  passed: boolean
  failures: readonly string[]
  metrics?: RegressionMetrics
}

export interface RegressionReport {
  setId: string
  passed: boolean
  results: readonly RegressionCaseResult[]
  failures: readonly string[]
  /** 全用例聚合统计；没有样本的指标不出现。 */
  metrics: Partial<Record<RegressionMetric, MetricSummary>>
}

const METRIC_NAMES: readonly RegressionMetric[] = ['tokens', 'cost', 'ttftMs', 'elapsedMs']

function sorted(values: readonly string[] | undefined): string[] {
  return [...(values ?? [])].sort()
}

function sameSet(left: readonly string[] | undefined, right: readonly string[]): boolean {
  const a = sorted(left)
  const b = sorted(right)
  return a.length === b.length && a.every((value, index) => value === b[index])
}

/** 最近秩百分位：p95 对 5 个样本取第 5 个，不插值。 */
function percentile(values: readonly number[], ratio: number): number {
  const ordered = [...values].sort((left, right) => left - right)
  const rank = Math.min(ordered.length, Math.max(1, Math.ceil(ordered.length * ratio)))
  return ordered[rank - 1] ?? 0
}

function summarize(values: readonly number[]): MetricSummary {
  const total = values.reduce((sum, value) => sum + value, 0)
  return {
    count: values.length,
    mean: total / values.length,
    p50: percentile(values, 0.5),
    p95: percentile(values, 0.95),
    max: Math.max(...values),
  }
}

function format(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(4)
}

function checkCaseMetrics(
  testCase: RegressionCase,
  caseFailures: string[],
): void {
  for (const name of METRIC_NAMES) {
    const bound = testCase.expected.metrics?.[name]
    if (bound === undefined) continue
    const actual = testCase.metrics?.[name]
    if (actual === undefined) {
      caseFailures.push(`metric ${name}: missing measured value`)
      continue
    }
    if (bound.min !== undefined && actual < bound.min) {
      caseFailures.push(`metric ${name}: expected >= ${format(bound.min)}, got ${format(actual)}`)
    }
    if (bound.max !== undefined && actual > bound.max) {
      caseFailures.push(`metric ${name}: expected <= ${format(bound.max)}, got ${format(actual)}`)
    }
  }
}

export function runRegressionSet(set: RegressionSet): RegressionReport {
  if (!set.id.trim()) throw new Error('regression set id must not be empty')
  if (set.cases.length === 0) throw new Error('regression set must contain at least one case')

  const ids = new Set<string>()
  const results: RegressionCaseResult[] = []
  const failures: string[] = []
  const samples = new Map<RegressionMetric, number[]>()

  for (const testCase of set.cases) {
    if (!testCase.id.trim()) throw new Error('regression case id must not be empty')
    if (ids.has(testCase.id)) throw new Error(`duplicate regression case id: ${testCase.id}`)
    ids.add(testCase.id)

    const actual = verifyContract(testCase.contract, testCase.context)
    const caseFailures: string[] = []
    if (actual.verdict !== testCase.expected.verdict) {
      caseFailures.push(`verdict: expected ${testCase.expected.verdict}, got ${actual.verdict}`)
    }
    if (testCase.expected.retryable !== undefined && actual.retryable !== testCase.expected.retryable) {
      caseFailures.push(`retryable: expected ${String(testCase.expected.retryable)}, got ${String(actual.retryable)}`)
    }
    if (testCase.expected.unmetItems !== undefined && !sameSet(testCase.expected.unmetItems, actual.unmetItems)) {
      caseFailures.push(`unmetItems: expected [${sorted(testCase.expected.unmetItems).join(',')}], got [${sorted(actual.unmetItems).join(',')}]`)
    }
    checkCaseMetrics(testCase, caseFailures)

    for (const name of METRIC_NAMES) {
      const value = testCase.metrics?.[name]
      if (value === undefined || !Number.isFinite(value)) continue
      const bucket = samples.get(name) ?? []
      bucket.push(value)
      samples.set(name, bucket)
    }

    results.push({
      caseId: testCase.id,
      expected: testCase.expected.verdict,
      actual: actual.verdict,
      passed: caseFailures.length === 0,
      failures: caseFailures,
      ...(testCase.metrics === undefined ? {} : { metrics: { ...testCase.metrics } }),
    })
    for (const failure of caseFailures) failures.push(`${testCase.id}: ${failure}`)
  }

  const metrics: Partial<Record<RegressionMetric, MetricSummary>> = {}
  for (const [name, values] of samples) {
    if (values.length > 0) metrics[name] = summarize(values)
  }

  // 基线比较：p95 是 S0 承诺的主口径，mean/max 作为补充护栏。
  for (const name of METRIC_NAMES) {
    const baseline = set.baseline?.metrics?.[name]
    const summary = metrics[name]
    if (baseline === undefined) continue
    if (summary === undefined) {
      failures.push(`baseline ${name}: no measured samples`)
      continue
    }
    if (baseline.p95 !== undefined && summary.p95 > baseline.p95) {
      failures.push(`baseline ${name}: p95 ${format(summary.p95)} > ${format(baseline.p95)}`)
    }
    if (baseline.mean !== undefined && summary.mean > baseline.mean) {
      failures.push(`baseline ${name}: mean ${format(summary.mean)} > ${format(baseline.mean)}`)
    }
    if (baseline.max !== undefined && summary.max > baseline.max) {
      failures.push(`baseline ${name}: max ${format(summary.max)} > ${format(baseline.max)}`)
    }
  }

  return { setId: set.id, passed: failures.length === 0, results, failures, metrics }
}
