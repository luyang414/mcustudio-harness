import { describe, expect, it } from 'vitest'
import type { HardwareViews } from '../../src/hardware-views-contract.js'
import { clockModelFromView, peripheralModelFromView } from '../src/mcu/model/hardware-view-adapter'

const device = { part: 'PY32F072R1BT7-E', package: 'LQFP64' }

function views(): HardwareViews {
  return {
    pack: { skillId: 'kb-mcu-puya-py32f072e', version: '0.1.0', fingerprint: 'sha256:test', distribution: 'local_only' },
    device,
    pins: [],
    health: { status: 'ok', checks: [], counts: { pins: 0, gpioPins: 0, instances: 1, clockConsumers: 1 }, gaps: [] },
    source: 'session',
    sessionId: 'workspace:session',
    projectRoot: 'D:\\project',
    sourceEvidence: { status: 'not-detected', instance: 'USART1', files: [], matches: [] },
    peripheral: {
      pack: { skillId: 'kb-mcu-puya-py32f072e', version: '0.1.0', fingerprint: 'sha256:test' },
      instances: [{
        name: 'I2C1',
        ipType: 'I2C',
        profile: '1.0',
        rccSource: 'PCLK',
        modules: [{
          key: 'Parameter',
          label: 'Parameter',
          parameters: [
            {
              key: 'DataHoldTimeSel', label: 'Data Hold Time', type: 'integer',
              defaultValue: 1, effectiveValue: 1, valueSource: 'template', removed: true,
            },
            {
              key: 'OwnAddress1', label: 'Own Address 1', type: 'enum',
              defaultValue: '0', effectiveValue: '2', overrideValue: '2', valueSource: 'override', removed: false,
              options: [{ value: '0', label: '0' }, { value: '2', label: '2' }],
            },
          ],
        }],
      }],
    },
    clock: {
      pack: { skillId: 'kb-mcu-puya-py32f072e', version: '0.1.0', fingerprint: 'sha256:test' },
      nodes: [{ id: 'SYSCLK', kind: 'mux' }, { id: 'PCLK', kind: 'divider', parent: 'HCLK' }],
      formulas: { PCLK: 'HCLK / PPRE' },
      values: { PCLK: 8_000_000 },
      selected: { instance: 'I2C1', consumerPath: ['SYSCLK', 'HCLK', 'PCLK', 'I2C1'], activePath: null, values: { PCLK: 8_000_000 } },
      paths: [
        { instance: 'I2C1', consumerPath: ['SYSCLK', 'HCLK', 'PCLK', 'I2C1'], activePath: null, values: { PCLK: 8_000_000 } },
      ],
    },
  }
}

describe('hardware view adapter', () => {
  it('maps DTO parameters without losing removed flags, overrides or options', () => {
    const model = peripheralModelFromView(views().peripheral, device)
    expect(model.device).toEqual(device)
    const parameters = model.instances[0]!.modules[0]!.parameters
    expect(parameters.find(item => item.key === 'DataHoldTimeSel')?.removed).toBe(true)
    expect(parameters.find(item => item.key === 'OwnAddress1')).toMatchObject({
      effectiveValue: '2', overrideValue: '2', valueSource: 'override',
    })
    expect(parameters.find(item => item.key === 'OwnAddress1')?.options).toHaveLength(2)
  })

  it('maps clock DTO paths and falls back to selected when paths are absent', () => {
    const source = views().clock
    const model = clockModelFromView(source, device)
    expect(model.device).toEqual(device)
    expect(model.paths.map(item => item.instance)).toEqual(['I2C1'])
    expect(model.formulas.PCLK).toBe('HCLK / PPRE')

    const fallback = clockModelFromView({ ...source, paths: [] }, device)
    expect(fallback.paths).toHaveLength(1)
    expect(fallback.paths[0]?.consumerPath).toEqual(['SYSCLK', 'HCLK', 'PCLK', 'I2C1'])
  })
})
