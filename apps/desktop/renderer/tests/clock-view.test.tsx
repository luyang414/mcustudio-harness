import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ClockView, formatFrequency } from '../src/mcu/ClockView'
import { hardwareClockFixture } from '../src/mcu/fixtures/hardware-page-fixture'
import { clockModelFromView } from '../src/mcu/model/hardware-view-adapter'

const nativeClockNodes = [
  { id: 'IRC_SRC', kind: 'source', label: 'IRC' },
  { id: 'FRO_MUL', kind: 'multiplier', label: 'FRO PLL', inid: 'IRC_SRC', fixedFactor: 4 },
  { id: 'MAIN_SEL', kind: 'mux', label: 'MAINSEL', options: [
    { value: 'fro', label: 'FRO PLL', source: 'FRO_MUL' },
    { value: 'irc', label: 'IRC', source: 'IRC_SRC' },
  ] },
  { id: 'CPU_CLK', kind: 'output', label: 'CPU', inid: 'MAIN_SEL' },
  { id: 'FAST_DIV', kind: 'divider', inid: 'CPU_CLK', fixedFactor: 1 },
  { id: 'FAST_CLK', kind: 'output', label: 'FAST', inid: 'FAST_DIV' },
  { id: 'SLOW_DIV', kind: 'divider', inid: 'CPU_CLK', fixedFactor: 2 },
  { id: 'SLOW_CLK', kind: 'output', label: 'SLOW', inid: 'SLOW_DIV' },
  { id: 'UART0_CLK', kind: 'output', label: 'UART0', inid: 'SLOW_CLK' },
  { id: 'I3C0_CLK', kind: 'output', label: 'I3C0', inid: 'FAST_CLK' },
]

describe('ClockView', () => {
  it('formats frequencies from Hz without losing unknown values', () => {
    expect(formatFrequency(8_000_000)).toBe('8.00 MHz')
    expect(formatFrequency(16_000_000)).toBe('16.00 MHz')
    expect(formatFrequency(2_000_000)).toBe('2.00 MHz')
    expect(formatFrequency(500)).toBe('500 Hz')
    expect(formatFrequency(null)).toBe('未知')
  })

  it('renders a read-only schematic with a continuous system chain and local consumers', () => {
    const html = renderToStaticMarkup(<ClockView model={hardwareClockFixture} />)
    expect(html).toContain('<svg')
    expect(html).toContain('只读时钟树整图')
    expect(html).toContain('PLL')
    expect(html).toContain('HSI')
    expect(html).toContain('SW')
    expect(html).toContain('AHB PRESC')
    expect(html).toContain('data-clock-wire="SYSCLK_CLK:AHB_DIV"')
    expect(html).toContain('data-clock-wire="APB_DIV:PCLK_CLK"')
    expect(html).toContain('data-clock-source="PCLK_CLK"')
    expect(html).not.toContain('data-clock-wire="PCLK_CLK:USART1_CLK"')
    expect(html).toContain('USART1')
    expect(html).toContain('TIM2')
    expect(html).toContain('6.00 MHz')
    expect(html).toContain('3.00 MHz')
    expect(html).not.toContain('<select')
    expect(html).not.toContain('consumerPath')
  })

  it('shows mux option labels and bits, and highlights the selected input', () => {
    const html = renderToStaticMarkup(<ClockView model={hardwareClockFixture} />)
    expect(html).toContain('HSISYS')
    expect(html).toContain('bit 0')
    expect(html).toContain('bit 2')
    expect(html).toContain('selectedOption')
  })

  it('uses the existing AHB output to fork two independent APB paths', () => {
    const apbNodes = [
      { id: 'APB1_DIV', kind: 'divider', inid: 'HCLK_CLK', fixedFactor: 1 },
      { id: 'PCLK1_CLK', kind: 'output', label: 'PCLK1', inid: 'APB1_DIV' },
      { id: 'APB2_DIV', kind: 'divider', inid: 'HCLK_CLK', fixedFactor: 2 },
      { id: 'PCLK2_CLK', kind: 'output', label: 'PCLK2', inid: 'APB2_DIV' },
    ]
    const html = renderToStaticMarkup(<ClockView model={{
      ...hardwareClockFixture,
      nodes: [...hardwareClockFixture.nodes.slice(0, 7), ...apbNodes],
      values: { PCLK1_CLK: 6_000_000, PCLK2_CLK: 3_000_000 },
    }} />)
    expect(html).toContain('data-clock-fork="HCLK_CLK"')
    expect(html).toContain('data-clock-wire="HCLK_CLK:APB1_DIV"')
    expect(html).toContain('data-clock-wire="HCLK_CLK:APB2_DIV"')
    expect(html).toMatch(/data-node-id="PCLK1_CLK"[^>]*>.*?6\.00 MHz/)
    expect(html).toMatch(/data-node-id="PCLK2_CLK"[^>]*>.*?3\.00 MHz/)
  })

  it('uses declared native node IDs to render the main line and two independent bus branches', () => {
    const { device, pack } = hardwareClockFixture
    const model = clockModelFromView({
      pack, nodes: nativeClockNodes, formulas: {}, values: {},
      layout: { trunk: 'CPU_CLK', buses: ['FAST_CLK', 'SLOW_CLK'] },
      paths: [], selected: null,
    }, device)
    const html = renderToStaticMarkup(<ClockView model={model} />)
    const overview = html.split('外设与输出时钟')[0]

    expect(overview).toContain('data-clock-wire="MAIN_SEL:CPU_CLK"')
    expect(overview).toContain('data-clock-fork="CPU_CLK"')
    expect(overview).toContain('data-clock-wire="CPU_CLK:FAST_DIV"')
    expect(overview).toContain('data-clock-wire="CPU_CLK:SLOW_DIV"')
    expect(overview).toContain('data-node-id="FRO_MUL"')
    expect(html).toContain('data-clock-source="SLOW_CLK"')
    expect(html).not.toContain('data-clock-wire="SLOW_CLK:UART0_CLK"')
  })

  it('infers the shared system chain for native IDs when layout hints are absent', () => {
    const model = {
      ...hardwareClockFixture,
      nodes: nativeClockNodes,
      paths: [
        { instance: 'I3C0', consumerPath: ['MAIN_SEL', 'CPU_CLK', 'FAST_DIV', 'FAST_CLK', 'I3C0_CLK'], activePath: null, values: {} },
        { instance: 'UART0', consumerPath: ['MAIN_SEL', 'CPU_CLK', 'SLOW_DIV', 'SLOW_CLK', 'UART0_CLK'], activePath: null, values: {} },
      ],
    }
    const html = renderToStaticMarkup(<ClockView model={model} />)
    const overview = html.split('外设与输出时钟')[0]

    expect(overview).toContain('data-clock-wire="MAIN_SEL:CPU_CLK"')
    expect(overview).not.toContain('data-node-id="UART0_CLK"')
    expect(overview).not.toContain('data-node-id="I3C0_CLK"')
    expect(html).toContain('data-node-id="UART0_CLK"')
    expect(html).toContain('data-node-id="I3C0_CLK"')
  })

  it('identifies the PLL prescaler selector by name even when PLLSRC calls the option HSE', () => {
    const html = renderToStaticMarkup(<ClockView model={{
      ...hardwareClockFixture,
      nodes: hardwareClockFixture.nodes.map(node => node.id === 'PLL_SRC_SEL' ? {
        ...node,
        options: [{ value: 'PLLXTPRE', label: 'HSE', source: 'PLL_XTPRE_SEL' }],
      } : node).concat({ id: 'PLL_XTPRE_SEL', kind: 'mux', label: 'PLLXTPRE' }),
    }} />)
    const overview = html.split('外设与输出时钟')[0]
    expect(overview).toMatch(/data-node-id="PLL_XTPRE_SEL".*?data-source-id="PLL_XTPRE_SEL"[^>]*>.*?HSE<small>PLLXTPRE<\/small>/)
  })

  it('shows all candidate IDs on a local mux without drawing wires across the page', () => {
    const html = renderToStaticMarkup(<ClockView model={{
      ...hardwareClockFixture,
      nodes: [
        ...hardwareClockFixture.nodes,
        { id: 'MCO_SEL', kind: 'mux', label: 'MCOSEL', options: [
          { value: 'SYSCLK', label: 'SYSCLK', source: 'SYSCLK_CLK', bit: 0 },
          { value: 'PCLK', label: 'PCLK', source: 'APB_DIV', bit: 6 },
        ] },
        { id: 'MCO_DIV', kind: 'divider', label: 'MCOPRE', inid: 'MCO_SEL', fixedFactor: 1 },
        { id: 'MCO_CLK', kind: 'output', label: 'MCO', inid: 'MCO_DIV' },
      ],
      inputs: {},
    }} />)
    expect(html).toContain('工程时钟未配置')
    expect(html).not.toContain('selectedOption')
    expect(html).toMatch(/data-node-id="MCO_SEL".*?data-source-id="SYSCLK_CLK".*?data-source-id="APB_DIV"/)
    expect(html).toContain('data-clock-wire="MCO_SEL:MCO_DIV"')
    expect(html).toContain('data-clock-wire="MCO_DIV:MCO_CLK"')
    expect(html).not.toMatch(/data-clock-wire="\w+:MCO_SEL"/)
  })

  it('marks an invalid node with a warning and unknown values as 未知', () => {
    const model = {
      ...hardwareClockFixture,
      valid: { ...hardwareClockFixture.valid, HCLK_CLK: false },
      values: { ...hardwareClockFixture.values, HCLK_CLK: null },
    }
    const html = renderToStaticMarkup(<ClockView model={model} />)
    expect(html).toContain('⚠')
    expect(html).toContain('未知')
  })

  it('shows a source-conflict warning next to the known USB frequency', () => {
    const { device, paths } = hardwareClockFixture
    const clock = {
      ...hardwareClockFixture,
      nodes: [...hardwareClockFixture.nodes, { id: 'USB_CLK', kind: 'output', label: 'USB', inid: 'PLL_MUL' }],
      values: { ...hardwareClockFixture.values, USB_CLK: 48_000_000 },
      paths,
      selected: paths[0]!,
    }
    const sdk = clockModelFromView({ ...clock, valid: { USB_CLK: null }, sourceConflicts: { USB_CLK: 'usb-sdk' } }, device)
    const manual = clockModelFromView({ ...clock, valid: { USB_CLK: true } }, device)
    const html = renderToStaticMarkup(<ClockView model={sdk} />)
    expect(html).toMatch(/data-node-id="USB_CLK"[^>]*>.*?48\.00 MHz.*?aria-label="时钟配置来源冲突"/)
    expect(html).toContain('usb-sdk')
    expect(renderToStaticMarkup(<ClockView model={manual} />)).not.toContain('时钟配置来源冲突')
  })

  it('renders an empty state without clock nodes', () => {
    const html = renderToStaticMarkup(<ClockView model={{ ...hardwareClockFixture, nodes: [] }} />)
    expect(html).toContain('没有返回可展示的时钟节点')
  })
})
