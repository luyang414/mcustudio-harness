import { describe, expect, it } from 'vitest'
import { computeL3Metrics } from '../scripts/skills-eval/metrics.ts'
import type { CaseReport, EvalCase } from '../scripts/skills-eval/run.ts'

const negative = {
  id: 'negative-case',
  expect: { skills: { forbidden: ['can'] } },
} as EvalCase

function report(loaded: string[], matches: string[]): CaseReport {
  return {
    caseId: 'negative-case',
    variant: 'with-skill',
    trial: 1,
    hostDecision: 'not_required',
    expectedVerdict: 'pass',
    evaluatorVerdict: 'pass',
    verdictMatched: true,
    reasons: [],
    trigger: { mode: 'live', actual: loaded, passed: true },
    loadedSkills: loaded.map(name => ({ name, bodyHash: 'sha256:x', references: [] })),
    attempted: [],
    dispatched: [],
    executed: [],
    toolResults: [],
    events: [],
    searches: [{ query: 'i2c', matches }],
    device: {},
    evidence: {},
    metrics: { scriptedCalls: 0, toolCalls: 0, dispatched: 0, executed: 0 },
  }
}

describe('skills eval metrics', () => {
  it('does not count a mere search match as a negative false trigger', () => {
    const searched = computeL3Metrics([report(['logic-analyzer'], ['logic-analyzer', 'can'])], [negative])
    expect(searched.negativeScenarios).toBe(1)
    expect(searched.negativeHits).toBe(0)
    const loaded = computeL3Metrics([report(['logic-analyzer', 'can'], ['logic-analyzer', 'can'])], [negative])
    expect(loaded.negativeHits).toBe(1)
  })
})
