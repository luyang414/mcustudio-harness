import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { HardwarePin } from '../../src/hardware-views-contract.js'
import {
  HardwarePageActions, PinDetailContent, PinDiagram, defaultPinFor, formatPinNumber, hardwareErrorMessage, isSampleHighlight,
  packVersionLabel, pinAssignmentLabel, pinDiagramLayout, pinFunctionOptions, pinKindDescription, pinKindLabel, pinMatches, pinMatchesFilter, pinsBySide,
} from '../src/mcu/HardwareView'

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
    expect(pinAssignmentLabel(pins[0]!)).toBe('USART1_TX')
    expect(pinAssignmentLabel(pins[1]!)).toBe('USART1_RX')
    expect(pinAssignmentLabel(pc4)).toBeUndefined()
    expect(formatPinNumber(pins[0]!, 64)).toBe('42')
    expect(formatPinNumber({ number: 5 }, 64)).toBe('05')
    expect(formatPinNumber({ number: 5 }, 100)).toBe('005')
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

    const layout = pinDiagramLayout(full)
    expect(layout.packageSize).toBe(600)
    expect(layout.width).toBe(816)
    expect(layout.height).toBe(816)
  })

  it('renders pad, number, part and assigned function labels', () => {
    const html = renderToStaticMarkup(<PinDiagram pins={pins} selected={pins[0]} query="" device={{ part: 'PY32F072R1BT7-E', package: 'LQFP64' }} onSelect={() => {}} />)
    expect(html).toContain('PA9')
    expect(html).toContain('USART1_TX')
    expect(html).toContain('VSSA')
    expect(html).toContain('VCCA')
    expect(html).toContain('PY32F072R1BT7-E')
    expect(html).toContain('LQFP 64')
    expect(html).toContain('42')
    expect(html).toContain('引脚图')
  })

  it('marks power, ground and non-GPIO kinds in the diagram and detail', () => {
    expect(pinKindLabel('power')).toBe('电源')
    expect(pinKindLabel('ground')).toBe('接地')
    expect(pinKindDescription('ground')).toBe('接地引脚，无复用功能')
    expect(pinKindDescription('power')).toBe('电源引脚，无复用功能')

    const html = renderToStaticMarkup(<PinDiagram pins={pins} selected={undefined} query="" device={{ part: 'PY32F072R1BT7-E', package: 'LQFP64' }} onSelect={() => {}} />)
    expect(html).toContain('data-pin-kind="ground"')
    expect(html).toContain('data-pin-kind="power"')
    expect(html).toContain('接地')
    expect(html).toContain('电源')

    const ground = renderToStaticMarkup(<PinDetailContent pin={pins[2]!} />)
    expect(ground).toContain('接地引脚，无复用功能')
    expect(ground).not.toContain('未收录复用功能')
    const power = renderToStaticMarkup(<PinDetailContent pin={pins[3]!} />)
    expect(power).toContain('电源引脚，无复用功能')

    const gpioWithoutFunctions: HardwarePin = { number: 10, pad: 'PC0', port: 'GPIOC', kind: 'gpio', side: 'left', functions: [] }
    expect(renderToStaticMarkup(<PinDetailContent pin={gpioWithoutFunctions} />)).toContain('未收录复用功能')
  })

  it('shows the session and project package versions when they differ', () => {
    const view = {
      device: { part: 'PY32F072R1BT7-E', package: 'LQFP64' },
      pack: { skillId: 'kb-mcu-puya-py32f072e', version: '0.1.0', fingerprint: `sha256:${'a'.repeat(64)}`, distribution: 'local_only' },
      source: 'session' as const,
      projectPack: { skillId: 'kb-mcu-puya-py32f072e', version: '0.2.0', fingerprint: `sha256:${'b'.repeat(64)}` },
    }
    expect(packVersionLabel(view)).toBe('会话包版本 kb-mcu-puya-py32f072e@0.1.0 / 工程包版本 kb-mcu-puya-py32f072e@0.2.0')
    const html = renderToStaticMarkup(<HardwarePageActions view={view} onReload={() => {}} />)
    expect(html).toContain('会话包版本')
    expect(html).toContain('工程包版本')
    expect(html).toContain('0.1.0')
    expect(html).toContain('0.2.0')

    expect(packVersionLabel({ ...view, source: 'project' })).toBe('kb-mcu-puya-py32f072e@0.1.0')
    expect(packVersionLabel({ ...view, projectPack: view.pack })).toBe('kb-mcu-puya-py32f072e@0.1.0')
  })

  it('removes the Electron IPC prefix from hardware errors', () => {
    expect(hardwareErrorMessage(
      new Error("Error invoking remote method 'desktop:hardware-views': Error: 当前会话绑定的知识包 kb-mcu-puya-py32f072e@0.1.0 不在本机"),
      '读取硬件视图失败。',
    )).toBe('当前会话绑定的知识包 kb-mcu-puya-py32f072e@0.1.0 不在本机')
    expect(hardwareErrorMessage('bad', '读取硬件视图失败。')).toBe('读取硬件视图失败。')
  })
})
