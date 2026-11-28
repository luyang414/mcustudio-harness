import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import type { HostMessageEntry } from '@agent-desktop/runtime-pi'
import { projectMcuEvidence } from '../src/mcu-evidence.js'

it('projects four positive results on the final answer from bundled command receipts', () => {
  const root = resolve('embeddedskills')
  const commands = [
    { script: 'keil/scripts/keil_build.py', action: 'build', metrics: { errors: 0 } },
    { script: 'pyocd/scripts/pyocd_tool.py', action: 'flash', details: { returncode: 0, programmed: 4096, identical: 0 } },
    { script: 'pyocd/scripts/pyocd_gdb.py', action: 'run', details: { returncode: 0, output: 'Breakpoint 1, HAL_UART_Receive_IT ()' } },
    { script: 'serial/scripts/serial_send.py', action: 'send', args: ['41 42', '--hex', '--wait-response'],
      details: { tx: '41 42', tx_bytes: 2, rx_hex: '0a 41 42 0a', rx_bytes: 4 } },
  ]
  const history = [
    { id: 'user', message: { role: 'user', content: 'Build and check USART.' } },
    ...commands.flatMap(({ script, action, args, ...receipt }) => [
      { id: action, message: { role: 'assistant', stopReason: 'toolUse', content: [{
        type: 'toolCall', id: action, name: 'exec_command',
        arguments: { command: 'python', args: [resolve(root, script), ...(args ?? [action]), '--json'] },
      }] } },
      { id: action + '-receipt', message: { role: 'toolResult', toolCallId: action, details: {
        exitCode: 0, stdout: JSON.stringify({ action, status: 'ok', ...receipt }),
      } } },
    ]),
    { id: 'answer', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Observed a serial echo.' }] } },
  ]
  const result = projectMcuEvidence(history as unknown as HostMessageEntry[], 'session-a', root)
  expect([...result.keys()]).toEqual(['answer'])
  expect(result.get('answer')).toMatchObject([
    { stage: 'build', status: 'passed' },
    { stage: 'flash', status: 'written', count: 4096 },
    { stage: 'debug', status: 'breakpoint-hit', evidence: { toolCallId: 'run', messageId: 'run-receipt', turnId: 'user' } },
    { stage: 'function', status: 'echo-matched' },
  ])
})
