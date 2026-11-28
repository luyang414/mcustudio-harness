import { arrayAt, child, enumAt, fail, intAt, recordAt, stringAt } from './validation.js'

export const MCU_STAGES = ['build', 'flash', 'debug', 'function'] as const

export interface EvidenceRef {
  readonly sessionId: string
  readonly turnId: string
  readonly messageId: string
  readonly toolCallId: string
}

const RESULTS = {
  build: ['passed', 'failed', 'insufficient-evidence'],
  flash: ['identical', 'written', 'insufficient-evidence'],
  debug: ['breakpoint-hit', 'failed', 'insufficient-evidence'],
  function: ['echo-matched', 'echo-mismatch', 'insufficient-evidence'],
} as const

export interface Observation {
  readonly stage: typeof MCU_STAGES[number]
  readonly status: typeof RESULTS[keyof typeof RESULTS][number]
  readonly count?: number
  readonly evidence?: EvidenceRef
}

export function observationsAt(value: unknown, path: string): readonly Observation[] {
  const rows = arrayAt(value, path, (entry, at): Observation => {
    const row = recordAt(entry, at)
    const stage = enumAt(row['stage'], child(at, 'stage'), MCU_STAGES)
    const status = enumAt(row['status'], child(at, 'status'), RESULTS[stage])
    const count = status === 'written'
      ? intAt(row['count'], child(at, 'count'), { min: 1, max: 0xffffffff }) : undefined
    if (status === 'insufficient-evidence' && row['evidence'] === undefined) return { stage, status }
    const evidence = recordAt(row['evidence'], child(at, 'evidence'))
    const id = (key: keyof EvidenceRef) => stringAt(evidence[key], at + '.evidence.' + key, { min: 1, max: 4096 })
    return { stage, status, ...(count === undefined ? {} : { count }),
      evidence: { sessionId: id('sessionId'), turnId: id('turnId'), messageId: id('messageId'), toolCallId: id('toolCallId') } }
  })
  if (rows.length > MCU_STAGES.length || new Set(rows.map(row => row.stage)).size !== rows.length) {
    fail(path, 'expected at most one observation per MCU stage')
  }
  return rows
}
