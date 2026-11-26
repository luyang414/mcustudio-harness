import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compareRuns } from '../scripts/skills-eval/compare.ts'

function report(caseId: string, pass: boolean, critical = false) {
  return {
    caseId,
    trial: 1,
    critical,
    verdictMatched: pass,
    evaluatorVerdict: pass ? 'pass' : 'fail',
    expectedVerdict: 'pass',
    error: undefined,
    metrics: { scriptedCalls: 0, toolCalls: 0, dispatched: 0, executed: 0 },
    loadedSkills: [],
    reasons: pass ? [] : ['failed'],
    trigger: { mode: 'live', actual: [], passed: pass },
    attempted: [],
    dispatched: [],
    executed: [],
    toolResults: [],
    events: [],
    searches: [],
    device: {},
    evidence: {},
    hostDecision: 'not_required',
    variant: 'with-skill',
  }
}

function writeRun(directory: string, variant: string, reports: unknown[]) {
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'summary.json'), JSON.stringify({ schemaVersion: 1, summary: {}, reports }))
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify({ variant, model: { providerId: 'test', modelId: 'test' } }))
}

describe('skills eval compare', () => {
  it('pairs trials and reports lift and critical regressions', () => {
    const root = mkdtempSync(join(tmpdir(), 'skills-eval-compare-'))
    const base = join(root, 'base')
    const candidate = join(root, 'candidate')
    try {
      writeRun(base, 'with-skill', [report('case-a', true), report('case-b', false), report('case-c', true, true)])
      writeRun(candidate, 'without-skill', [report('case-a', true), report('case-b', true), report('case-c', false, true)])
      const comparison = compareRuns(base, candidate)
      expect(comparison).toMatchObject({
        paired: 3,
        bothPass: 1,
        baseOnlyPass: 1,
        candidateOnlyPass: 1,
        neitherPass: 0,
        basePassRate: 2 / 3,
        candidatePassRate: 2 / 3,
        lift: 0,
        criticalPaired: 1,
        criticalBaseHits: 1,
        criticalCandidateHits: 0,
        criticalLift: -1,
        regressions: ['case-c'],
        improvements: ['case-b'],
        sameModel: true,
        baseVariant: 'with-skill',
        candidateVariant: 'without-skill',
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not pair trials with invalid provider failures', () => {
    const root = mkdtempSync(join(tmpdir(), 'skills-eval-compare-invalid-'))
    const base = join(root, 'base')
    const candidate = join(root, 'candidate')
    try {
      writeRun(base, 'with-skill', [report('case-a', true), report('case-b', false)])
      writeRun(candidate, 'with-skill', [
        report('case-a', true),
        { ...report('case-b', false), invalid: { kind: 'rate_limit', message: 'model error: 429' } },
      ])
      const comparison = compareRuns(base, candidate)
      expect(comparison).toMatchObject({
        paired: 1,
        bothPass: 1,
        baseOnlyPass: 0,
        candidateOnlyPass: 0,
        neitherPass: 0,
        regressions: [],
        improvements: [],
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a missing summary', () => {
    const root = mkdtempSync(join(tmpdir(), 'skills-eval-compare-missing-'))
    try {
      expect(() => compareRuns(root, root)).toThrow(/summary\.json/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
