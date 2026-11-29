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
    { id: 'SYSCLK', kind: 'mux' },
    { id: 'HCLK', kind: 'divider', parent: 'SYSCLK', formula: 'HCLK = SYSCLK / AHB_DIV' },
    { id: 'PCLK', kind: 'divider', parent: 'HCLK', formula: 'PCLK = HCLK / APB_DIV' },
    { id: 'TIM_PCLK', kind: 'multiplier', parent: 'PCLK', formula: 'TIM_PCLK = PPRE == 1 ? PCLK : PCLK × 2' },
    { id: 'ADC', kind: 'divider', parent: 'PCLK', formula: 'ADC = PCLK / ADCDIV' },
    { id: 'USART1', kind: 'consumer', parent: 'PCLK' },
    { id: 'TIM2', kind: 'consumer', parent: 'TIM_PCLK' },
    { id: 'ADC1', kind: 'consumer', parent: 'ADC' },
  ],
  formulas: {
    TIM_PCLK: 'PPRE == 1 ? PCLK : PCLK × 2',
    ADC: 'ADC = PCLK / ADCDIV',
  },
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
