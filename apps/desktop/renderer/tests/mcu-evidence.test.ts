import { expect, it } from 'vitest'
import { presentMcuEvidence } from '../src/adapters/desktop-client/record-content'

it('renders a failed read as a separate observation and rejects links from another session', () => {
  const evidence = [{
    observation: { id: 'odr', subject: 'debug.led_reg_read', stage: 'debug', status: 'failed', value: 'failed',
      evidence: [{ kind: 'receipt', field: 'stdout', sessionId: 'session-a', branchId: 'session-a', turnId: 'turn-a',
        messageId: 'result-a', toolCallId: 'call-a' }],
      reason: 'gdb-memory-read-failed', parserVersion: 1 },
    details: [{ seq: 8, recordId: 'command-a' }],
  }]
  const translate = (key: string, values?: Record<string, string | number>) => `${key}${values === undefined ? '' : `: ${JSON.stringify(values)}`}`
  expect(presentMcuEvidence(evidence, 'session-a', translate)).toMatchObject([{
    stage: 'mcuEvidence.stage.debug', title: 'mcuEvidence.subject.gpioRegister', status: 'mcuEvidence.status.failed',
    value: 'mcuEvidence.value.registerReadFailed', reason: 'mcuEvidence.reason.gdbReadFailed', details: [{ seq: 8 }],
  }])
  expect(presentMcuEvidence(evidence, 'session-b', translate)).toEqual([])
  expect(presentMcuEvidence([{ ...evidence[0], observation: { ...evidence[0]!.observation, status: 'invented' } }], 'session-a', translate)).toEqual([])
})

it('presents actual register and physical values with localized reasons', () => {
  const translate = (key: string, values?: Record<string, string | number>) => `${key}${values === undefined ? '' : `: ${JSON.stringify(values)}`}`
  const rows = [
    { observation: { id: 'odr-value', subject: 'debug.led_reg_read', stage: 'debug', status: 'verified', value: 32,
      evidence: [{ kind: 'receipt', field: 'stdout', sessionId: 'session-a', branchId: 'session-a', turnId: 'turn-a', messageId: 'result-a', toolCallId: 'call-a' }],
      reason: 'gdb-memory-read', parserVersion: 1 }, details: [] },
    { observation: { id: 'led-on', subject: 'led.physical', stage: 'function', status: 'verified', value: 'on',
      evidence: [{ kind: 'receipt', field: 'stdout', sessionId: 'session-a', branchId: 'session-a', turnId: 'turn-a', messageId: 'result-a', toolCallId: 'call-a' }],
      reason: 'physical-observation', parserVersion: 1 }, details: [] },
  ]
  expect(presentMcuEvidence(rows, 'session-a', translate)).toMatchObject([
    { value: 'mcuEvidence.value.registerValue: {"value":"0x20"}', reason: 'mcuEvidence.reason.gdbReadObserved' },
    { value: 'mcuEvidence.value.ledOn', reason: 'mcuEvidence.reason.physicalObserved' },
  ])
})
