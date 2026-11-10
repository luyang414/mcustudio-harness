import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { recordRunState, SemanticEventStore } from '../src/index.ts'
import { transition, type RunState, type VerificationResult } from '../../verifier/src/index.ts'

const roots: string[] = []

function openStore(): SemanticEventStore {
  const root = mkdtempSync(join(tmpdir(), 'mcu-run-'))
  roots.push(root)
  return SemanticEventStore.open(root)
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主沙箱可能拦截删除
    }
  }
})

function passed(): VerificationResult {
  return { verdict: 'passed', retryable: false, itemResults: [], unmetItems: [], unmetOptional: [], budgetExhausted: false, evaluatedAt: 0 }
}

describe('L0 状态机 -> 语义事件', () => {
  it('每次迁移都落 run.state_changed，回放可重建状态序列', () => {
    const store = openStore()
    const runId = 'run-1'
    let state: RunState = 'running'

    const move = (next: RunState) => {
      recordRunState(store, 's1', { runId, from: state, to: next }, { ts: '2026-11-10T00:00:00.000Z' })
      state = next
    }

    move(transition(state, { type: 'completion_reported' }))
    store.append('s1', 'verifier.completed', { runId, verdict: 'passed' }, { ts: '2026-11-10T00:00:01.000Z' })
    move(transition(state, { type: 'verification_completed', result: passed() }))

    const events = store.read('s1')
    const states = events
      .filter((event) => event.type === 'run.state_changed')
      .map((event) => (event.payload as { to: string }).to)
    expect(states).toEqual(['awaiting_verification', 'done'])
    expect(store.verify('s1')).toMatchObject({ ok: true, count: 3 })
  })

  it('run.state_changed 只如实记录，非法迁移由状态机拒绝', () => {
    const store = openStore()
    recordRunState(store, 's1', { runId: 'r', from: 'running', to: 'done' })
    const events = store.read('s1')
    expect(events[0]?.payload).toMatchObject({ to: 'done' })
    // 状态机本身不允许 running -> done；事件只能如实记录，不能替代状态机判定
    expect(store.verify('s1').ok).toBe(true)
    expect(() => recordRunState(store, 's1', { runId: '', from: 'a', to: 'b' })).toThrow()
  })

  it('非法迁移在进入事件流前就被状态机拒绝', () => {
    expect(() => transition('running', { type: 'human_approved' })).toThrow()
  })
})
