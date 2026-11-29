import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ClockView, clockPathText, formatFrequency, isActivePathComplete } from '../src/mcu/ClockView'
import { hardwareClockFixture } from '../src/mcu/fixtures/hardware-page-fixture'

describe('ClockView', () => {
  it('formats frequencies from Hz without losing unknown values', () => {
    expect(formatFrequency(8_000_000)).toBe('8.00 MHz')
    expect(formatFrequency(16_000_000)).toBe('16.00 MHz')
    expect(formatFrequency(2_000_000)).toBe('2.00 MHz')
    expect(formatFrequency(500)).toBe('500 Hz')
    expect(formatFrequency(null)).toBe('未知')
  })

  it('uses the complete consumerPath and marks evidence state', () => {
    const usart = hardwareClockFixture.paths[0]!
    const tim = hardwareClockFixture.paths[1]!
    expect(clockPathText(usart)).toBe('SYSCLK → HCLK → PCLK → USART1')
    expect(isActivePathComplete(usart)).toBe(true)
    expect(isActivePathComplete(tim)).toBe(false)
  })

  it('renders USART1, TIM2 and ADC1 paths with derived values', () => {
    const html = renderToStaticMarkup(<ClockView model={hardwareClockFixture} />)
    expect(html).toContain('USART1')
    expect(html).toContain('SYSCLK → HCLK → PCLK → USART1')
    expect(html).toContain('TIM2')
    expect(html).toContain('16.00 MHz')
    expect(html).toContain('ADC1')
    expect(html).toContain('2.00 MHz')
    expect(html).toContain('上游未确定')
    expect(html).toContain('活动路径已确认')
  })

  it('renders an empty state without consumer paths', () => {
    const html = renderToStaticMarkup(<ClockView model={{ ...hardwareClockFixture, paths: [] }} />)
    expect(html).toContain('没有返回可展示的时钟')
  })
})
