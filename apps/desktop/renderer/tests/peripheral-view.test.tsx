import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { hardwarePeripheralFixture } from '../src/mcu/fixtures/hardware-page-fixture'
import { PeripheralView, groupInstances, parameterSourceLabel, parameterValueText, visibleParameters } from '../src/mcu/PeripheralView'

describe('PeripheralView', () => {
  it('groups all fixture instances by ipType without type-specific branches', () => {
    const groups = groupInstances(hardwarePeripheralFixture.instances)
    expect(groups.map(group => group.ipType)).toEqual(['USART', 'SPI', 'I2C', 'TIM', 'ADC'])
    expect(groups.find(group => group.ipType === 'USART')?.items.map(item => item.name)).toEqual(['USART1', 'USART3'])
  })

  it('formats effective values and their sources', () => {
    const baud = hardwarePeripheralFixture.instances[0]!.modules[1]!.parameters[0]!
    expect(parameterValueText(baud)).toBe('115200 bps')
    expect(parameterSourceLabel('project')).toBe('工程值')

    const mode = hardwarePeripheralFixture.instances[0]!.modules[0]!.parameters[0]!
    expect(parameterValueText({ ...mode, effectiveValue: 'rs485' })).toBe('RS485')
    expect(parameterValueText({ ...mode, effectiveValue: true })).toBe('是')
    expect(parameterValueText({ ...mode, effectiveValue: null })).toBe('—')
  })

  it('filters removed parameters from the render tree', () => {
    const i2c = hardwarePeripheralFixture.instances.find(instance => instance.name === 'I2C1')!
    const module = i2c.modules.find(item => item.key === 'Parameter')!
    expect(visibleParameters(module).some(parameter => parameter.key === 'DataHoldTime')).toBe(false)
  })

  it('renders the selected instance and all navigable groups', () => {
    const html = renderToStaticMarkup(<PeripheralView model={hardwarePeripheralFixture} />)
    expect(html).toContain('USART1')
    expect(html).toContain('SPI1')
    expect(html).toContain('I2C1')
    expect(html).toContain('TIM2')
    expect(html).toContain('TIM3')
    expect(html).toContain('ADC1')
    expect(html).toContain('USART3')
    expect(html).toContain('115200 bps')
  })

  it('does not render removed I2C1 fields', () => {
    const html = renderToStaticMarkup(<PeripheralView model={hardwarePeripheralFixture} initialInstance="I2C1" />)
    expect(html).toContain('I2C1')
    expect(html).not.toContain('DataHoldTime')
    expect(html).toContain('100000 Hz')
  })

  it('renders TIM3 counter period and USART3 override option', () => {
    const tim3 = renderToStaticMarkup(<PeripheralView model={hardwarePeripheralFixture} initialInstance="TIM3" />)
    expect(tim3).toContain('65535')
    const usart3 = renderToStaticMarkup(<PeripheralView model={hardwarePeripheralFixture} initialInstance="USART3" />)
    expect(usart3).toContain('RS485')
    expect(usart3).toContain('9600 bps')
  })
})
