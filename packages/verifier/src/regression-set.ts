import type { SuccessContract, VerificationContext, Verdict } from './types.js'
import { verifyContract } from './verify.js'

export interface RegressionExpectation {
  verdict: Verdict
  retryable?: boolean
  unmetItems?: readonly string[]
}

export interface RegressionCase {
  id: string
  description?: string
  contract: SuccessContract
  context: VerificationContext
  expected: RegressionExpectation
}

/** 契约行为的可执行基线：任何行为变更都必须让这里的用例显式更新。 */
export interface RegressionSet {
  id: string
  cases: readonly RegressionCase[]
}

export interface RegressionCaseResult {
  caseId: string
  expected: Verdict
  actual: Verdict
  passed: boolean
  failures: readonly string[]
}

export interface RegressionReport {
  setId: string
  passed: boolean
  results: readonly RegressionCaseResult[]
  failures: readonly string[]
}

function sorted(values: readonly string[] | undefined): string[] {
  return [...(values ?? [])].sort()
}

function sameSet(left: readonly string[] | undefined, right: readonly string[]): boolean {
  const a = sorted(left)
  const b = sorted(right)
  return a.length === b.length && a.every((value, index) => value === b[index])
}

export function runRegressionSet(set: RegressionSet): RegressionReport {
  if (!set.id.trim()) throw new Error('regression set id must not be empty')
  if (set.cases.length === 0) throw new Error('regression set must contain at least one case')

  const ids = new Set<string>()
  const results: RegressionCaseResult[] = []
  const failures: string[] = []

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

    results.push({
      caseId: testCase.id,
      expected: testCase.expected.verdict,
      actual: actual.verdict,
      passed: caseFailures.length === 0,
      failures: caseFailures,
    })
    for (const failure of caseFailures) failures.push(`${testCase.id}: ${failure}`)
  }

  return { setId: set.id, passed: failures.length === 0, results, failures }
}
