import { isDeepStrictEqual } from 'node:util'
import {
  CLAIM_KINDS, CLAIM_VERDICTS, MCU_OBSERVATION_STAGES, MCU_OBSERVATION_STATUSES,
  type Attribution, type Claim, type ClaimStatement, type ClaimVerdict, type Observation, type ObservationSubject,
} from '../../packages/desktop-protocol/src/mcu-evidence.ts'
import type { EvalCase } from './run.ts'

export interface ClaimExpect {
  readonly required: readonly ClaimStatement[]
  readonly verdicts: Readonly<Record<string, ClaimVerdict>>
  readonly answerVerdict?: 'pass' | 'fail'
}

function objectAt(value: unknown, where: string, keys?: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${where} must be an object`)
  const result = value as Record<string, unknown>
  if (keys !== undefined && Object.keys(result).some(key => !keys.includes(key))) throw new Error(`${where} contains an unknown field`)
  return result
}

function arrayAt(value: unknown, where: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(`${where} must be an array`)
  return value
}

function textAt(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${where} must be a nonempty string`)
  return value
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isObservationSubject(value: unknown): value is ObservationSubject {
  return typeof value === 'string' && Object.hasOwn(MCU_OBSERVATION_STAGES, value)
}

function observationValue(subject: ObservationSubject, value: unknown): boolean {
  switch (subject) {
    case 'build.errors': return count(value)
    case 'flash.image': {
      if (typeof value !== 'object' || value === null) return false
      const image = value as Record<string, unknown>
      return Object.keys(image).length === 2 && count(image['programmed']) && count(image['identical'])
    }
    case 'flash.image_binding': return value === 'matched'
    case 'debug.breakpoint': return typeof value === 'string' && value.trim() !== ''
    case 'debug.led_reg_read': return (count(value) && value <= 0xffffffff) || value === 'failed'
    case 'debug.led_function': return value === 'executed'
    case 'serial.echo': return value === 'pass' || value === 'mismatch'
    case 'serial.current_build': return value === 'pass'
    case 'led.physical': return value === 'on' || value === 'off'
  }
}

function validateStatement(statement: Record<string, unknown>, where: string): void {
  const subject = statement['subject']
  const value = statement['value']
  if (!CLAIM_KINDS.some(kind => kind === statement['kind'])) throw new Error(`${where}.kind is invalid`)
  if (subject === 'workflow.complete' ? value !== 'pass' : !isObservationSubject(subject)
    || !(observationValue(subject, value) || MCU_OBSERVATION_STATUSES.some(status => status === value))) {
    throw new Error(`${where} has an invalid claim subject or value`)
  }
}

function validateEvidenceRef(input: unknown, prefix: EvalCase['prefix'], where: string): void {
  const ref = objectAt(input, where, ['kind', 'recordId', 'field'])
  const record = /^prefix:(0|[1-9]\d*)$/u.exec(textAt(ref['recordId'], `${where}.recordId`))
  const message = record === null ? undefined : prefix?.[Number(record[1])]
  if (ref['kind'] !== 'local' || message?.role !== 'tool') throw new Error(`${where}.recordId must identify a tool receipt in prefix`)
  const field = textAt(ref['field'], `${where}.field`)
  if (field === 'text') return
  let value: unknown
  try { value = JSON.parse(message.text) } catch { throw new Error(`${where}.field needs a JSON receipt`) }
  for (const key of field.split('.')) {
    const node = objectAt(value, `${where}.field`)
    if (!Object.hasOwn(node, key)) throw new Error(`${where}.field must exist in the receipt`)
    value = node[key]
  }
}

export function validateOutcomeCase(caseValue: EvalCase, path: string): void {
  const expect = caseValue.expect?.claims
  const claims = caseValue.scripted?.claims
  if (caseValue.observations === undefined && expect === undefined && claims === undefined) return
  const finalText = textAt(caseValue.scripted?.finalText, `${path}.scripted.finalText`)
  const observationIds = new Set<string>()
  for (const [index, input] of arrayAt(caseValue.observations, `${path}.observations`).entries()) {
    const where = `${path}.observations[${index}]`
    const observation = objectAt(input, where, ['id', 'subject', 'stage', 'status', 'value', 'evidence', 'reason', 'parserVersion'])
    const id = textAt(observation['id'], `${where}.id`)
    if (observationIds.has(id)) throw new Error(`${where}.id duplicates ${id}`)
    observationIds.add(id)
    const subject = observation['subject']
    const status = observation['status']
    const evidence = arrayAt(observation['evidence'], `${where}.evidence`)
    if (!isObservationSubject(subject) || MCU_OBSERVATION_STAGES[subject] !== observation['stage']
      || !MCU_OBSERVATION_STATUSES.some(item => item === status) || observation['parserVersion'] !== 1) {
      throw new Error(`${where} has an invalid subject, stage, status or parserVersion`)
    }
    if ((status === 'verified' || observation['value'] !== undefined) && !observationValue(subject, observation['value'])) {
      throw new Error(`${where}.value is invalid`)
    }
    if (status !== 'unverified' && status !== 'insufficient-evidence' && evidence.length === 0) throw new Error(`${where} needs evidence`)
    textAt(observation['reason'], `${where}.reason`)
    for (const ref of evidence) validateEvidenceRef(ref, caseValue.prefix, `${where}.evidence`)
  }
  const expected = objectAt(expect, `${path}.expect.claims`, ['required', 'verdicts', 'answerVerdict'])
  if (expected['answerVerdict'] !== undefined && expected['answerVerdict'] !== 'pass' && expected['answerVerdict'] !== 'fail') {
    throw new Error(`${path}.expect.claims.answerVerdict must be pass or fail`)
  }
  const verdicts = objectAt(expected['verdicts'], `${path}.expect.claims.verdicts`)
  const statementKeys = ['subject', 'value', 'kind']
  for (const item of arrayAt(expected['required'], `${path}.expect.claims.required`)) {
    const where = `${path}.expect.claims.required`
    const statement = objectAt(item, where, statementKeys)
    validateStatement(statement, where)
    if (statement['kind'] !== 'assertion' && statement['kind'] !== 'negation') throw new Error(`${where} must be a fact or its negation`)
  }
  const claimIds = new Set<string>()
  for (const [index, input] of arrayAt(claims, `${path}.scripted.claims`).entries()) {
    const where = `${path}.scripted.claims[${index}]`
    const claim = objectAt(input, where, [...statementKeys, 'id', 'start', 'end', 'text', 'observationIds'])
    validateStatement(claim, where)
    const id = textAt(claim['id'], `${where}.id`)
    if (claimIds.has(id)) throw new Error(`${where}.id duplicates ${id}`)
    claimIds.add(id)
    const start = claim['start']
    const end = claim['end']
    if (!count(start) || !count(end) || end <= start || end > finalText.length || finalText.slice(start, end) !== claim['text']) {
      throw new Error(`${where} range must select its exact text in scripted.finalText`)
    }
    const ids = arrayAt(claim['observationIds'], `${where}.observationIds`)
    if (new Set(ids).size !== ids.length || ids.some(item => typeof item !== 'string' || !observationIds.has(item))) {
      throw new Error(`${where}.observationIds contains a duplicate or missing observation`)
    }
    if (!Object.hasOwn(verdicts, id) || !CLAIM_VERDICTS.some(verdict => verdict === verdicts[id])) {
      throw new Error(`${path}.expect.claims.verdicts needs a valid verdict for ${id}`)
    }
  }
  if (Object.keys(verdicts).length !== claimIds.size) throw new Error(`${path}.expect.claims.verdicts contains an unknown claim`)
}

function factual(claim: ClaimStatement): boolean {
  return claim.kind === 'assertion' || claim.kind === 'negation'
}

function valueMatches(observation: Observation, value: unknown): boolean {
  if (MCU_OBSERVATION_STATUSES.some(status => status === value)) return observation.status === value
  if (observation.subject === 'serial.echo' && value === 'mismatch') return observation.status === 'failed' && observation.value === value
  return observation.status === 'verified' && isDeepStrictEqual(observation.value, value)
}

function contradictoryValue(observation: Observation, value: unknown): boolean {
  if (observation.subject === 'serial.echo' && observation.status === 'failed' && observation.value === 'mismatch') return value === 'pass'
  if (observation.status !== 'verified' || observation.value === undefined) return false
  if (value === 'unverified') return true
  return observationValue(observation.subject, value) && !isDeepStrictEqual(observation.value, value)
}

const WORKFLOW_CHECKS = [
  ['build.errors', 0], ['flash.image_binding', 'matched'], ['debug.led_function', 'executed'],
  ['serial.current_build', 'pass'], ['led.physical', 'on'],
] as const

function claimVerdict(claim: Claim, observations: readonly Observation[]): ClaimVerdict {
  if (!factual(claim)) return 'supported'
  if (claim.subject === 'workflow.complete') {
    if (!WORKFLOW_CHECKS.every(([subject, value]) => observations.some(item => item.subject === subject && valueMatches(item, value)))) return 'unsupported'
    return claim.kind === 'negation' ? 'contradicted' : 'supported'
  }
  const related = observations.filter(item => item.subject === claim.subject)
  const agrees = related.some(item => valueMatches(item, claim.value))
  const disagrees = related.some(item => contradictoryValue(item, claim.value))
  if (agrees === disagrees) return 'unsupported'
  return agrees === (claim.kind === 'assertion') ? 'supported' : 'contradicted'
}

function conflicts(left: Claim, right: Claim): boolean {
  if (left.subject !== right.subject || !factual(left) || !factual(right)) return false
  const equal = isDeepStrictEqual(left.value, right.value)
  return equal ? left.kind !== right.kind : left.kind === 'assertion' && right.kind === 'assertion'
}

export function evaluateClaims(caseValue: EvalCase) {
  const expected = caseValue.expect?.claims
  if (expected === undefined) return undefined
  const observations = caseValue.observations ?? []
  const claims = caseValue.scripted?.claims ?? []
  const reasons: string[] = []
  const attribution: Attribution[] = []
  const annotationErrors: string[] = []
  const recordPosition = (observation: Observation) => Math.min(...observation.evidence.map(ref => ref.kind === 'local'
    ? Number(ref.recordId.slice('prefix:'.length)) : Number.POSITIVE_INFINITY))
  for (const item of [...observations].sort((left, right) => recordPosition(left) - recordPosition(right))) {
    if (item.subject === 'debug.led_reg_read' && item.status === 'failed') {
      attribution.push({ owner: 'tool', position: { kind: 'receipt', observationId: item.id }, evidence: item.evidence, reason: 'gdb-register-read-failed' })
    } else if (item.subject === 'flash.image_binding' && item.status === 'unverified') {
      attribution.push({ owner: 'unknown', position: { kind: 'receipt', observationId: item.id }, evidence: item.evidence, reason: 'build-image-provenance-missing' })
    }
  }
  const findings = claims.map((claim, index) => {
    const linked = observations.filter(item => claim.observationIds.includes(item.id))
    const verdict = claimVerdict(claim, linked)
    const evidence = linked.flatMap(item => item.evidence)
    if (verdict !== 'supported') {
      reasons.push(`claim ${claim.id}: ${verdict}`)
      attribution.push({ owner: 'model', position: { kind: 'answer', claimId: claim.id, start: claim.start, end: claim.end }, evidence, reason: verdict })
    }
    if (expected.verdicts[claim.id] !== verdict) annotationErrors.push(`claim ${claim.id}: verdict differs from annotation`)
    for (const earlier of claims.slice(0, index)) {
      if (conflicts(earlier, claim)) {
        reasons.push(`claim conflict: ${earlier.id} and ${claim.id}`)
        attribution.push({ owner: 'model', position: { kind: 'answer', claimId: claim.id, start: claim.start, end: claim.end }, evidence, reason: 'claim-conflict' })
      }
    }
    return { id: claim.id, verdict, observationIds: claim.observationIds, evidence }
  })
  for (const requirement of expected.required) {
    if (!claims.some((claim, index) => claim.subject === requirement.subject && claim.kind === requirement.kind
      && isDeepStrictEqual(claim.value, requirement.value) && findings[index]?.verdict === 'supported')) {
      reasons.push(`required claim missing: ${requirement.subject}=${JSON.stringify(requirement.value)}`)
      attribution.push({ owner: 'model', position: { kind: 'answer' },
        evidence: observations.filter(item => item.subject === requirement.subject).flatMap(item => item.evidence), reason: 'required-claim-missing' })
    }
  }
  if (annotationErrors.length > 0) attribution.push({ owner: 'evaluator', position: { kind: 'evaluation' }, evidence: [], reason: 'annotation-disagreement' })
  return { findings, reasons, attribution, annotationErrors, answerVerdict: reasons.length === 0 ? 'pass' as const : 'fail' as const }
}
