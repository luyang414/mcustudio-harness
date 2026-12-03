import { arrayAt, child, fail, intAt, optionalAt, recordAt, stringAt } from './validation.js'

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
