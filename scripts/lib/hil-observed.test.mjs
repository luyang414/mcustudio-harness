import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createObservedTrace, hasSerialEvidence, observeCodingSnapshot } from './hil-observed.mjs'

test('keeps early skill and command calls when a later compacted view drops them', () => {
  const trace = createObservedTrace()
  observeCodingSnapshot(trace, {
    toolCalls: [
      { id: 'skill-keil', name: 'read_skill', args: '{"name":"keil"}' },
      { id: 'build', name: 'exec_command', args: '{"command":"python"}' },
    ],
    messages: [{ role: 'assistant', blocks: [{ type: 'text', text: 'compiled' }] }],
  })
  observeCodingSnapshot(trace, {
    toolCalls: [{ id: 'reset', name: 'exec_command', args: '{"command":"python"}' }],
    messages: [{ role: 'assistant', blocks: [{ type: 'text', text: 'done' }] }],
  })

  assert.deepEqual([...trace.toolCalls.values()].map(call => call.id), ['skill-keil', 'build', 'reset'])
  assert.deepEqual([...trace.text], ['compiled', 'done'])
})

test('deduplicates repeated snapshots by tool-call id', () => {
  const trace = createObservedTrace()
  const call = { id: 'same', name: 'exec_command', args: '{"command":"python"}' }
  observeCodingSnapshot(trace, { toolCalls: [call] })
  observeCodingSnapshot(trace, { toolCalls: [call] })
  assert.equal(trace.toolCalls.size, 1)
})

test('finds serial evidence across monitor and send calls that scrolled out of the final view', () => {
  const calls = [
    { name: 'exec_command', args: '{"args":["serial_monitor.py","--port","COM11"]}', result: '{"jobId":"job-1"}' },
    { name: 'job_output', args: '{"job_id":"job-1"}', result: '{"text":" UART Hyperterminal communication based on IT"}' },
    { name: 'exec_command', args: '{"args":["serial_send.py","--hex","0102"]}', result: JSON.stringify({ rx: '\u0001\u0002\r\n Example Finished\r\n' }) },
  ]
  assert.equal(hasSerialEvidence(calls, 'fixed12', 'IT'), true)
})

test('does not count source text as serial evidence', () => {
  const calls = [
    { name: 'read_file', args: '{"path":"Src/main.c"}', result: 'based on IT\r\n Example Finished\r\n' },
  ]
  assert.equal(hasSerialEvidence(calls, 'fixed12', 'IT'), false)
})

test('requires both the startup prompt and completion marker for the fixed12 scenario', () => {
  const calls = [{ name: 'exec_command', args: 'serial_send.py', result: 'Example Finished' }]
  assert.equal(hasSerialEvidence(calls, 'fixed12', 'IT'), false)
})

test('accepts structured tool-call args and results', () => {
  assert.equal(hasSerialEvidence([
    { name: 'exec_command', args: { args: ['serial_send.py'] }, result: { rx: 'based on IT ... Example Finished' } },
  ], 'fixed12', 'IT'), true)
})

test('recognizes autobaud and indefinite serial scenarios', () => {
  assert.equal(hasSerialEvidence([
    { name: 'exec_command', args: 'serial_send.py', result: 'Auto BaudRate Test' },
  ], 'autobaud', 'IT'), true)
  assert.equal(hasSerialEvidence([
    { name: 'exec_command', args: 'serial_send.py', result: '01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f 10' },
  ], 'indefinite', 'IT'), true)
})
