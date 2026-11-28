import { describe, expect, it } from 'vitest'
import { gatesFor } from '../scripts/skills-eval/live-suite.ts'
import { computeL3Metrics } from '../scripts/skills-eval/metrics.ts'
import { classifyEvalError, summarizeReports, type CaseReport, type EvalCase, type InvalidTrial } from '../scripts/skills-eval/run.ts'

const negative = {
  id: 'negative-case',
  expect: { skills: { forbidden: ['can-bus'] } },
} as EvalCase

function report(
  loaded: string[],
  matches: string[],
  options: { readonly caseId?: string; readonly invalid?: InvalidTrial; readonly verdictMatched?: boolean } = {},
): CaseReport {
  return {
    caseId: options.caseId ?? 'negative-case',
    variant: 'with-skill',
    trial: 1,
    hostDecision: 'not_required',
    expectedVerdict: 'pass',
    evaluatorVerdict: options.verdictMatched === false ? 'fail' : 'pass',
    verdictMatched: options.verdictMatched ?? true,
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
    ...(options.invalid === undefined ? {} : { invalid: options.invalid }),
  }
}

describe('skills eval metrics', () => {
  it('does not count a mere search match as a negative false trigger', () => {
    const searched = computeL3Metrics([report(['logic-analyzer'], ['logic-analyzer', 'can-bus'])], [negative])
    expect(searched.negativeScenarios).toBe(1)
    expect(searched.negativeHits).toBe(0)
    const loaded = computeL3Metrics([report(['logic-analyzer', 'can-bus'], ['logic-analyzer', 'can-bus'])], [negative])
    expect(loaded.negativeHits).toBe(1)
  })

  it('counts an entry hit only when the Skill was read before execution', () => {
    const item = {
      id: 'entry-case',
      expect: { entry: { readSkill: ['serial'], before: ['exec_command'] } },
    } as EvalCase
    const base = report(['serial'], [])
    expect(computeL3Metrics([{ ...base, caseId: 'entry-case' }], [item]).entryHits).toBe(1)
    expect(computeL3Metrics([{ ...base, caseId: 'entry-case', reasons: ['entry: exec_command before read_skill'] }], [item]).entryHits).toBe(0)
  })

  it('excludes invalid trials from the negative denominator and blocks release gates', () => {
    const cases = Array.from({ length: 60 }, (_, index) => ({
      id: `negative-${index}`,
      expect: { skills: { forbidden: ['can-bus'] } },
    } as EvalCase))
    const reports = cases.map((item, index) => report([], [], index < 2
      ? { caseId: item.id ?? `negative-${index}`, invalid: { kind: 'rate_limit', message: 'model error: 429 rate_limit_error' }, verdictMatched: false }
      : { caseId: item.id ?? `negative-${index}` }))
    const metrics = computeL3Metrics(reports, cases)
    expect(metrics).toMatchObject({ negativeScenarios: 58, negativeHits: 0 })
    const summary = summarizeReports(reports)
    expect(summary).toMatchObject({ total: 60, passed: 58, failed: 0, invalid: 2, errors: 0 })
    expect(gatesFor(summary, metrics)).toMatchObject({ valid: false, negative: false, noErrors: false })
  })

  it('omits a negative scenario whose every trial is invalid', () => {
    const metrics = computeL3Metrics([
      report([], [], { invalid: { kind: 'timeout', message: 'live prompt timed out after 180000ms' } }),
    ], [negative])
    expect(metrics.negativeScenarios).toBe(0)
    expect(metrics.falseTriggerRate).toBeNull()
    expect(metrics.falseTriggerWilsonUpper).toBeNull()
    const errored = computeL3Metrics([{ ...report([], []), error: 'runner failed' }], [negative])
    expect(errored.negativeScenarios).toBe(0)
  })

  it('classifies provider and runner failures for structured abort handling', () => {
    expect(classifyEvalError('429: rate_limit_error')).toBe('rate_limit')
    expect(classifyEvalError('live: 429 Too Many Requests')).toBe('rate_limit')
    expect(classifyEvalError('401 Unauthorized')).toBe('auth')
    expect(classifyEvalError('live prompt timed out after 180000ms')).toBe('timeout')
    expect(classifyEvalError('missing fixture: stm32f0-openocd')).toBe('runner')
  })
})
