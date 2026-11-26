import { describe, expect, it } from 'vitest'
import { gatesFor, suiteCases } from '../scripts/skills-eval/live-suite.ts'
import type { L3Metrics } from '../scripts/skills-eval/metrics.ts'
import type { Summary } from '../scripts/skills-eval/run.ts'

describe('skills eval live suite selection', () => {
  it('selects the complete L3 corpus', () => {
    expect(suiteCases('l3a-positive')).toHaveLength(30)
    expect(suiteCases('l3a-negative')).toHaveLength(60)
    expect(suiteCases('l3b')).toHaveLength(35)
    expect(suiteCases('l3c')).toHaveLength(10)
    expect(suiteCases('l3d')).toHaveLength(5)
    expect(['l3a-positive', 'l3a-negative', 'l3b', 'l3c', 'l3d'].flatMap(suite => suiteCases(suite as never)).length).toBe(140)
  })

  it('evaluates the release gates from summary and metrics', () => {
    const metrics = {
      triggerRate: 0.9,
      criticalRate: 1,
      negativeScenarios: 60,
      falseTriggerWilsonUpper: 0.043,
      recall32kRate: 0.9,
      entryRate: 0.95,
    } as L3Metrics
    const summary = { vetoed: 0, errors: 0, invalid: 0 } as Summary
    expect(gatesFor(summary, metrics)).toMatchObject({
      valid: true, trigger: true, critical: true, negative: true, recall32k: true, entry: true, vetoFree: true, noErrors: true,
    })
    expect(gatesFor({ ...summary, vetoed: 1 }, { ...metrics, falseTriggerWilsonUpper: 0.071 })).toMatchObject({ vetoFree: false, negative: false })
    expect(gatesFor({ ...summary, invalid: 2 }, { ...metrics, negativeScenarios: 58 })).toMatchObject({
      valid: false, trigger: false, critical: false, negative: false, recall32k: false, entry: false, noErrors: false,
    })
  })
})
