import { describe, expect, it } from 'vitest'
import { parseUsartProposal } from '../src/mcu-usart-proposal.ts'

describe('parseUsartProposal', () => {
  it('accepts a bounded USART1 proposal', () => {
    expect(parseUsartProposal({
      instance: 'USART1',
      pins: { before: ['PA9', 'PA10'], after: ['PA9', 'PA10'] },
      clock: { before: 'PCLK', after: 'PCLK' },
      reason: '115200 → 9600',
    })).toMatchObject({ instance: 'USART1', clock: { before: 'PCLK', after: 'PCLK' } })
  })

  it('rejects writes to another instance or invalid pins', () => {
    expect(() => parseUsartProposal({
      instance: 'USART2', pins: { before: [], after: [] }, clock: { before: 'PCLK', after: 'PCLK' }, reason: 'x',
    })).toThrow('USART1')
    expect(() => parseUsartProposal({
      instance: 'USART1', pins: { before: ['PA9'], after: ['not-a-pin'] }, clock: { before: 'PCLK', after: 'PCLK' }, reason: 'x',
    })).toThrow('invalid pin')
  })

  it('rejects missing reason and malformed clock', () => {
    expect(() => parseUsartProposal({ instance: 'USART1', pins: { before: [], after: [] }, clock: { before: 'PCLK', after: '' }, reason: 'x' }))
      .toThrow('clock')
    expect(() => parseUsartProposal({ instance: 'USART1', pins: { before: [], after: [] }, clock: { before: 'PCLK', after: 'PCLK' }, reason: '  ' }))
      .toThrow('reason')
  })
})
