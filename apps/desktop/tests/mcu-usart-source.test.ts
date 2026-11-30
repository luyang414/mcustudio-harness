import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scanUsart1Source } from '../src/mcu-usart-source.js'

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'mcu-usart-source-'))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text, 'utf8')
  }
  return root
}

describe('scanUsart1Source', () => {
  it('finds USART1 initialization, baud rate and PA9/PA10 in project sources', () => {
    const root = fixture({
      'Src/main.c': [
        'UART_HandleTypeDef huart1;',
        'huart1.Instance = USART1;',
        'huart1.Init.BaudRate = 115200;',
      ].join('\n'),
      'Src/msp.c': [
        'void HAL_UART_MspInit(UART_HandleTypeDef *huart) {',
        '  if (huart->Instance == USART1) {',
        '    GPIO_InitStruct.Pin = GPIO_PIN_9 | GPIO_PIN_10;',
        '    GPIO_InitStruct.Alternate = GPIO_AF1_USART1;',
        '  }',
        '}',
      ].join('\n'),
    })
    try {
      const result = scanUsart1Source(root)
      expect(result).toMatchObject({ status: 'detected', instance: 'USART1', baudRate: 115200, txPin: 'PA9', rxPin: 'PA10' })
      expect(result.files).toContain('Src/main.c')
      expect(result.matches.some(match => match.line === 3 && match.text.includes('BaudRate'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not treat another UART or commented-out USART1 as detected', () => {
    const root = fixture({
      'Src/main.c': [
        '// huart2.Instance = USART1;',
        'UART_HandleTypeDef huart2;',
        'huart2.Instance = USART2;',
        'huart2.Init.BaudRate = 115200;',
        'GPIO_InitStruct.Pin = GPIO_PIN_2 | GPIO_PIN_3;',
      ].join('\n'),
    })
    try {
      expect(scanUsart1Source(root).status).toBe('not-detected')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not associate another UART baud rate or unrelated GPIO with USART1', () => {
    const root = fixture({
      'Src/usart2.c': 'UartHandle.Instance = USART2;\nUartHandle.Init.BaudRate = 57600;\n',
      'Src/isr.c': 'void USART1_IRQHandler(void) { }\n',
      'Src/gpio.c': 'GPIO_InitStruct.Pin = GPIO_PIN_9;\n',
    })
    try {
      expect(scanUsart1Source(root).status).toBe('not-detected')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps the configured build target when USART1 source is not detected', () => {
    const root = fixture({
      'mcustudio.json': JSON.stringify({ schemaVersion: 1, buildTarget: 'Current' }),
      'Src/main.c': 'huart1.Instance = USART1;\nhuart1.Init.BaudRate = 115200;\n',
    })
    try {
      expect(scanUsart1Source(root)).toMatchObject({ status: 'not-detected', buildTarget: 'Current' })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('returns not-detected for an empty project and unavailable for a missing root', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-usart-source-empty-'))
    try {
      expect(scanUsart1Source(root)).toMatchObject({ status: 'not-detected', files: [], matches: [] })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
    expect(scanUsart1Source(join(root, 'missing'))).toMatchObject({ status: 'unavailable', instance: 'USART1' })
  })
})
