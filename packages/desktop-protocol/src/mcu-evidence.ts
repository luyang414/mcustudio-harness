import { arrayAt, child, enumAt, fail, intAt, optionalAt, recordAt, stringAt } from './validation.js'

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
  /** Build ownership metadata; present only when the Host verified a receipt. */
  readonly project?: string
  readonly target?: string
  readonly sourceManifestSha256?: string
  readonly artifactSha256?: string
}

export interface UsartProposalView {
  readonly instance: 'USART1'
  readonly pins: {
    readonly before: readonly string[]
    readonly after: readonly string[]
  }
  readonly clock: {
    readonly before: string
    readonly after: string
  }
  readonly baud?: {
    readonly before: number
    readonly after: number
  }
  readonly reason: string
}

function pinList(value: unknown, path: string): readonly string[] {
  const rows = arrayAt(value, path, (item, at) => stringAt(item, at, { min: 1, max: 8 }))
  if (rows.length > 4 || new Set(rows).size !== rows.length) fail(path, 'expected 0-4 unique pins')
  return rows
}

export function usartProposalAt(value: unknown, path = 'usartProposal'): UsartProposalView {
  const row = recordAt(value, path)
  if (row['instance'] !== 'USART1') fail(child(path, 'instance'), 'expected USART1')
  const pins = recordAt(row['pins'], child(path, 'pins'))
  const clock = recordAt(row['clock'], child(path, 'clock'))
  const baud = optionalAt(row['baud'], child(path, 'baud'), (item, at) => {
    const raw = recordAt(item, at)
    return { before: intAt(raw['before'], child(at, 'before'), { min: 1 }), after: intAt(raw['after'], child(at, 'after'), { min: 1 }) }
  })
  return {
    instance: 'USART1',
    pins: { before: pinList(pins['before'], child(child(path, 'pins'), 'before')), after: pinList(pins['after'], child(child(path, 'pins'), 'after')) },
    clock: {
      before: stringAt(clock['before'], child(child(path, 'clock'), 'before'), { min: 1, max: 64 }),
      after: stringAt(clock['after'], child(child(path, 'clock'), 'after'), { min: 1, max: 64 }),
    },
    ...(baud === undefined ? {} : { baud }),
    reason: stringAt(row['reason'], child(path, 'reason'), { min: 1, max: 2048 }),
  }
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
    const project = optionalAt(row['project'], child(at, 'project'), (item, itemPath) => stringAt(item, itemPath, { min: 1, max: 4096 }))
    const target = optionalAt(row['target'], child(at, 'target'), (item, itemPath) => stringAt(item, itemPath, { min: 1, max: 256 }))
    const manifest = optionalAt(row['sourceManifestSha256'], child(at, 'sourceManifestSha256'), (item, itemPath) => stringAt(item, itemPath, { min: 71, max: 71 }))
    const artifact = optionalAt(row['artifactSha256'], child(at, 'artifactSha256'), (item, itemPath) => stringAt(item, itemPath, { min: 71, max: 71 }))
    return { stage, status, ...(count === undefined ? {} : { count }),
      evidence: { sessionId: id('sessionId'), turnId: id('turnId'), messageId: id('messageId'), toolCallId: id('toolCallId') },
      ...(project === undefined ? {} : { project }), ...(target === undefined ? {} : { target }),
      ...(manifest === undefined ? {} : { sourceManifestSha256: manifest }), ...(artifact === undefined ? {} : { artifactSha256: artifact }) }
  })
  if (rows.length > MCU_STAGES.length || new Set(rows.map(row => row.stage)).size !== rows.length) {
    fail(path, 'expected at most one observation per MCU stage')
  }
  return rows
}
