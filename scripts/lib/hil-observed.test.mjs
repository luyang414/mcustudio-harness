import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createObservedTrace, observeCodingSnapshot } from './hil-observed.mjs'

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
