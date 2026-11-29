import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { HardwarePin } from '../../src/hardware-views-contract.js'
import { PinDiagram, defaultPinFor, isSampleHighlight, pinFunctionOptions, pinMatches, pinMatchesFilter, pinsBySide } from '../src/mcu/HardwareView'

const pins: HardwarePin[] = [
  { number: 42, pad: 'PA9', port: 'GPIOA', kind: 'gpio', side: 'left', functions: [{ signal: 'USART1_TX', value: 'GPIO_AF1_USART1', af: 1 }] },
  { number: 43, pad: 'PA10', port: 'GPIOA', kind: 'gpio', side: 'left', functions: [{ signal: 'USART1_RX', value: 'GPIO_AF1_USART1', af: 1 }] },
  { number: 12, pad: 'VSSA', kind: 'ground', side: 'left', functions: [] },
  { number: 13, pad: 'VCCA', kind: 'power', side: 'left', functions: [] },
  { number: 1, pad: 'P1', port: 'GPIOA', kind: 'gpio', side: 'top', functions: [{ signal: 'GPIO_Input', value: 'GPIO_Input' }] },
]

describe('HardwareView pin helpers', () => {
  it('matches pad, port, number and function names', () => {
    expect(pinMatches(pins[0]!, 'pa9')).toBe(true)
    expect(pinMatches(pins[0]!, '42')).toBe(true)
    expect(pinMatches(pins[0]!, 'USART1_TX')).toBe(true)
    expect(pinMatches(pins[0]!, 'GPIOA')).toBe(true)
    expect(pinMatches(pins[1]!, 'USART2')).toBe(false)
  })

  it('filters by function signal and exposes sorted options', () => {
    expect(pinMatchesFilter(pins[0]!, '', 'USART1_TX')).toBe(true)
    expect(pinMatchesFilter(pins[1]!, '', 'USART1_TX')).toBe(false)
    expect(pinMatchesFilter(pins[0]!, 'PA9', 'USART1_TX')).toBe(true)
    expect(pinFunctionOptions(pins)).toEqual(['GPIO_Input', 'USART1_RX', 'USART1_TX'])
  })

  it('selects PA9/42 as the sample default and highlights both PA9 and PA10', () => {
    const pc4: HardwarePin = { number: 24, pad: 'PC4', port: 'GPIOC', kind: 'gpio', side: 'left', functions: [{ signal: 'USART1_TX', value: 'GPIO_AF9_USART1', af: 9 }] }
    expect(defaultPinFor([pc4, ...pins])).toBe(pins[0])
    expect(defaultPinFor([pc4])).toBeUndefined()
    expect(isSampleHighlight(pins[0]!)).toBe(true)
    expect(isSampleHighlight(pins[1]!)).toBe(true)
    expect(isSampleHighlight(pc4)).toBe(false)
  })

  it('groups and orders pins clockwise for LQFP64 corners', () => {
    const sides = pinsBySide(pins)
    expect(sides.left.map(pin => pin.number)).toEqual([12, 13, 42, 43])
    expect(sides.top.map(pin => pin.number)).toEqual([1])
    expect(sides.right).toEqual([])
    expect(sides.bottom).toEqual([])

    const full: HardwarePin[] = Array.from({ length: 64 }, (_, index) => {
      const number = index + 1
      const side = number <= 16 ? 'left' : number <= 32 ? 'bottom' : number <= 48 ? 'right' : 'top'
      return { number, pad: `P${number}`, kind: 'gpio', side, functions: [] } as HardwarePin
    })
    const ordered = pinsBySide(full)
    expect(ordered.left.map(pin => pin.number)).toEqual(Array.from({ length: 16 }, (_, index) => index + 1))
    expect(ordered.bottom.map(pin => pin.number)).toEqual(Array.from({ length: 16 }, (_, index) => index + 17))
    expect(ordered.right.map(pin => pin.number)).toEqual(Array.from({ length: 16 }, (_, index) => 48 - index))
    expect(ordered.top.map(pin => pin.number)).toEqual(Array.from({ length: 16 }, (_, index) => 64 - index))
    expect([ordered.bottom.at(-1)?.number, ordered.right.at(-1)?.number]).toEqual([32, 33])
    expect([ordered.right[0]?.number, ordered.top.at(-1)?.number]).toEqual([48, 49])
    expect([ordered.top[0]?.number, ordered.left[0]?.number]).toEqual([64, 1])
  })

  it('renders pad and function labels', () => {
    const html = renderToStaticMarkup(<PinDiagram pins={pins} selected={pins[0]} query="" zoom={1} onSelect={() => {}} />)
    expect(html).toContain('PA9')
    expect(html).toContain('USART1_TX')
    expect(html).toContain('VSSA')
    expect(html).toContain('VCCA')
  })
})
