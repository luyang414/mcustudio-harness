import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { observeGdbLedRead, observeMcuCommand, projectMcuEvidence } from '../src/mcu-evidence.js'

const scope = { sessionId: 'session-a', branchId: 'branch-a', turnId: 'turn-a' }
const gdbRef = { kind: 'receipt' as const, ...scope, messageId: 'gdb-result', toolCallId: 'gdb-1', field: 'stdout' as const }
const buildRef = { ...gdbRef, messageId: 'build-result', toolCallId: 'build-1' }
const flashRef = { ...gdbRef, messageId: 'flash-result', toolCallId: 'flash-1' }
const serialRef = { ...gdbRef, messageId: 'serial-result', toolCallId: 'serial-1' }
const gdb = {
  action: 'run', status: 'ok', details: {
    returncode: 0,
    commands: ['info registers pc sp', 'p/x LED_PORT->ODR'],
    output: 'pc 0x08000100\nCannot access memory at address 0x50000414\n',
  },
}

describe('MCU evidence from committed command receipts', () => {
  it('projects observations from the exact same-turn bundled command call without exposing them as tool output', () => {
    const root = 'D:/suite/embeddedskills'
    const stdout = JSON.stringify(gdb)
    const history = [
      { id: 'user-1', message: { role: 'user', content: 'Check USART and LED.' } },
      { id: 'assistant-1', message: { role: 'assistant', content: [{
        type: 'toolCall', id: 'gdb-1', name: 'exec_command',
        arguments: { command: 'python', args: [root + '/pyocd/scripts/pyocd_gdb.py', 'run', '--target', 'PY32F072xB', '--json'] },
      }] } },
      { id: 'result-1', message: { role: 'toolResult', toolCallId: 'gdb-1', isError: false, content: [{ type: 'text', text: '{}' }],
        details: { stdout, stderr: '', exitCode: 0, truncated: false, cwd: 'D:/suite' } } },
      { id: 'assistant-2', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'The register read failed.' }] } },
    ]
    const project = (session: string) => projectMcuEvidence(history as unknown as HostMessageEntry[], session, root).get('assistant-2')
    expect(project('session-a')).toMatchObject([
      { subject: 'debug.led_reg_read', status: 'failed', evidence: [{ toolCallId: 'gdb-1', messageId: 'result-1' }] },
      { subject: 'debug.led_function', status: 'unverified' },
      { subject: 'led.physical', status: 'unverified' },
    ])
    expect(project('session-b')?.[0]?.evidence[0]).toMatchObject({ sessionId: 'session-b' })
    history[1]!.message.content = [{ type: 'toolCall', id: 'gdb-1', name: 'exec_command',
      arguments: { command: 'python', args: ['D:/unrelated/pyocd_gdb.py', 'run', '--target', 'PY32F072xB', '--json'] } }]
    expect(project('session-a')).toBeUndefined()
  })
  it('recognizes the bundled script and records the result before output preview clipping', () => {
    const input = { ref: gdbRef, stdout: JSON.stringify({ ...gdb, details: { ...gdb.details,
      output: 'x'.repeat(32000) + '\n' + gdb.details.output } }), complete: true }
    const root = 'D:/suite/embeddedskills'
    const args = { command: 'python', args: [root + '/pyocd/scripts/pyocd_gdb.py', 'run', '--target', 'PY32F072xB', '--json'] }
    expect(observeMcuCommand(root, args, input)).toMatchObject([{ subject: 'debug.led_reg_read', status: 'failed' }])
    expect(observeMcuCommand(root, { ...args, args: ['D:/unrelated/pyocd_gdb.py', ...args.args.slice(1)] }, input)).toEqual([])
    expect(observeMcuCommand(root, { ...args, args: [...args.args, '--commands', 'p/x LED_PORT->ODR'] },
      { ref: gdbRef, stdout: '{"cut":', complete: false })).toMatchObject([{ subject: 'debug.led_reg_read', status: 'insufficient-evidence' }])
  })
  it('binds a dispatched HEX to its build by content and keeps UART identity separate', () => {
    const root = 'D:/suite/embeddedskills'
    const path = 'D:/project/out/example.hex'
    const sha256 = '1'.repeat(64)
    const build = { path, sha256, ref: buildRef }
    const args = { command: 'python', args: [root + '/pyocd/scripts/pyocd_tool.py', 'flash', '--file', 'out/example.hex',
      '--target', 'PY32F072xB', '--probe', 'probe-A', '--json'] }
    const observe = (hash: string, programmed: number, probe = 'probe-A') => observeMcuCommand(root, args, {
      ref: flashRef, complete: true, cwd: 'D:/project', stdout: JSON.stringify({ action: 'flash', status: 'ok',
        details: { returncode: 0, programmed, identical: programmed === 0 ? 4096 : 0,
          dispatchedHex: { path, sha256: hash, target: 'PY32F072xB', probe } } }),
    }, build)
    expect(observe(sha256, 0)).toMatchObject([
      { subject: 'flash.image', status: 'verified', value: { programmed: 0, identical: 4096 } },
      { subject: 'flash.image_binding', status: 'verified', evidence: [buildRef, flashRef] },
    ])
    expect(observe(sha256, 4096)[0]).toMatchObject({ status: 'verified', value: { programmed: 4096, identical: 0 } })
    expect(observe('2'.repeat(64), 0)[1]?.status).toBe('unverified')
    expect(observe(sha256, 0, 'probe-B')[1]?.status).toBe('unverified')
    expect(observeMcuCommand(root, { command: 'python', args: [root + '/serial/scripts/serial_send.py', 'send', '--hex', '--wait-response', '--json'] },
      { ref: serialRef, complete: true, stdout: JSON.stringify({ action: 'send', status: 'ok',
        details: { tx: '41 42', tx_bytes: 2, rx_hex: '0a 41 42 0a', rx_bytes: 4 } }) }, build)).toMatchObject([
      { subject: 'serial.echo', status: 'verified', value: 'pass' },
      { subject: 'serial.current_build', status: 'unverified' },
    ])
  })
  it('records the ODR read failure despite success of the enclosing command', () => {
    expect(observeGdbLedRead({ ref: gdbRef, stdout: JSON.stringify(gdb), complete: true }, 0x50000414)).toMatchObject({
      subject: 'debug.led_reg_read', status: 'failed', value: 'failed', evidence: [gdbRef],
    })
  })

  it('reports insufficient evidence when a recognized serial receipt omits required fields', () => {
    const root = 'D:/suite/embeddedskills'
    const result = observeMcuCommand(root, {
      command: 'python', args: [root + '/serial/scripts/serial_send.py', 'send', '--hex', '--wait-response', '--json'],
    }, { ref: serialRef, complete: true, stdout: JSON.stringify({ action: 'send', status: 'ok', details: { tx: '41 42', tx_bytes: 2 } }) })
    expect(result).toEqual(expect.arrayContaining([
      expect.objectContaining({ subject: 'serial.echo', status: 'insufficient-evidence', reason: 'serial-echo-fields-unavailable' }),
      expect.objectContaining({ subject: 'serial.current_build', status: 'unverified' }),
    ]))
  })

  it('recognizes the target ODR failure among unrelated failures in the retained GDB receipt', () => {
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/mcu-gdb-multi-errors.json', import.meta.url), 'utf8')) as {
      receipt: typeof gdb
    }
    const input = { ref: gdbRef, stdout: JSON.stringify(fixture.receipt), complete: true }
    expect(observeGdbLedRead(input, 0x50000414)).toMatchObject({
      subject: 'debug.led_reg_read', status: 'failed', reason: 'gdb-memory-read-failed',
    })
    const root = 'D:/suite/embeddedskills'
    expect(observeMcuCommand(root, {
      command: 'python', args: [root + '/pyocd/scripts/pyocd_gdb.py', 'run', '--target', 'PY32F072xB',
        '--commands', 'p/x LED_PORT->ODR', '--json'],
    }, input)).toMatchObject([{ subject: 'debug.led_reg_read', status: 'failed' }])
  })

  it('requires an otherwise successful GDB receipt and exactly one failure at the requested address', () => {
    const input = { ref: gdbRef, stdout: JSON.stringify(gdb), complete: true }
    expect(observeGdbLedRead({ ...input, stdout: JSON.stringify({ ...gdb, status: 'error' }) }, 0x50000414, true)?.status)
      .toBe('insufficient-evidence')
    expect(observeGdbLedRead({ ...input, stdout: JSON.stringify({ ...gdb, details: { ...gdb.details, returncode: 1 } }) }, 0x50000414, true)?.status)
      .toBe('insufficient-evidence')
    const duplicateTarget = { ...gdb, details: { ...gdb.details,
      output: gdb.details.output + 'Cannot access memory at address 0x50000414\n' } }
    expect(observeGdbLedRead({ ...input, stdout: JSON.stringify(duplicateTarget) }, 0x50000414, true)?.status)
      .toBe('insufficient-evidence')
  })

  it('requires the same call, the requested read, a matching address and retained output', () => {
    const input = { ref: gdbRef, stdout: JSON.stringify(gdb), complete: true }
    expect(observeGdbLedRead(input, 0x50000418)?.status).toBe('insufficient-evidence')
    expect(observeGdbLedRead({ ...input, complete: false }, 0x50000414)?.status).toBe('insufficient-evidence')
    expect(observeGdbLedRead({ ...input, stdout: JSON.stringify({ ...gdb, details: { ...gdb.details, commands: ['continue'] } }) }, 0x50000414, true))
      .toMatchObject({ status: 'insufficient-evidence' })
    expect(observeGdbLedRead({ ...input, stdout: JSON.stringify({ ...gdb, schemaVersion: 99 }) }, 0x50000414, true)?.status).toBe('insufficient-evidence')
  })

  it('accepts a structured read of the expected address and rejects stale or ambiguous subcommand results', () => {
    const read = { index: 1, address: 0x50000414, status: 'ok', value: 32 }
    const result = (subcommands: object[]) => ({ ref: gdbRef, complete: true, stdout: JSON.stringify({
      ...gdb, details: { ...gdb.details, output: '', subcommands },
    }) })
    expect(observeGdbLedRead(result([read]), 0x50000414)).toMatchObject({ status: 'verified', value: 32 })
    expect(observeGdbLedRead(result([{ ...read, index: 0 }]), 0x50000414)?.status).toBe('insufficient-evidence')
    expect(observeGdbLedRead(result([read, { ...read, status: 'error' }]), 0x50000414)?.status).toBe('insufficient-evidence')
  })

  it.each([
    ['aborted', 'serial-send-cancelled'],
    ['timedOut', 'serial-send-timed-out'],
  ] as const)('keeps a %s tool outcome visible on the originating answer', (flag, reason) => {
    const root = 'D:/suite/embeddedskills'
    const history = [
      { id: 'user-1', message: { role: 'user', content: 'Send and verify this UART payload.' } },
      { id: 'assistant-call', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'serial-1', name: 'exec_command',
        arguments: { command: 'python', args: [root + '/serial/scripts/serial_send.py', 'send', '--hex', '--wait-response', '--json'] } }] } },
      { id: 'serial-result', message: { role: 'toolResult', toolCallId: 'serial-1', isError: true, content: [],
        details: { [flag]: true, cwd: 'D:/suite' } } },
      { id: 'assistant-final', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'The UART result is unavailable.' }] } },
    ]
    expect(projectMcuEvidence(history as unknown as HostMessageEntry[], 'session-a', root).get('assistant-final'))
      .toEqual(expect.arrayContaining([expect.objectContaining({ subject: 'serial.echo', status: 'insufficient-evidence', reason,
        evidence: [expect.objectContaining({ turnId: 'user-1' })] })]))
  })

  it('attaches a late tool result to its original answer and turn', () => {
    const root = 'D:/suite/embeddedskills'
    const history = [
      { id: 'user-1', message: { role: 'user', content: 'Read the LED register.' } },
      { id: 'assistant-call', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'gdb-1', name: 'exec_command',
        arguments: { command: 'python', args: [root + '/pyocd/scripts/pyocd_gdb.py', 'run', '--target', 'PY32F072xB', '--json'] } }] } },
      { id: 'assistant-final-1', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'The result is pending.' }] } },
      { id: 'user-2', message: { role: 'user', content: 'Continue with a separate task.' } },
      { id: 'gdb-result-late', message: { role: 'toolResult', toolCallId: 'gdb-1', isError: false, content: [],
        details: { stdout: JSON.stringify(gdb), exitCode: 0, truncated: false, cwd: 'D:/suite' } } },
      { id: 'assistant-final-2', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'The separate task is complete.' }] } },
    ]
    const projected = projectMcuEvidence(history as unknown as HostMessageEntry[], 'session-a', root)
    expect(projected.get('assistant-final-1')).toEqual(expect.arrayContaining([expect.objectContaining({ subject: 'debug.led_reg_read',
      status: 'failed', evidence: [expect.objectContaining({ turnId: 'user-1', messageId: 'gdb-result-late' })] })]))
    expect(projected.has('assistant-final-2')).toBe(false)
  })

})
import type { HostMessageEntry } from '@agent-desktop/runtime-pi'
