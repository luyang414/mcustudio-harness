import { describe, expect, it } from 'vitest'
import { canonicalJson, digestOf } from '../src/contract/canonical.ts'
import {
  assessBuildPlan,
  createBuildApproval,
  effectiveConfirmation,
  evaluateApproval,
  parseInstant,
  planDigest,
} from '../src/contract/plan.ts'
import { assembleBuildResult, assertResultInvariants } from '../src/contract/result.ts'
import { ContractViolation } from '../src/contract/types.ts'
import { GOLDEN_BUILD_PLAN, GOLDEN_PLAN_DIGEST, GOLDEN_ASSESSMENT_DIGEST, GOLDEN_ASSESSED_AT } from './fixtures/build-plan.ts'

describe('canonical digest', () => {
  it('normalizes NFC and sorts object keys by code point', () => {
    expect(canonicalJson({ b: 1, a: 'e\u0301' })).toBe('{"a":"\u00e9","b":1}')
    expect(digestOf({ a: '\u00e9' })).toBe(digestOf({ a: 'e\u0301' }))
  })

  it('sorts steps by order and keeps argv order', () => {
    const base = { argv: ['-j8', 'all'], steps: [{ order: 2, stepId: 'b2' }, { order: 1, stepId: 'b1' }] }
    expect(canonicalJson(base)).toBe('{"argv":["-j8","all"],"steps":[{"order":1,"stepId":"b1"},{"order":2,"stepId":"b2"}]}')
    expect(digestOf({ ...base, argv: ['all', '-j8'] })).not.toBe(digestOf(base))
  })

  it('sorts writeScopes but not other string arrays', () => {
    expect(canonicalJson({ writeScopes: ['b', 'a'] })).toBe('{"writeScopes":["a","b"]}')
    expect(canonicalJson({ roots: ['b', 'a'] })).toBe('{"roots":["b","a"]}')
  })

  it('fails closed on undefined and non-integer numbers', () => {
    expect(() => canonicalJson({ a: undefined })).toThrow()
    expect(() => canonicalJson({ a: 1.5 })).toThrow()
  })

  it('matches the frozen build plan digest from the contract fixtures', () => {
    expect(planDigest(GOLDEN_BUILD_PLAN)).toBe(GOLDEN_PLAN_DIGEST)
  })
})

describe('build impact assessment', () => {
  const at = '2026-11-19T07:00:05Z'

  it('treats a project-internal build as standard host write', () => {
    const impact = assessBuildPlan(GOLDEN_BUILD_PLAN, at)
    expect(impact.matchedRule).toBe('S1_workspace_host_write')
    expect(impact.assessment.requiredConfirmation).toBe('standard')
    expect(impact.assessment.admission).toBe('allow')
    expect(impact.assessment.affectedDomains).toEqual(['host_process', 'host_file'])
    expect(impact.assessment.physicalEffectPotential).toBe('none')
  })

  it('raises to strong when the output scope escapes the project root', () => {
    const plan = { ...GOLDEN_BUILD_PLAN, resources: { ...GOLDEN_BUILD_PLAN.resources, outputScope: 'C:\\elsewhere\\output' } }
    const impact = assessBuildPlan(plan, at)
    expect(impact.matchedRule).toBe('S2_outside_project_write')
    expect(impact.assessment.requiredConfirmation).toBe('strong')
  })

  it('recomputes the assessment digest over schema fields only', () => {
    const goldenAssessment = {
      assessmentId: 'as-301',
      planId: 'p-301',
      planDigest: GOLDEN_PLAN_DIGEST,
      affectedDomains: ['host_process', 'host_file'],
      reversibility: 'reversible',
      observability: 'observable',
      physicalEffectPotential: 'none',
      admission: 'allow',
      requiredConfirmation: 'standard',
      requiresRecoveryPlan: false,
      readOnlyAdmissible: false,
      policyVersion: 'policy/1',
      contractVersion: '1.0',
      assessedAt: GOLDEN_ASSESSED_AT,
    }
    expect(digestOf(goldenAssessment)).toBe(GOLDEN_ASSESSMENT_DIGEST)

    const { assessment } = assessBuildPlan(GOLDEN_BUILD_PLAN, GOLDEN_ASSESSED_AT)
    const { assessmentDigest, ...body } = assessment
    expect(assessmentDigest).toBe(digestOf(body))
    expect(assessment.planDigest).toBe(GOLDEN_PLAN_DIGEST)
  })

  it('composes the session tier floor without changing admission', () => {
    const { assessment } = assessBuildPlan(GOLDEN_BUILD_PLAN, at)
    expect(effectiveConfirmation(assessment, 'read_only')).toMatchObject({ decision: 'deny', tierFloor: 'deny' })
    expect(effectiveConfirmation(assessment, 'workspace_write')).toMatchObject({ decision: 'allow', strength: 'standard' })
    expect(effectiveConfirmation(assessment, 'danger_full_access')).toMatchObject({ decision: 'allow', strength: 'standard' })
  })
})

describe('approval A1-A5', () => {
  const impact = assessBuildPlan(GOLDEN_BUILD_PLAN, '2026-11-19T07:00:05Z')
  const approval = createBuildApproval({
    plan: GOLDEN_BUILD_PLAN,
    assessment: impact.assessment,
    decidedBy: 'user:page-submit',
    decidedAt: '2026-11-19T07:00:10Z',
    expiresAt: '2026-11-19T07:10:00Z',
  })

  it('dispatches a plan-bound approval that has not expired', () => {
    expect(evaluateApproval(GOLDEN_BUILD_PLAN, impact.assessment, approval, '2026-11-19T07:05:00Z')).toMatchObject({
      decision: 'dispatch', failureCode: null, violations: [],
    })
  })

  it('rejects when argv changes after approval', () => {
    const changed = { ...GOLDEN_BUILD_PLAN, argv: ['-j1', 'all'] }
    const evaluation = evaluateApproval(changed, impact.assessment, approval, '2026-11-19T07:05:00Z')
    expect(evaluation.decision).toBe('reject')
    expect(evaluation.failureCode).toBe('permission_problem')
    expect(evaluation.violations.map(violation => violation.invariant)).toContain('A1')
  })

  it('rejects an expired approval and reports it as expired', () => {
    const evaluation = evaluateApproval(GOLDEN_BUILD_PLAN, impact.assessment, approval, '2026-11-19T07:10:00Z')
    expect(evaluation).toMatchObject({ decision: 'reject', reason: 'approval_expired' })
  })

  it('compares instants instead of strings across offsets', () => {
    expect(parseInstant('2026-11-19T06:00:00+01:00')).toBeLessThan(parseInstant('2026-11-19T05:30:00Z') ?? 0)
    const early = { ...approval, expiresAt: '2026-11-19T06:00:00+01:00' }
    expect(evaluateApproval(GOLDEN_BUILD_PLAN, impact.assessment, early, '2026-11-19T05:30:00Z')).toMatchObject({
      decision: 'reject', reason: 'approval_expired',
    })
  })

  it('rejects unparseable timestamps instead of skipping the check', () => {
    expect(parseInstant('2026-02-30T00:00:00Z')).toBeNull()
    expect(parseInstant('2026-11-19T07:00:00')).toBeNull()
    const broken = { ...approval, expiresAt: 'tomorrow' }
    const evaluation = evaluateApproval(GOLDEN_BUILD_PLAN, impact.assessment, broken, '2026-11-19T07:05:00Z')
    expect(evaluation.decision).toBe('reject')
    expect(evaluation.violations.map(violation => violation.invariant)).toContain('A4')
  })
})

describe('result assembly', () => {
  const planSteps = GOLDEN_BUILD_PLAN.steps

  it('accepts a verified success with the plan steps', () => {
    const result = assembleBuildResult({
      operationId: 'op-1',
      disposition: 'succeeded',
      termination: 'completed',
      executionState: 'started',
      targetEffect: 'not_applicable',
      planSteps,
      startedAt: '2026-11-19T07:00:15Z',
      finalizedAt: '2026-11-19T07:00:30Z',
      executionEndedAt: '2026-11-19T07:00:28Z',
      processExit: { exitCode: 0 },
      releaseRef: { occupancyId: 'occ-1', revision: 1 },
      steps: [
        { stepId: 'b1', required: true, status: 'succeeded', evidenceRefs: [] },
        { stepId: 'b2', required: true, status: 'succeeded', evidenceRefs: [] },
      ],
      artifacts: [{ artifactId: 'hex-1', role: 'hex', sha256: 'a'.repeat(64), size: 5657 }],
    })
    expect(result).toMatchObject({ outcome: 'succeeded', failureCode: null, artifacts: [{ size: 5657 }] })
  })

  it('keeps the verify step succeeded while the outcome is unverified', () => {
    const result = assembleBuildResult({
      operationId: 'op-1',
      disposition: 'unverified',
      termination: 'completed',
      executionState: 'started',
      targetEffect: 'not_applicable',
      planSteps,
      startedAt: '2026-11-19T07:00:15Z',
      finalizedAt: '2026-11-19T07:00:35Z',
      executionEndedAt: '2026-11-19T07:00:28Z',
      processExit: { exitCode: 0 },
      releaseRef: { occupancyId: 'occ-1', revision: 1 },
      failureCode: 'artifact_missing',
      steps: [
        { stepId: 'b1', required: true, status: 'succeeded', evidenceRefs: [] },
        { stepId: 'b2', required: true, status: 'succeeded', failureCode: 'artifact_missing', evidenceRefs: [] },
      ],
    })
    expect(result.outcome).toBe('unverified')
    expect(result.steps[1]?.status).toBe('succeeded')
    expect(result.failureCode).toBe('artifact_missing')
  })

  it('rejects blocked results carrying steps without a plan', () => {
    expect(() => assembleBuildResult({
      operationId: 'op-1',
      disposition: 'blocked',
      termination: 'completed',
      executionState: 'not_started',
      targetEffect: 'unchanged',
      finalizedAt: '2026-11-19T07:00:00Z',
      releaseRef: null,
      failureCode: 'project_config_error',
      steps: [{ stepId: 'b1', required: true, status: 'not_started', evidenceRefs: [] }],
    })).toThrow(ContractViolation)
  })

  it('requires a stop record when termination is stopped', () => {
    expect(() => assembleBuildResult({
      operationId: 'op-1',
      disposition: 'stopped',
      termination: 'stopped',
      executionState: 'started',
      targetEffect: 'not_applicable',
      planSteps,
      startedAt: '2026-11-19T07:00:15Z',
      finalizedAt: '2026-11-19T07:01:00Z',
      releaseRef: null,
      steps: [
        { stepId: 'b1', required: true, status: 'stopped', evidenceRefs: [] },
        { stepId: 'b2', required: true, status: 'not_started', evidenceRefs: [] },
      ],
    })).toThrow(/I5/u)
  })

  it('rejects not_evaluated results that claim to have started', () => {
    expect(() => assertResultInvariants({
      schemaVersion: '0.1',
      resultId: 'r-1',
      operationId: 'op-1',
      outcome: 'not_evaluated',
      termination: 'cancelled',
      executionState: 'started',
      targetEffect: 'unchanged',
      steps: [],
      failureCode: null,
      artifacts: [],
      evidenceRefs: [],
      releaseRef: null,
      finalizedAt: '2026-11-19T07:00:00Z',
    }, 'cancelled')).toThrow(/I4/u)
  })
})
