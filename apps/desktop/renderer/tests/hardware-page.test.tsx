import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { HardwarePage } from '../src/mcu/HardwarePage'

describe('HardwarePage', () => {
  it('renders the pin tab by default and keeps all tab labels', () => {
    const html = renderToStaticMarkup(
      <HardwarePage pin={<span>PINS</span>} peripheral={<span>PERIPHERALS</span>} clock={<span>CLOCK</span>} />,
    )
    expect(html).toContain('PINS')
    expect(html).not.toContain('PERIPHERALS')
    expect(html).not.toContain('CLOCK')
    expect(html).toContain('引脚')
    expect(html).toContain('外设')
    expect(html).toContain('时钟')
    expect(html).not.toContain('证据')
  })

  it('renders the requested initial tab', () => {
    const html = renderToStaticMarkup(
      <HardwarePage pin={<span>PINS</span>} peripheral={<span>PERIPHERALS</span>} clock={<span>CLOCK</span>} initialTab="clock" />,
    )
    expect(html).toContain('CLOCK')
    expect(html).not.toContain('PINS')
    expect(html).toContain('aria-selected="true"')
  })

  it('renders actions inside the tab bar when provided', () => {
    const html = renderToStaticMarkup(
      <HardwarePage
        pin={<span>PINS</span>}
        peripheral={<span>PERIPHERALS</span>}
        clock={<span>CLOCK</span>}
        actions={<span>ACTIONS</span>}
      />,
    )
    expect(html).toContain('ACTIONS')
    expect(html.indexOf('ACTIONS')).toBeGreaterThan(html.indexOf('id="hardware-tab-clock"'))
    expect(html.indexOf('ACTIONS')).toBeLessThan(html.indexOf('id="hardware-panel-pins"'))
  })

  it('renders the panel with a stable tab relation', () => {
    const html = renderToStaticMarkup(
      <HardwarePage pin={<span>PINS</span>} peripheral={<span>PERIPHERALS</span>} clock={<span>CLOCK</span>} initialTab="peripherals" />,
    )
    expect(html).toContain('id="hardware-tab-peripherals"')
    expect(html).toContain('id="hardware-panel-peripherals"')
    expect(html).toContain('aria-labelledby="hardware-tab-peripherals"')
  })
})
