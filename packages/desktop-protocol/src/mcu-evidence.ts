import { arrayAt, child, enumAt, fail, intAt, recordAt, stringAt } from './validation.js'

export type McuStage = 'build' | 'flash' | 'debug' | 'function'
export const MCU_OBSERVATION_STATUSES = ['verified', 'failed', 'unverified', 'not-run', 'insufficient-evidence'] as const
export type ObservationStatus = typeof MCU_OBSERVATION_STATUSES[number]

export interface ReceiptEvidenceRef {
  readonly kind: 'receipt'
  readonly sessionId: string
  readonly branchId: string
  readonly turnId: string
  readonly messageId: string
  readonly toolCallId: string
  readonly field: 'stdout' | 'stderr' | 'details'
}

export interface LocalEvidenceRef {
  readonly kind: 'local'
  readonly recordId: string
  readonly field: string
}

export type EvidenceRef = ReceiptEvidenceRef | LocalEvidenceRef

export const MCU_OBSERVATION_STAGES = {
  'build.errors': 'build',
  'flash.image': 'flash',
  'flash.image_binding': 'flash',
  'debug.breakpoint': 'debug',
  'debug.led_reg_read': 'debug',
  'debug.led_function': 'debug',
  'serial.echo': 'function',
  'serial.current_build': 'function',
  'led.physical': 'function',
} as const satisfies Record<string, McuStage>

export interface ObservationValues {
  readonly 'build.errors': number
  readonly 'flash.image': { readonly programmed: number; readonly identical: number }
  readonly 'flash.image_binding': 'matched'
  readonly 'debug.breakpoint': string
  readonly 'debug.led_reg_read': number | 'failed'
  readonly 'debug.led_function': 'executed'
  readonly 'serial.echo': 'pass' | 'mismatch'
  readonly 'serial.current_build': 'pass'
  readonly 'led.physical': 'on' | 'off'
}

export type ObservationSubject = keyof ObservationValues
export type Observation = {
  [Subject in ObservationSubject]: {
    readonly id: string
    readonly subject: Subject
    readonly stage: typeof MCU_OBSERVATION_STAGES[Subject]
    readonly status: ObservationStatus
    readonly value?: ObservationValues[Subject]
    readonly evidence: readonly EvidenceRef[]
    readonly reason: string
    readonly parserVersion: number
  }
}[ObservationSubject]

export const CLAIM_KINDS = ['assertion', 'negation', 'condition', 'quote'] as const
export const CLAIM_VERDICTS = ['supported', 'unsupported', 'contradicted'] as const
export type ClaimVerdict = typeof CLAIM_VERDICTS[number]
export type ClaimValue = ObservationValues[ObservationSubject] | ObservationStatus | 'pass'

export interface ClaimStatement {
  readonly subject: ObservationSubject | 'workflow.complete'
  readonly value: ClaimValue
  readonly kind: typeof CLAIM_KINDS[number]
}

export interface Claim extends ClaimStatement {
  readonly id: string
  readonly start: number
  readonly end: number
  readonly text: string
  readonly observationIds: readonly string[]
}

export interface Attribution {
  readonly owner: 'model' | 'skill' | 'harness' | 'permission' | 'tool' | 'device' | 'evaluator' | 'unknown'
  readonly position: { readonly kind: 'receipt'; readonly observationId: string }
    | { readonly kind: 'answer'; readonly claimId?: string; readonly start?: number; readonly end?: number }
    | { readonly kind: 'evaluation' }
  readonly evidence: readonly EvidenceRef[]
  readonly reason: string
}


function evidenceRefAt(value: unknown, path: string): EvidenceRef {
  const ref = recordAt(value, path)
  if (ref['kind'] === 'receipt') {
    return {
      kind: 'receipt',
      sessionId: stringAt(ref['sessionId'], child(path, 'sessionId'), { min: 1 }),
      branchId: stringAt(ref['branchId'], child(path, 'branchId'), { min: 1 }),
      turnId: stringAt(ref['turnId'], child(path, 'turnId'), { min: 1 }),
      messageId: stringAt(ref['messageId'], child(path, 'messageId'), { min: 1 }),
      toolCallId: stringAt(ref['toolCallId'], child(path, 'toolCallId'), { min: 1 }),
      field: enumAt(ref['field'], child(path, 'field'), ['stdout', 'stderr', 'details']),
    }
  }
  if (ref['kind'] === 'local') {
    return {
      kind: 'local',
      recordId: stringAt(ref['recordId'], child(path, 'recordId'), { min: 1 }),
      field: stringAt(ref['field'], child(path, 'field'), { min: 1 }),
    }
  }
  return fail(child(path, 'kind'), 'invalid evidence reference kind')
}

export function observationsAt(value: unknown, path: string): readonly Observation[] {
  const ids = new Set<string>()
  return arrayAt(value, path, (entry, at) => {
    const row = recordAt(entry, at)
    const id = stringAt(row['id'], child(at, 'id'), { min: 1 })
    if (ids.has(id)) fail(child(at, 'id'), 'duplicate observation ID')
    ids.add(id)
    const subject = enumAt(row['subject'], child(at, 'subject'), Object.keys(MCU_OBSERVATION_STAGES) as ObservationSubject[])
    const status = enumAt(row['status'], child(at, 'status'), MCU_OBSERVATION_STATUSES)
    const evidence = arrayAt(row['evidence'], child(at, 'evidence'), evidenceRefAt)
    if (status !== 'unverified' && status !== 'insufficient-evidence' && evidence.length === 0) {
      fail(child(at, 'evidence'), 'evidence is required for this observation status')
    }
    const reason = stringAt(row['reason'], child(at, 'reason'), { min: 1, max: 240 })
    const parserVersion = intAt(row['parserVersion'], child(at, 'parserVersion'), { min: 1 })
    const valueFor = <Subject extends ObservationSubject>(selected: Subject): ObservationValues[Subject] => {
      const raw = row['value']
      const invalid = (): never => fail(child(at, 'value'), `invalid value for ${selected}`)
      if (selected === 'build.errors') return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw as ObservationValues[Subject] : invalid()
      if (selected === 'flash.image') {
        const image = raw === undefined ? undefined : recordAt(raw, child(at, 'value'))
        if (image === undefined || Object.keys(image).length !== 2
          || typeof image['programmed'] !== 'number' || !Number.isSafeInteger(image['programmed']) || image['programmed'] < 0
          || typeof image['identical'] !== 'number' || !Number.isSafeInteger(image['identical']) || image['identical'] < 0) return invalid()
        return { programmed: image['programmed'], identical: image['identical'] } as ObservationValues[Subject]
      }
      if (selected === 'flash.image_binding') return raw === 'matched' ? raw as ObservationValues[Subject] : invalid()
      if (selected === 'debug.breakpoint') return stringAt(raw, child(at, 'value'), { min: 1 }) as ObservationValues[Subject]
      if (selected === 'debug.led_reg_read') return raw === 'failed' || typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 && raw <= 0xffffffff
        ? raw as ObservationValues[Subject] : invalid()
      if (selected === 'debug.led_function') return raw === 'executed' ? raw as ObservationValues[Subject] : invalid()
      if (selected === 'serial.echo') return enumAt(raw, child(at, 'value'), ['pass', 'mismatch']) as ObservationValues[Subject]
      if (selected === 'serial.current_build') return raw === 'pass' ? raw as ObservationValues[Subject] : invalid()
      return enumAt(raw, child(at, 'value'), ['on', 'off']) as ObservationValues[Subject]
    }
    const result = {
      id,
      subject,
      stage: enumAt(row['stage'], child(at, 'stage'), [MCU_OBSERVATION_STAGES[subject]]),
      status,
      ...(row['value'] === undefined && status !== 'verified' ? {} : { value: valueFor(subject) }),
      evidence,
      reason,
      parserVersion,
    }
    return result as Observation
  })
}
