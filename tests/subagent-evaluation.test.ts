import { expect, it } from 'vitest'
import { summarizeDelegation, evaluationSchedule } from '../scripts/lib/subagent-evaluation.ts'

const assistant = (tokens = 10) => ({ role: 'assistant', content: [], usage: { input: tokens, output: 2, cacheRead: 3, cacheWrite: 1, cost: { total: 0.1 } } })
const child = (id = 'child', overrides = {}) => ({ role: 'toolResult', toolName: 'Agent', toolCallId: 'call', details: {
  childSessionId: id, roleName: 'scout', task: 'inspect', status: 'completed', durationMs: 1,
  usage: { input: 20, output: 4, cacheRead: 6, cacheWrite: 2, cost: 0.2, turns: 2, toolCalls: 3, measured: true }, ...overrides,
} })

it('keeps parent usage separate, adds child usage once, and counts child tools', () => {
  const result = summarizeDelegation([assistant(), child(), child()])
  expect(result.parent.totalTokens).toBe(16)
  expect(result.children.totalTokens).toBe(32)
  expect(result.combined.totalTokens).toBe(48)
  expect(result.children.toolCalls).toBe(3)
  expect(result.delegations).toBe(1)
  expect(result.combined.costUsd).toBeUndefined()
  expect(summarizeDelegation([assistant(), child()], true).combined.costUsd).toBeCloseTo(0.3)
})

it('includes cancelled child consumption but keeps missing historic tool counts unknown', () => {
  const message = child('cancelled', { status: 'aborted', usage: { input: 20, output: 4, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 2, measured: true } })
  const result = summarizeDelegation([assistant(), message])
  expect(result.children.totalTokens).toBe(24)
  expect(result.children.toolCalls).toBeUndefined()
  expect(result.statuses).toEqual({ aborted: 1 })
})

it('does not label missing results or placeholder zero usage as a complete total', () => {
  const call = { role: 'assistant', content: [{ type: 'toolCall', id: 'pending', name: 'Agent' }] }
  const result = summarizeDelegation([call])
  expect(result.combined.complete).toBe(false)
  expect(result.unsettledDelegations).toBe(1)
  expect(result.combined.totalTokens).toBeUndefined()
  expect(summarizeDelegation([assistant(0)]).parent.complete).toBe(true) // nonzero output is reported usage
  expect(summarizeDelegation([{ role: 'assistant', content: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }]).parent.complete).toBe(false)
})

it('interleaves baseline/candidate and reverses the leading configuration each repetition', () => {
  expect(evaluationSchedule(['a', 'b'], 2)).toEqual([
    { task: 'a', repetition: 1, variant: 'baseline' }, { task: 'a', repetition: 1, variant: 'candidate' },
    { task: 'b', repetition: 1, variant: 'baseline' }, { task: 'b', repetition: 1, variant: 'candidate' },
    { task: 'a', repetition: 2, variant: 'candidate' }, { task: 'a', repetition: 2, variant: 'baseline' },
    { task: 'b', repetition: 2, variant: 'candidate' }, { task: 'b', repetition: 2, variant: 'baseline' },
  ])
  expect(() => evaluationSchedule(['a'], 0)).toThrow()
})
