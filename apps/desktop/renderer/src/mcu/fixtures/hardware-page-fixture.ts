import type {
  HardwareClockModel,
  HardwareParameterModel,
  HardwarePeripheralInstanceModel,
  HardwarePeripheralModel,
} from '../model/hardware-page-model'

const pack = {
  skillId: 'py32f072e',
  version: '0.1.0',
  fingerprint: 'fixture:py32f072e:0.1.0',
} as const

const device = { part: 'PY32F072R1BT7-E', package: 'LQFP64' } as const

function parameter(input: HardwareParameterModel): HardwareParameterModel {
  return input
}

function module(key: string, label: string, parameters: readonly HardwareParameterModel[]) {
  return { key, label, parameters }
}

const usart1: HardwarePeripheralInstanceModel = {
  name: 'USART1',
  ipType: 'USART',
  profile: 'usart-v1',
  rccSource: 'PCLK',
  modules: [
    module('MODE', 'MODE', [
      parameter({
        key: 'Mode', label: '工作模式', type: 'enum', defaultValue: 'uart', effectiveValue: 'uart',
        valueSource: 'template', options: [{ value: 'uart', label: 'UART' }, { value: 'rs485', label: 'RS485' }],
      }),
    ]),
    module('Parameter', 'Parameter', [
      parameter({ key: 'BaudRate', label: '波特率', type: 'integer', defaultValue: 115200, effectiveValue: 115200, valueSource: 'project', unit: 'bps' }),
      parameter({ key: 'WordLength', label: '数据位', type: 'integer', defaultValue: 8, effectiveValue: 8, valueSource: 'template', unit: 'bit' }),
      parameter({ key: 'StopBits', label: '停止位', type: 'enum', defaultValue: '1', effectiveValue: '1', valueSource: 'template' }),
    ]),
    module('GPIO', 'GPIO', [
      parameter({ key: 'TX', label: 'TX 引脚', type: 'string', defaultValue: 'PA9', effectiveValue: 'PA9', valueSource: 'project' }),
      parameter({ key: 'RX', label: 'RX 引脚', type: 'string', defaultValue: 'PA10', effectiveValue: 'PA10', valueSource: 'project' }),
    ]),
    module('NVIC', 'NVIC', [
      parameter({ key: 'IRQ', label: '中断', type: 'string', defaultValue: 'USART1_IRQn', effectiveValue: 'USART1_IRQn', valueSource: 'template' }),
    ]),
  ],
}

const spi1: HardwarePeripheralInstanceModel = {
  name: 'SPI1',
  ipType: 'SPI',
  profile: 'spi-v1',
  rccSource: 'PCLK',
  modules: [
    module('MODE', 'MODE', [
      parameter({ key: 'Mode', label: '工作模式', type: 'enum', defaultValue: 'master', effectiveValue: 'master', valueSource: 'template' }),
    ]),
    module('Parameter', 'Parameter', [
      parameter({ key: 'BaudRatePrescaler', label: '分频', type: 'integer', defaultValue: 2, effectiveValue: 2, valueSource: 'template' }),
      parameter({ key: 'DataSize', label: '数据位', type: 'integer', defaultValue: 8, effectiveValue: 8, valueSource: 'template', unit: 'bit' }),
    ]),
    module('GPIO', 'GPIO', [
      parameter({ key: 'SCK', label: 'SCK', type: 'string', defaultValue: 'PA5', effectiveValue: 'PA5', valueSource: 'project' }),
    ]),
  ],
}

const i2c1: HardwarePeripheralInstanceModel = {
  name: 'I2C1',
  ipType: 'I2C',
  profile: 'i2c-v1',
  rccSource: 'PCLK',
  modules: [
    module('MODE', 'MODE', [
      parameter({ key: 'Mode', label: '工作模式', type: 'enum', defaultValue: 'i2c', effectiveValue: 'i2c', valueSource: 'template' }),
    ]),
    module('Parameter', 'Parameter', [
      parameter({ key: 'ClockSpeed', label: '总线频率', type: 'integer', defaultValue: 100000, effectiveValue: 100000, valueSource: 'project', unit: 'Hz' }),
      parameter({
        key: 'DataHoldTime', label: '数据保持时间', type: 'integer', defaultValue: 4, effectiveValue: null,
        valueSource: 'unknown', removed: true,
      }),
    ]),
    module('GPIO', 'GPIO', [
      parameter({ key: 'SCL', label: 'SCL', type: 'string', defaultValue: 'PB6', effectiveValue: 'PB6', valueSource: 'project' }),
      parameter({ key: 'SDA', label: 'SDA', type: 'string', defaultValue: 'PB7', effectiveValue: 'PB7', valueSource: 'project' }),
    ]),
  ],
}

const tim2: HardwarePeripheralInstanceModel = {
  name: 'TIM2',
  ipType: 'TIM',
  profile: 'tim-v1',
  rccSource: 'PCLK',
  modules: [
    module('MODE', 'MODE', [
      parameter({ key: 'Mode', label: '计数模式', type: 'enum', defaultValue: 'up', effectiveValue: 'up', valueSource: 'template' }),
    ]),
    module('Parameter', 'Parameter', [
      parameter({ key: 'Prescaler', label: '预分频', type: 'integer', defaultValue: 0, effectiveValue: 0, valueSource: 'template' }),
      parameter({ key: 'CounterPeriod', label: '计数周期', type: 'integer', defaultValue: 65535, effectiveValue: 65535, valueSource: 'project' }),
    ]),
  ],
}

const tim3: HardwarePeripheralInstanceModel = {
  name: 'TIM3',
  ipType: 'TIM',
  profile: 'tim-v1',
  rccSource: 'PCLK',
  modules: [
    module('MODE', 'MODE', [
      parameter({ key: 'Mode', label: '计数模式', type: 'enum', defaultValue: 'up', effectiveValue: 'up', valueSource: 'template' }),
    ]),
    module('Parameter', 'Parameter', [
      parameter({ key: 'Prescaler', label: '预分频', type: 'integer', defaultValue: 0, effectiveValue: 0, valueSource: 'template' }),
      parameter({ key: 'CounterPeriod', label: '计数周期', type: 'integer', defaultValue: 65535, effectiveValue: 65535, valueSource: 'project' }),
      parameter({ key: 'ClockDivision', label: '时钟分频', type: 'integer', defaultValue: 1, effectiveValue: 1, valueSource: 'template' }),
    ]),
  ],
}

const adc1: HardwarePeripheralInstanceModel = {
  name: 'ADC1',
  ipType: 'ADC',
  profile: 'adc-v1',
  rccSource: 'PCLK',
  modules: [
    module('MODE', 'MODE', [
      parameter({ key: 'Mode', label: '工作模式', type: 'enum', defaultValue: 'single', effectiveValue: 'single', valueSource: 'template' }),
    ]),
    module('Parameter', 'Parameter', [
      parameter({ key: 'Resolution', label: '分辨率', type: 'integer', defaultValue: 12, effectiveValue: 12, valueSource: 'template', unit: 'bit' }),
      parameter({ key: 'ADC_DIV', label: 'ADC 分频', type: 'integer', defaultValue: 4, effectiveValue: 4, valueSource: 'project' }),
    ]),
  ],
}

const usart3: HardwarePeripheralInstanceModel = {
  name: 'USART3',
  ipType: 'USART',
  profile: 'usart-v1',
  rccSource: 'PCLK',
  modules: [
    module('MODE', 'MODE', [
      parameter({
        key: 'Mode', label: '工作模式', type: 'enum', defaultValue: 'uart', effectiveValue: 'rs485',
        valueSource: 'override', options: [{ value: 'rs485', label: 'RS485' }],
      }),
    ]),
    module('Parameter', 'Parameter', [
      parameter({ key: 'BaudRate', label: '波特率', type: 'integer', defaultValue: 115200, effectiveValue: 9600, valueSource: 'override', unit: 'bps' }),
    ]),
  ],
}

export const hardwarePeripheralFixture: HardwarePeripheralModel = {
  pack,
  device,
  instances: [usart1, spi1, i2c1, tim2, tim3, adc1, usart3],
}

export const hardwareClockFixture: HardwareClockModel = {
  pack,
  device,
  nodes: [
    { id: 'HSI_SRC', kind: 'source', label: 'HSI', fixedHz: 24_000_000 },
    {
      id: 'PLL_SRC_SEL', kind: 'mux', label: 'PLLSRC',
      options: [{ value: 'HSI', label: 'HSI', source: 'HSI_SRC', bit: 2 }],
    },
    {
      id: 'PLL_MUL', kind: 'multiplier', label: 'PLL', inid: 'PLL_SRC_SEL',
      options: [{ value: 'PLLMUL2', label: '×2', factor: 2 }],
    },
    {
      id: 'SYSCLK_SEL', kind: 'mux', label: 'SW',
      options: [
        { value: 'HSISYS', label: 'HSISYS', source: 'HSI_SRC', bit: 0 },
        { value: 'PLL', label: 'PLL', source: 'PLL_MUL', bit: 2 },
      ],
    },
    { id: 'SYSCLK_CLK', kind: 'output', label: 'SYSCLK', inid: 'SYSCLK_SEL' },
    {
      id: 'AHB_DIV', kind: 'divider', label: 'AHB PRESC', inid: 'SYSCLK_CLK',
      options: [{ value: 'div4', label: '/4', factor: 4 }],
    },
    { id: 'HCLK_CLK', kind: 'output', label: 'HCLK', inid: 'AHB_DIV' },
    {
      id: 'APB_DIV', kind: 'divider', label: 'APB PRESC', inid: 'HCLK_CLK',
      options: [{ value: 'div1', label: '/1', factor: 1 }],
    },
    { id: 'PCLK_CLK', kind: 'output', label: 'PCLK', inid: 'APB_DIV' },
    { id: 'TIM_DIV', kind: 'divider', label: 'TIM PCLK', inid: 'PCLK_CLK', control: 'APB_DIV', mode: 'doubleUnlessDiv1' },
    { id: 'TIM_PCLK_CLK', kind: 'output', label: 'TIM PCLK', inid: 'TIM_DIV' },
    {
      id: 'ADC_DIV', kind: 'divider', label: 'ADC PRESC', inid: 'PCLK_CLK',
      options: [{ value: 'div2', label: '/2', factor: 2 }],
    },
    { id: 'ADC_CLK', kind: 'output', label: 'ADC', inid: 'ADC_DIV' },
    { id: 'USART1_CLK', kind: 'output', label: 'USART1', inid: 'PCLK_CLK' },
    { id: 'TIM2_CLK', kind: 'output', label: 'TIM2', inid: 'TIM_PCLK_CLK' },
  ],
  inputs: { HSI_SRC: 24_000_000, SYSCLK_SEL: 'HSISYS', AHB_DIV: 'div4', APB_DIV: 'div1', ADC_DIV: 'div2' },
  values: {
    HSI_SRC: 24_000_000,
    SYSCLK_CLK: 24_000_000,
    HCLK_CLK: 6_000_000,
    PCLK_CLK: 6_000_000,
    TIM_PCLK_CLK: 6_000_000,
    ADC_CLK: 3_000_000,
    USART1_CLK: 6_000_000,
    TIM2_CLK: 6_000_000,
  },
  valid: { HSI_SRC: true, SYSCLK_CLK: true, HCLK_CLK: true, PCLK_CLK: true, TIM_PCLK_CLK: true, ADC_CLK: true, USART1_CLK: true, TIM2_CLK: true },
  formulas: {},
  paths: [
    {
      instance: 'USART1',
      consumerPath: ['SYSCLK', 'HCLK', 'PCLK', 'USART1'],
      activePath: ['SYSCLK', 'HCLK', 'PCLK', 'USART1'],
      values: { PCLK: 8_000_000, USART1: 8_000_000 },
    },
    {
      instance: 'TIM2',
      consumerPath: ['SYSCLK', 'HCLK', 'PCLK', 'TIM_PCLK', 'TIM2'],
      activePath: null,
      values: { PCLK: 8_000_000, TIM_PCLK: 16_000_000, TIM2: 16_000_000 },
    },
    {
      instance: 'ADC1',
      consumerPath: ['SYSCLK', 'HCLK', 'PCLK', 'ADC', 'ADC1'],
      activePath: null,
      values: { PCLK: 8_000_000, ADC: 2_000_000, ADC1: 2_000_000 },
    },
  ],
}
