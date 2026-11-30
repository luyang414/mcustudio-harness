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

function clockJson() {
  const path = (instance: string): string[] => [
    'SYSCLK_SEL', 'SYSCLK_CLK', 'AHB_DIV', 'HCLK_CLK', 'APB_DIV', 'PCLK_CLK', instance,
  ]
  const nodes = [
    { id: 'HSI_SRC', kind: 'source', label: 'HSI', fixedHz: 16000000 },
    {
      id: 'SYSCLK_SEL', kind: 'mux', label: 'SW',
      options: [{ value: 'HSISYS', label: 'HSISYS', source: 'HSI_SRC' }],
    },
    { id: 'SYSCLK_CLK', kind: 'output', label: 'SYSCLK', inid: 'SYSCLK_SEL' },
    {
      id: 'AHB_DIV', kind: 'divider', label: 'AHB PRESC', inid: 'SYSCLK_CLK',
      options: [
        { value: 'div1', label: '/1', factor: 1 },
        { value: 'div2', label: '/2', factor: 2 },
        { value: 'div4', label: '/4', factor: 4 },
      ],
    },
    { id: 'HCLK_CLK', kind: 'output', label: 'HCLK', inid: 'AHB_DIV' },
    {
      id: 'APB_DIV', kind: 'divider', label: 'APB PRESC', inid: 'HCLK_CLK',
      options: [
        { value: 'div1', label: '/1', factor: 1 },
        { value: 'div2', label: '/2', factor: 2 },
      ],
    },
    { id: 'PCLK_CLK', kind: 'output', label: 'PCLK', inid: 'APB_DIV' },
    { id: 'TIM_DIV', kind: 'divider', label: 'TIM PCLK', inid: 'PCLK_CLK', control: 'APB_DIV', mode: 'doubleUnlessDiv1' },
    { id: 'TIM_PCLK_CLK', kind: 'output', label: 'TIM PCLK', inid: 'TIM_DIV' },
    {
      id: 'ADC_DIV', kind: 'divider', label: 'ADC PRESC', inid: 'PCLK_CLK',
      options: [
        { value: 'div2', label: '/2', factor: 2 },
        { value: 'div4', label: '/4', factor: 4 },
      ],
    },
    { id: 'ADC_CLK', kind: 'output', label: 'ADC', inid: 'ADC_DIV' },
    { id: 'USART1_CLK', kind: 'output', label: 'USART1', inid: 'PCLK_CLK' },
    { id: 'USART3_CLK', kind: 'output', label: 'USART3', inid: 'PCLK_CLK' },
    { id: 'TIM2_CLK', kind: 'output', label: 'TIM2', inid: 'TIM_PCLK_CLK' },
    { id: 'TIM3_CLK', kind: 'output', label: 'TIM3', inid: 'TIM_PCLK_CLK' },
    { id: 'SPI1_CLK', kind: 'output', label: 'SPI1', inid: 'PCLK_CLK' },
    { id: 'I2C1_CLK', kind: 'output', label: 'I2C1', inid: 'PCLK_CLK' },
  ]
  return {
    format: 'mcu-clock-tree/1',
    series: 'DEMO',
    nodes,
    consumerPaths: {
      USART1: path('USART1_CLK'),
      USART3: path('USART3_CLK'),
      TIM2: ['SYSCLK_SEL', 'SYSCLK_CLK', 'AHB_DIV', 'HCLK_CLK', 'APB_DIV', 'PCLK_CLK', 'TIM_DIV', 'TIM_PCLK_CLK', 'TIM2_CLK'],
      TIM3: ['SYSCLK_SEL', 'SYSCLK_CLK', 'AHB_DIV', 'HCLK_CLK', 'APB_DIV', 'PCLK_CLK', 'TIM_DIV', 'TIM_PCLK_CLK', 'TIM3_CLK'],
      SPI1: path('SPI1_CLK'),
      I2C1: path('I2C1_CLK'),
      ADC: ['SYSCLK_SEL', 'SYSCLK_CLK', 'AHB_DIV', 'HCLK_CLK', 'APB_DIV', 'PCLK_CLK', 'ADC_DIV', 'ADC_CLK'],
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

function clockConfig(values: Record<string, string | number>, part = 'DEMO-1', packageName = 'LQFP64'): {
  format: 'mcu-clock-config/1'; part: string; packageName: string; values: Record<string, string | number>
} {
  return { format: 'mcu-clock-config/1', part, packageName, values }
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
      clockInputs: clockConfig({ HSI_SRC: 16_000_000, SYSCLK_SEL: 'HSISYS', AHB_DIV: 'div1', APB_DIV: 'div2' }),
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

    expect(views.clock.selected?.consumerPath).toEqual([
      'SYSCLK_SEL', 'SYSCLK_CLK', 'AHB_DIV', 'HCLK_CLK', 'APB_DIV', 'PCLK_CLK', 'USART1_CLK'
    ])
    expect(views.clock.selected?.values).toMatchObject({ PCLK_CLK: 8_000_000, USART1_CLK: 8_000_000 })
    expect(views.clock.paths.find(item => item.instance === 'TIM2')?.consumerPath)
      .toEqual(['SYSCLK_SEL', 'SYSCLK_CLK', 'AHB_DIV', 'HCLK_CLK', 'APB_DIV', 'PCLK_CLK', 'TIM_DIV', 'TIM_PCLK_CLK', 'TIM2_CLK'])
    expect(views.clock.paths.find(item => item.instance === 'ADC1')?.consumerPath)
      .toEqual(['SYSCLK_SEL', 'SYSCLK_CLK', 'AHB_DIV', 'HCLK_CLK', 'APB_DIV', 'PCLK_CLK', 'ADC_DIV', 'ADC_CLK'])
  })

  it('reads an installed fixed-clock pack with native clock IDs and a UART0 instance', () => {
    const pack = buildPack(temp(), directory => {
      write(join(directory, 'references/knowledge/devices/DEMO-1/ips.json'), JSON.stringify({
        instances: { UART0: { ipType: 'USART', profile: '1.0', rcc: { source: 'MAIN' } } },
      }))
      write(join(directory, 'references/knowledge/clock.json'), JSON.stringify({
        format: 'mcu-clock-tree/1',
        series: 'DEMO',
        layout: { trunk: 'MAIN_CLK', buses: ['SLOW_CLK'] },
        nodes: [
          { id: 'IRC_SRC', kind: 'source', label: 'IRC', fixedHz: 12_000_000 },
          { id: 'MAIN_CLK', kind: 'output', label: 'MAIN', inid: 'IRC_SRC' },
          { id: 'SLOW_DIV', kind: 'divider', label: 'SLOWDIV', inid: 'MAIN_CLK', fixedFactor: 2 },
          { id: 'SLOW_CLK', kind: 'output', label: 'SLOW', inid: 'SLOW_DIV' },
          { id: 'UART0_CLK', kind: 'output', label: 'UART0', inid: 'SLOW_CLK' },
        ],
        consumerPaths: { UART0: ['MAIN_CLK', 'SLOW_DIV', 'SLOW_CLK', 'UART0_CLK'] },
      }))
    })
    const { store, entry } = install(pack)
    const views = readInstalledKnowledgeViews(store, entry, { part: 'DEMO-1', packageName: 'LQFP64' })

    expect(views.health.gaps).toEqual([])
    expect(views.clock.layout).toEqual({ trunk: 'MAIN_CLK', buses: ['SLOW_CLK'] })
    expect(views.clock.selected).toMatchObject({
      instance: 'UART0',
      activePath: ['IRC_SRC', 'MAIN_CLK', 'SLOW_DIV', 'SLOW_CLK', 'UART0_CLK'],
      values: { UART0_CLK: 6_000_000 },
    })
  })

  it('accepts a fixed-clock pack without peripheral consumers', () => {
    const pack = buildPack(temp(), directory => {
      write(join(directory, 'references/knowledge/devices/DEMO-1/ips.json'), JSON.stringify({ instances: {} }))
      write(join(directory, 'references/knowledge/clock.json'), JSON.stringify({
        format: 'mcu-clock-tree/1',
        series: 'DEMO',
        nodes: [{ id: 'IRC_SRC', kind: 'source', label: 'IRC', fixedHz: 12_000_000 }],
      }))
    })
    const { store, entry } = install(pack)
    const views = readInstalledKnowledgeViews(store, entry, { part: 'DEMO-1', packageName: 'LQFP64' })

    expect(views.health.gaps).toEqual([])
    expect(views.clock.paths).toEqual([])
    expect(views.clock.selected).toBeNull()
    expect(views.clock.values).toEqual({ IRC_SRC: 12_000_000 })
  })

  it('reports a missing path for an explicitly requested instance', () => {
    const { store, entry } = install(buildPack(temp()))
    const views = readInstalledKnowledgeViews(store, entry, {
      part: 'DEMO-1', packageName: 'LQFP64', instance: 'UART0',
    })

    expect(views.health.gaps).toContain('clock.paths: UART0: no consumerPath')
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

  it('computes TIM2 and ADC1 values from clock.values', () => {
    const pack = buildPack(temp())
    const { store, entry } = install(pack)
    const tim = readInstalledKnowledgeViews(store, entry, {
      part: 'DEMO-1', packageName: 'LQFP64', instance: 'TIM2',
      clockInputs: clockConfig({ HSI_SRC: 16_000_000, SYSCLK_SEL: 'HSISYS', AHB_DIV: 'div1', APB_DIV: 'div2' }),
    })
    expect(tim.clock.selected?.consumerPath).toEqual([
      'SYSCLK_SEL', 'SYSCLK_CLK', 'AHB_DIV', 'HCLK_CLK', 'APB_DIV', 'PCLK_CLK', 'TIM_DIV', 'TIM_PCLK_CLK', 'TIM2_CLK'
    ])
    expect(tim.clock.selected?.values).toMatchObject({ PCLK_CLK: 8_000_000, TIM_PCLK_CLK: 16_000_000, TIM2_CLK: 16_000_000 })
    expect(tim.clock.paths.find(item => item.instance === 'ADC1')?.values).toMatchObject({ PCLK_CLK: 8_000_000, ADC_CLK: null })
    const adc = readInstalledKnowledgeViews(store, entry, {
      part: 'DEMO-1', packageName: 'LQFP64', instance: 'ADC1',
      clockInputs: clockConfig({ HSI_SRC: 16_000_000, SYSCLK_SEL: 'HSISYS', AHB_DIV: 'div1', APB_DIV: 'div2', ADC_DIV: 'div4' }),
    })
    expect(adc.clock.selected?.consumerPath).toEqual([
      'SYSCLK_SEL', 'SYSCLK_CLK', 'AHB_DIV', 'HCLK_CLK', 'APB_DIV', 'PCLK_CLK', 'ADC_DIV', 'ADC_CLK'
    ])
    expect(adc.clock.selected?.values).toMatchObject({ PCLK_CLK: 8_000_000, ADC_CLK: 2_000_000 })
    const invalidDivider = readInstalledKnowledgeViews(store, entry, {
      part: 'DEMO-1', packageName: 'LQFP64', instance: 'TIM2',
      clockInputs: clockConfig({ HSI_SRC: 16_000_000, SYSCLK_SEL: 'HSISYS', AHB_DIV: 'div1', APB_DIV: 'div2', ADC_DIV: 'div5' }),
    })
    expect(invalidDivider.clock.selected?.values).toMatchObject({ PCLK_CLK: 8_000_000, TIM_PCLK_CLK: 16_000_000, TIM2_CLK: 16_000_000 })
    expect(invalidDivider.clock.paths.find(item => item.instance === 'ADC1')?.values).toMatchObject({ PCLK_CLK: 8_000_000, ADC_CLK: null })
  })

  it('preserves the USB source conflict while keeping its frequency known', () => {
    const pack = buildPack(temp(), directory => {
      const clock = clockJson()
      write(join(directory, 'references/knowledge/clock.json'), JSON.stringify({
        ...clock,
        nodes: [...clock.nodes,
          { id: 'USB_HSI_SRC', kind: 'source', label: 'HSI', field: 'HSI_FS', options: [
            { value: 16_000_000, label: '16 MHz', bit: 2 },
            { value: 24_000_000, label: '24 MHz', bit: 4 },
          ] },
          { id: 'USB_PLL_MUL', kind: 'multiplier', label: 'PLLMUL', inid: 'USB_HSI_SRC', options: [
            { value: 'mul2', label: '×2', factor: 2, bit: 0 },
            { value: 'mul3', label: '×3', factor: 3, bit: 1 },
          ] },
          { id: 'USB_CLK', kind: 'output', label: 'USB', inid: 'USB_PLL_MUL', limits: { requiredHz: 48_000_000 },
            constraints: { variants: [
              { id: 'usb-rm', requiredFields: { HSI_FS: 2 }, status: 'confirmed' },
              { id: 'usb-sdk', requiredFields: { HSI_FS: 4 }, status: 'source-conflict' },
            ] },
          },
        ],
      }))
    })
    const { store, entry } = install(pack)
    const read = (hz: number, factor: string) => readInstalledKnowledgeViews(store, entry, {
      part: 'DEMO-1', packageName: 'LQFP64',
      clockInputs: clockConfig({ USB_HSI_SRC: hz, USB_PLL_MUL: factor }),
    }).clock

    const manual = read(16_000_000, 'mul3')
    expect(manual.values.USB_CLK).toBe(48_000_000)
    expect(manual.valid.USB_CLK).toBe(true)
    expect(manual.sourceConflicts).toEqual({})

    const sdk = read(24_000_000, 'mul2')
    expect(sdk.values.USB_CLK).toBe(48_000_000)
    expect(sdk.valid.USB_CLK).toBeNull()
    expect(sdk.sourceConflicts).toEqual({ USB_CLK: 'usb-sdk' })
  })

  it('highlights the full path only when clock.values is complete', () => {
    const pack = buildPack(temp())
    const { store, entry } = install(pack)
    const complete = readInstalledKnowledgeViews(store, entry, {
      part: 'DEMO-1', packageName: 'LQFP64', instance: 'TIM2',
      clockInputs: clockConfig({
        HSI_SRC: 16_000_000, SYSCLK_SEL: 'HSISYS', AHB_DIV: 'div1', APB_DIV: 'div2', ADC_DIV: 'div4',
      }),
    })
    expect(complete.clock.selected?.consumerPath).toEqual([
      'SYSCLK_SEL', 'SYSCLK_CLK', 'AHB_DIV', 'HCLK_CLK', 'APB_DIV', 'PCLK_CLK', 'TIM_DIV', 'TIM_PCLK_CLK', 'TIM2_CLK'
    ])
    expect(complete.clock.selected?.activePath).toEqual([
      'HSI_SRC', 'SYSCLK_SEL', 'SYSCLK_CLK', 'AHB_DIV', 'HCLK_CLK', 'APB_DIV', 'PCLK_CLK', 'TIM_DIV', 'TIM_PCLK_CLK', 'TIM2_CLK'
    ])
    expect(complete.clock.selected?.values).toMatchObject({ PCLK_CLK: 8_000_000, TIM_PCLK_CLK: 16_000_000, TIM2_CLK: 16_000_000 })
    expect(complete.clock.paths.find(item => item.instance === 'ADC1')?.activePath).toEqual([
      'HSI_SRC', 'SYSCLK_SEL', 'SYSCLK_CLK', 'AHB_DIV', 'HCLK_CLK', 'APB_DIV', 'PCLK_CLK', 'ADC_DIV', 'ADC_CLK'
    ])
    expect(complete.clock.paths.find(item => item.instance === 'ADC1')?.values).toMatchObject({ ADC_CLK: 2_000_000 })

    const partial = readInstalledKnowledgeViews(store, entry, {
      part: 'DEMO-1', packageName: 'LQFP64', instance: 'TIM2',
      clockInputs: clockConfig({ HSI_SRC: 16_000_000, SYSCLK_SEL: 'HSISYS', AHB_DIV: 'div1' }),
    })
    expect(partial.clock.selected?.activePath).toBeNull()
  })

  const realPack = 'D:/WorkSpace/AI/chip-knowledge-design/build/knowledge-skills/kb-mcu-puya-py32f072e'
  it.skipIf(!existsSync(join(realPack, 'manifest.json')))('reads the real PY32F072E pack with the same rules', () => {
    const manifest = verifyProjectSkill(realPack)
    const views = readKnowledgeViewsFromSource(
      { directory: realPack, manifest },
      {
        part: 'PY32F072R1BT7-E', packageName: 'LQFP64', instance: 'ADC1',
        clockInputs: clockConfig(
          { HSI_SRC: 24_000_000, SYSCLK_SEL: 'HSISYS', AHB_DIV: 'div4', APB_DIV: 'div1', ADC_DIV: 'div2' },
          'PY32F072R1BT7-E', 'LQFP64',
        ),
      },
    )
    expect(views.health.status).toBe('ok')
    expect(views.pin.pins).toHaveLength(64)
    expect(views.pin.pins.find(item => item.pad === 'PA9')?.number).toBe(42)
    expect(views.pin.pins.find(item => item.pad === 'PA10')?.number).toBe(43)
    expect(views.peripheral.instances.find(item => item.name === 'I2C1')?.modules
      .flatMap(module => module.parameters).find(item => item.key === 'DataHoldTimeSel')?.removed).toBe(true)
    expect(views.peripheral.instances.find(item => item.name === 'TIM3')?.modules
      .flatMap(module => module.parameters).find(item => item.key === 'CounterPeriod')?.effectiveValue).toBe(65535)
    expect(views.clock.selected?.consumerPath).toEqual([
      'SYSCLK_SEL', 'SYSCLK_CLK', 'AHB_DIV', 'HCLK_CLK', 'APB_DIV', 'PCLK_CLK', 'ADC_DIV', 'ADC_CLK'
    ])
    expect(views.clock.selected?.values).toMatchObject({ PCLK_CLK: 6_000_000, ADC_CLK: 3_000_000 })

    const complete = readKnowledgeViewsFromSource(
      { directory: realPack, manifest },
      {
        part: 'PY32F072R1BT7-E', packageName: 'LQFP64', instance: 'TIM2',
        clockInputs: clockConfig(
          { HSI_SRC: 24_000_000, SYSCLK_SEL: 'HSISYS', AHB_DIV: 'div4', APB_DIV: 'div1', ADC_DIV: 'div2' },
          'PY32F072R1BT7-E', 'LQFP64',
        ),
      },
    )
    expect(complete.clock.selected?.activePath).toEqual([
      'HSI_SRC', 'SYSCLK_SEL', 'SYSCLK_CLK', 'AHB_DIV', 'HCLK_CLK', 'APB_DIV', 'PCLK_CLK', 'TIM_DIV', 'TIM_PCLK_CLK', 'TIM2_CLK'
    ])
    expect(complete.clock.selected?.values).toMatchObject({ PCLK_CLK: 6_000_000, TIM_PCLK_CLK: 6_000_000, TIM2_CLK: 6_000_000 })
    expect(complete.clock.paths.find(item => item.instance === 'ADC1')?.activePath).toEqual([
      'HSI_SRC', 'SYSCLK_SEL', 'SYSCLK_CLK', 'AHB_DIV', 'HCLK_CLK', 'APB_DIV', 'PCLK_CLK', 'ADC_DIV', 'ADC_CLK'
    ])
  })
})
