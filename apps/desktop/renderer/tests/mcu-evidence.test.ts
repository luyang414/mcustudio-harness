import { expect, it } from 'vitest'
import { presentMcuEvidence } from '../src/adapters/desktop-client/record-content'

const evidence = { sessionId: 'session-a', turnId: 'turn-a', messageId: 'result-a', toolCallId: 'call-a' }
const details = { seq: 4, recordId: 'receipt:4' }
const translate = (key: string) => key

it('presents four ordered rows and uses only the owning session’s receipt link', () => {
  const input = [{ observation: { stage: 'debug', status: 'failed', evidence }, details }]
  const rows = presentMcuEvidence(input, 'session-a', translate)
  expect(rows.map(row => row.stage)).toEqual(['build', 'flash', 'debug', 'function'])
  expect(rows.filter(row => row.details !== undefined)).toMatchObject([
    { stage: 'debug', result: 'mcuEvidence.value.gdbReadFailed', basis: 'mcuEvidence.basis.gdbReceipt', details },
  ])
  expect(rows[3]?.basis).toContain('mcuEvidence.basis.physicalUnverified')
  expect(presentMcuEvidence(input, 'session-b', translate)).toEqual([])
})

it('presents a tool call with a missing receipt as insufficient evidence', () => {
  const rows = presentMcuEvidence([{ observation: { stage: 'debug', status: 'insufficient-evidence' } }], 'session-a', translate)
  expect(rows[2]).toMatchObject({
    result: 'mcuEvidence.status.insufficient', basis: 'mcuEvidence.basis.receiptUnavailable', details: undefined,
  })
})

it('shows that no debug command ran when the turn only built the firmware', () => {
  const rows = presentMcuEvidence([{ observation: { stage: 'build', status: 'passed', evidence }, details }], 'session-a', translate)
  expect(rows[2]).toMatchObject({
    stage: 'debug', result: 'mcuEvidence.status.notRun', basis: 'mcuEvidence.basis.noDebugCommand', details: undefined,
  })
})
