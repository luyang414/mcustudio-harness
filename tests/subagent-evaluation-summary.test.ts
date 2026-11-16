import { expect, it } from 'vitest'
import { summarizeEvaluationRuns } from '../scripts/summarize-subagent-evaluation.ts'
import { summarizeDelegation } from '../scripts/lib/subagent-evaluation.ts'

function run(variant: 'baseline' | 'candidate', repetition: number, wallMs: number) {
  return { id: `a-${repetition}-${variant}`, task: 'a', group: 'trace', repetition, variant, fixtureHash: 'fixed',
    conditions: { model: 'same' }, completed: true, wallMs, accounting: summarizeDelegation([]), sourceUnchanged: true, factChecks: [] }
}

it('compares paired identical tasks with min/median/max and leaves quality unjudged', () => {
  const result = summarizeEvaluationRuns([run('baseline', 1, 10), run('candidate', 1, 5), run('baseline', 2, 20), run('candidate', 2, 25)])
  expect(result.tasks[0]?.baseline.wallMs).toEqual({ min: 10, median: 15, max: 20 })
  expect(result.qualityGate).toBe('not-evaluated')
  expect(result.tasks[0]?.pairedRepetitions).toBe(2)
})

it('refuses model/fixture drift, duplicate runs, and mismatched pairs', () => {
  expect(() => summarizeEvaluationRuns([run('baseline', 1, 1), { ...run('candidate', 1, 1), fixtureHash: 'different' }])).toThrow()
  expect(() => summarizeEvaluationRuns([run('baseline', 1, 1), { ...run('candidate', 1, 1), conditions: { model: 'different' } }])).toThrow()
  expect(() => summarizeEvaluationRuns([run('baseline', 1, 1), run('baseline', 1, 1)])).toThrow()
  expect(() => summarizeEvaluationRuns([run('baseline', 1, 1), run('candidate', 2, 1)])).toThrow()
})

it('never reports a combined token aggregate from a partially measured group', () => {
  const partial = run('baseline', 2, 10)
  partial.accounting.combined = { ...partial.accounting.combined, complete: false }
  delete partial.accounting.combined.totalTokens
  const result = summarizeEvaluationRuns([run('baseline', 1, 1), run('candidate', 1, 1), partial, run('candidate', 2, 1)])
  expect(result.tasks[0]?.baseline.totalTokens).toBeUndefined()
})
