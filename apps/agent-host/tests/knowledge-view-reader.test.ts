import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  KnowledgeSkillStore,
  KnowledgeSkillStoreError,
  projectSkillDigest,
  readInstalledKnowledgeViews,
  readKnowledgeViewsFromSource,
  verifyProjectSkill,
} from '../src/knowledge/index.ts'

const roots: string[] = []
function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'knowledge-view-'))
  roots.push(root)
  return root
}

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function write(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content, 'utf8')
}

function pin(number: number): Record<string, unknown> {
  if (number === 42) return { number, pad: 'PA9', port: 'GPIOA', functions: [{ signal: 'USART1_TX', value: 'GPIO_AF1_USART1', af: 1 }] }
  if (number === 43) return { number, pad: 'PA10', port: 'GPIOA', functions: [{ signal: 'USART1_RX', value: 'GPIO_AF1_USART1', af: 1 }] }
  if (number === 12) return { number, pad: 'VSSA', functions: [] }
  if (number === 13) return { number, pad: 'VCCA', functions: [] }
  if (number === 31 || number === 63) return { number, pad: 'Vss', functions: [] }
  if (number === 32 || number === 64) return { number, pad: 'Vcc', functions: [] }
  return { number, pad: `P${number}`, port: 'GPIOA', functions: [{ signal: 'GPIO_Input', value: 'GPIO_Input' }] }
}

function usartModules(modeCount = 9): Record<string, unknown> {
  return {
    MODE: {
      label: 'Mode',
      parameters: {
        Mode: {
          type: 'enum',
          label: 'Mode',
          templateInitial: 'disable',
          options: Array.from({ length: modeCount }, (_, index) => ({ value: `mode${index}`, label: `Mode ${index}` })),
        },
      },
    },
    Parameter: {
      label: 'Parameter',
      groups: {
        BasicParameters: {
          label: 'Basic Parameters',
          parameters: {
            BaudRate: { type: 'integer', label: 'Baud Rate', templateInitial: 115200, min: 245, max: 1000000, unit: 'bit/s' },
          },
        },
      },
    },
    GPIO: { label: 'GPIO', kind: 'resource' },
    NVIC: { label: 'NVIC', kind: 'resource' },
    DMA: { label: 'DMA', kind: 'resource' },
  }
}

function clockJson(): Record<string, unknown> {
  const path = (instance: string): string[] => ['SYSCLK', 'HCLK', 'PCLK', instance]
  return {
    nodes: {
      SYSCLK: { id: 'SYSCLK', kind: 'mux' },
      HCLK: { id: 'HCLK', kind: 'divider', parent: 'SYSCLK' },
      PCLK: { id: 'PCLK', kind: 'divider', parent: 'HCLK' },
      TIM_PCLK: { id: 'TIM_PCLK', kind: 'divider', parent: 'PCLK' },
      ADC: { id: 'ADC', kind: 'divider', parent: 'PCLK' },
      USART1: { id: 'USART1', kind: 'consumer', parent: 'PCLK' },
      USART3: { id: 'USART3', kind: 'consumer', parent: 'PCLK' },
      TIM2: { id: 'TIM2', kind: 'consumer', parent: 'TIM_PCLK' },
      TIM3: { id: 'TIM3', kind: 'consumer', parent: 'TIM_PCLK' },
      SPI1: { id: 'SPI1', kind: 'consumer', parent: 'PCLK' },
      I2C1: { id: 'I2C1', kind: 'consumer', parent: 'PCLK' },
    },
    fields: {
      'RCC_CFGR.SW': { values: { '0': 'HSISYS', '1': 'HSE', '2': 'PLL' } },
      'RCC_CFGR.PPRE': { values: { '0': '1', '1': '2' } },
      'RCC_CR.ADC_DIV': { values: { '0': '2', '1': '4' } },
    },
    formulas: {
      PCLK: 'HCLK / PPRE',
      TIM_PCLK: 'PPRE == 1 ? PCLK : PCLK × 2',
      ADC_CLK: 'PCLK / ADCDIV',
    },
    consumerPaths: {
      USART1: path('USART1'),
      USART3: path('USART3'),
      TIM2: ['SYSCLK', 'HCLK', 'PCLK', 'TIM_PCLK', 'TIM2'],
      TIM3: ['SYSCLK', 'HCLK', 'PCLK', 'TIM_PCLK', 'TIM3'],
      SPI1: path('SPI1'),
      I2C1: path('I2C1'),
      ADC: ['SYSCLK', 'HCLK', 'PCLK', 'ADC'],
    },
    links: {
      HCLK: { upstream: 'SYSCLK' },
      PCLK: { upstream: 'HCLK' },
      USART1: { upstream: 'PCLK' },
      TIM2: { upstream: 'TIM_PCLK' },
      ADC: { upstream: 'PCLK' },
    },
  }
}

function writeBasePack(pack: string, options: { queryMarker: string }): void {
  const skill = [
    '---',
    'name: kb-mcu-demo-demo',
    'description: Demo MCU knowledge skill.',
    '---',
    '',
    '# Demo',
  ].join('\n')
  write(join(pack, 'SKILL.md'), skill)
  write(join(pack, 'query.cjs'), `require('node:fs').writeFileSync(${JSON.stringify(options.queryMarker)}, 'executed')\n`)
  write(join(pack, 'references/knowledge/devices/DEMO-1/pins.json'), JSON.stringify({
    package: 'LQFP64',
    pins: Array.from({ length: 64 }, (_, index) => pin(index + 1)),
  }, null, 2))
  write(join(pack, 'references/knowledge/devices/DEMO-1/ips.json'), JSON.stringify({
    instances: {
      USART1: { ipType: 'USART', profile: '1.0', rcc: { source: 'PCLK' } },
      USART3: {
        ipType: 'USART',
        profile: '1.0',
        rcc: { source: 'PCLK' },
        parameterOverrides: {
          Mode: { type: 'enum', label: 'Mode', templateInitial: 'disable', options: Array.from({ length: 5 }, (_, index) => ({ value: `m${index}`, label: `M${index}` })) },
        },
      },
      I2C1: { ipType: 'I2C', profile: '1.0', rcc: { source: 'PCLK' }, removedParameters: ['DataHoldTimeSel', 'OwnAddress2Masks'] },
      TIM2: { ipType: 'TIM', profile: '1.0/general_tim2_3', rcc: { source: 'TIM_PCLK' } },
      TIM3: {
        ipType: 'TIM',
        profile: '1.0/general_tim2_3',
        rcc: { source: 'TIM_PCLK' },
        parameterOverrides: { CounterPeriod: { type: 'integer', label: 'Counter Period', templateInitial: 65535, min: 0, max: 65535 } },
      },
      SPI1: { ipType: 'SPI', profile: '1.0', rcc: { source: 'PCLK' } },
      ADC1: { ipType: 'ADC', profile: '1.0', rcc: { source: 'PCLK' } },
    },
  }, null, 2))
  write(join(pack, 'references/knowledge/ips/USART/parameters.json'), JSON.stringify({
    ipType: 'USART',
    profiles: { '1.0': { moduleOrder: ['MODE', 'Parameter', 'GPIO', 'NVIC', 'DMA'], modules: usartModules() } },
  }, null, 2))
  write(join(pack, 'references/knowledge/ips/I2C/parameters.json'), JSON.stringify({
    ipType: 'I2C',
    profiles: {
      '1.0': {
        moduleOrder: ['MODE', 'Parameter'],
        modules: {
          MODE: { label: 'Mode', parameters: { Mode: { type: 'enum', label: 'Mode', templateInitial: 'disable', options: [{ value: 'i2c', label: 'I2C' }] } } },
          Parameter: { label: 'Parameter', groups: { I2CSettings: { label: 'I2C Settings', parameters: {
            ClockSpeed: { type: 'integer', label: 'Clock Speed', templateInitial: 100000 },
            DataHoldTimeSel: { type: 'integer', label: 'Data Hold Time', templateInitial: 0 },
            OwnAddress2Masks: { type: 'integer', label: 'Own Address 2 Masks', templateInitial: 0 },
          } } } },
        },
      },
    },
  }, null, 2))
  write(join(pack, 'references/knowledge/ips/TIM/parameters.json'), JSON.stringify({
    ipType: 'TIM',
    profiles: { '1.0/general_tim2_3': { path: 'profiles/general_tim2_3.json' } },
  }, null, 2))
  write(join(pack, 'references/knowledge/ips/TIM/profiles/general_tim2_3.json'), JSON.stringify({
    ipType: 'TIM',
    profile: '1.0/general_tim2_3',
    moduleOrder: ['MODE', 'Parameter'],
    modules: {
      MODE: { label: 'Mode', parameters: { SlaveMode: { type: 'enum', label: 'Slave Mode', templateInitial: 'disable', options: [{ value: 'disable', label: 'Disable' }] } } },
      Parameter: { label: 'Parameter', groups: { CounterSettings: { label: 'Counter Settings', parameters: {
        Prescaler: { type: 'integer', label: 'Prescaler', templateInitial: 0, min: 0, max: 65535 },
        CounterPeriod: { type: 'integer', label: 'Counter Period', templateInitial: 100, min: 0, max: 65535 },
      } } } },
    },
  }, null, 2))
  write(join(pack, 'references/knowledge/ips/SPI/parameters.json'), JSON.stringify({
    ipType: 'SPI',
    profiles: { '1.0': { moduleOrder: ['MODE'], modules: { MODE: { label: 'Mode', parameters: { Mode: { type: 'enum', label: 'Mode', templateInitial: 'disable', options: [{ value: 'disable', label: 'Disable' }] } } } } } },
  }, null, 2))
  write(join(pack, 'references/knowledge/ips/ADC/parameters.json'), JSON.stringify({
    ipType: 'ADC',
    profiles: { '1.0': { moduleOrder: ['MODE'], modules: { MODE: { label: 'Mode', parameters: { Mode: { type: 'enum', label: 'Mode', templateInitial: 'disable', options: [{ value: 'disable', label: 'Disable' }] } } } } } },
  }, null, 2))
  write(join(pack, 'references/knowledge/clock.json'), JSON.stringify(clockJson(), null, 2))
}

function seal(pack: string, manifest: Record<string, unknown>): void {
  const files = (manifest['files'] as { path: string; sha256: string; bytes: number }[])
    .filter(file => existsSync(join(pack, ...file.path.split('/'))))
    .map(file => {
      const buffer = readFileSync(join(pack, ...file.path.split('/')))
      return { path: file.path, sha256: createHash('sha256').update(buffer).digest('hex'), bytes: buffer.byteLength }
    })
    .sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0)
  manifest['files'] = files
  const payload = { ...manifest }
  delete payload['content_fingerprint']
  manifest['content_fingerprint'] = projectSkillDigest(payload)
  writeFileSync(join(pack, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
}

function buildPack(root: string, mutate?: (pack: string) => void): string {
  const pack = join(root, 'pack')
  const marker = join(root, 'query-executed.txt')
  writeBasePack(pack, { queryMarker: marker })
  const manifest: Record<string, unknown> = {
    format: 'mcustudio-knowledge-skill/0.1',
    skill_id: 'kb-mcu-demo-demo',
    package_id: 'demo.mcu',
    version: '0.1.0',
    title: 'Demo MCU',
    domain: 'mcu',
    vendor: 'demo',
    subject: 'demo',
    target: { kind: 'mcu-series', vendor: 'demo', series: 'DEMO', parts: ['DEMO-1'] },
    entry: 'SKILL.md',
    capabilities: ['usart', 'spi', 'i2c', 'tim', 'adc'],
    license: 'Demo license',
    distribution: 'local_only',
    files: [
      { path: 'SKILL.md', sha256: '', bytes: 0 },
      { path: 'query.cjs', sha256: '', bytes: 0 },
      { path: 'references/knowledge/devices/DEMO-1/pins.json', sha256: '', bytes: 0 },
      { path: 'references/knowledge/devices/DEMO-1/ips.json', sha256: '', bytes: 0 },
      { path: 'references/knowledge/ips/USART/parameters.json', sha256: '', bytes: 0 },
      { path: 'references/knowledge/ips/I2C/parameters.json', sha256: '', bytes: 0 },
      { path: 'references/knowledge/ips/TIM/parameters.json', sha256: '', bytes: 0 },
      { path: 'references/knowledge/ips/TIM/profiles/general_tim2_3.json', sha256: '', bytes: 0 },
      { path: 'references/knowledge/ips/SPI/parameters.json', sha256: '', bytes: 0 },
      { path: 'references/knowledge/ips/ADC/parameters.json', sha256: '', bytes: 0 },
      { path: 'references/knowledge/clock.json', sha256: '', bytes: 0 },
    ],
  }
  seal(pack, manifest)
  mutate?.(pack)
  if (mutate !== undefined) seal(pack, manifest)
  return pack
}

function install(pack: string): { store: KnowledgeSkillStore; entry: ReturnType<KnowledgeSkillStore['install']> } {
  const root = temp()
  const store = new KnowledgeSkillStore({ root })
  return { store, entry: store.install(pack) }
}

function errorCode(action: () => unknown): string | undefined {
  try {
    action()
  } catch (error) {
    return error instanceof KnowledgeSkillStoreError ? error.code : `unexpected:${String(error)}`
  }
  return undefined
}

describe('knowledge-view-reader', () => {
  it('reads pins, unified peripherals, clock paths and health from an installed pack', () => {
    const pack = buildPack(temp())
    const { store, entry } = install(pack)
    const views = readInstalledKnowledgeViews(store, entry, {
      part: 'DEMO-1',
      packageName: 'LQFP64',
      instance: 'USART1',
      clockInputs: { pclkHz: 8_000_000, ppre: 2, adcDiv: 4 },
    })

    expect(views.health.status).toBe('ok')
    expect(views.pin.pins).toHaveLength(64)
    expect(views.pin.pins.find(item => item.pad === 'PA9')).toMatchObject({ number: 42, kind: 'gpio' })
    expect(views.pin.pins.find(item => item.pad === 'PA10')).toMatchObject({ number: 43, kind: 'gpio' })
    expect(views.pin.pins.find(item => item.pad === 'VSSA')).toMatchObject({ number: 12, kind: 'ground' })
    expect(views.pin.pins.find(item => item.pad === 'VCCA')).toMatchObject({ number: 13, kind: 'power' })
    expect(views.pin.pins.find(item => item.pad === 'PA9')?.functions).toContainEqual({ signal: 'USART1_TX', value: 'GPIO_AF1_USART1', af: 1 })

    const i2c = views.peripheral.instances.find(item => item.name === 'I2C1')
    const i2cParams = i2c?.modules.flatMap(module => module.parameters) ?? []
    expect(i2cParams.find(item => item.key === 'DataHoldTimeSel')?.removed).toBe(true)
    expect(i2cParams.find(item => item.key === 'OwnAddress2Masks')?.removed).toBe(true)
    const tim3 = views.peripheral.instances.find(item => item.name === 'TIM3')?.modules.flatMap(module => module.parameters).find(item => item.key === 'CounterPeriod')
    expect(tim3).toMatchObject({ effectiveValue: 65535, valueSource: 'override' })
    const usart3 = views.peripheral.instances.find(item => item.name === 'USART3')?.modules.flatMap(module => module.parameters).find(item => item.key === 'Mode')
    expect(usart3?.options).toHaveLength(5)

    expect(views.clock.selected.consumerPath).toEqual(['SYSCLK', 'HCLK', 'PCLK', 'USART1'])
    expect(views.clock.selected.values).toMatchObject({ PCLK: 8_000_000, USART1: 8_000_000 })
  })

  it('does not execute query.cjs during a read', () => {
    const root = temp()
    const pack = buildPack(root)
    const marker = join(root, 'query-executed.txt')
    const { store, entry } = install(pack)
    readInstalledKnowledgeViews(store, entry, { part: 'DEMO-1', packageName: 'LQFP64', instance: 'USART1' })
    expect(existsSync(marker)).toBe(false)
  })

  it('rejects pins.json changed while manifest and registry stay unchanged', () => {
    const pack = buildPack(temp())
    const { store, entry } = install(pack)
    writeFileSync(join(entry.directory, 'references/knowledge/devices/DEMO-1/pins.json'), JSON.stringify({ package: 'LQFP64', pins: [] }, null, 2))
    expect(errorCode(() => readInstalledKnowledgeViews(store, entry, { part: 'DEMO-1', packageName: 'LQFP64', instance: 'USART1' })))
      .toBe('skill_tampered')
  })

  it('detects semantic corruption in a hash-consistent pack', () => {
    const pack = buildPack(temp(), (directory) => {
      const pinsFile = join(directory, 'references/knowledge/devices/DEMO-1/pins.json')
      const pins = JSON.parse(readFileSync(pinsFile, 'utf8')) as { pins: { number: number }[] }
      pins.pins[1]!.number = 1
      writeFileSync(pinsFile, JSON.stringify(pins, null, 2))
    })
    const { store, entry } = install(pack)
    const views = readInstalledKnowledgeViews(store, entry, { part: 'DEMO-1', packageName: 'LQFP64', instance: 'USART1' })
    expect(views.health.status).toBe('error')
    expect(views.health.checks.find(item => item.id === 'pins.number')?.status).toBe('fail')
  })

  it('detects a missing declared TIM profile in a hash-consistent pack', () => {
    const pack = buildPack(temp(), (directory) => {
      rmSync(join(directory, 'references/knowledge/ips/TIM/profiles/general_tim2_3.json'), { force: true })
    })
    const { store, entry } = install(pack)
    const views = readInstalledKnowledgeViews(store, entry, { part: 'DEMO-1', packageName: 'LQFP64', instance: 'USART1' })
    expect(views.health.status).toBe('error')
    expect(views.health.checks.find(item => item.id === 'instances')?.detail).toContain('profile file')
  })

  it('computes TIM2 and ADC1 values from PCLK and divider inputs', () => {
    const pack = buildPack(temp())
    const { store, entry } = install(pack)
    const tim = readInstalledKnowledgeViews(store, entry, {
      part: 'DEMO-1', packageName: 'LQFP64', instance: 'TIM2', clockInputs: { pclkHz: 8_000_000, ppre: 2 },
    })
    expect(tim.clock.selected.consumerPath).toEqual(['SYSCLK', 'HCLK', 'PCLK', 'TIM_PCLK', 'TIM2'])
    expect(tim.clock.selected.values).toMatchObject({ PCLK: 8_000_000, TIM_PCLK: 16_000_000, TIM2: 16_000_000 })
    const adc = readInstalledKnowledgeViews(store, entry, {
      part: 'DEMO-1', packageName: 'LQFP64', instance: 'ADC1', clockInputs: { pclkHz: 8_000_000, adcDiv: 4 },
    })
    expect(adc.clock.selected.consumerPath).toEqual(['SYSCLK', 'HCLK', 'PCLK', 'ADC'])
    expect(adc.clock.selected.values).toMatchObject({ PCLK: 8_000_000, ADC: 2_000_000, ADC1: 2_000_000 })
  })

  const realPack = 'D:/WorkSpace/AI/chip-knowledge-design/build/knowledge-skills/kb-mcu-puya-py32f072e'
  it.skipIf(!existsSync(join(realPack, 'manifest.json')))('reads the real PY32F072E pack with the same rules', () => {
    const manifest = verifyProjectSkill(realPack)
    const views = readKnowledgeViewsFromSource(
      { directory: realPack, manifest },
      { part: 'PY32F072R1BT7-E', packageName: 'LQFP64', instance: 'ADC1', clockInputs: { pclkHz: 8_000_000, adcDiv: 4 } },
    )
    expect(views.health.status).toBe('ok')
    expect(views.pin.pins).toHaveLength(64)
    expect(views.pin.pins.find(item => item.pad === 'PA9')?.number).toBe(42)
    expect(views.pin.pins.find(item => item.pad === 'PA10')?.number).toBe(43)
    expect(views.peripheral.instances.find(item => item.name === 'I2C1')?.modules
      .flatMap(module => module.parameters).find(item => item.key === 'DataHoldTimeSel')?.removed).toBe(true)
    expect(views.peripheral.instances.find(item => item.name === 'TIM3')?.modules
      .flatMap(module => module.parameters).find(item => item.key === 'CounterPeriod')?.effectiveValue).toBe(65535)
    expect(views.clock.selected.consumerPath).toEqual(['SYSCLK', 'HCLK', 'PCLK', 'ADC'])
    expect(views.clock.selected.values).toMatchObject({ PCLK: 8_000_000, ADC: 2_000_000, ADC1: 2_000_000 })
  })
})
