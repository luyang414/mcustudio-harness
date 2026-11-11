import { describe, expect, it } from 'vitest'
import {
  isTerminal,
  transition,
  TransitionError,
  type RunState,
  type VerificationResult,
} from '../src/index.ts'

function result(verdict: VerificationResult['verdict'], retryable = false): VerificationResult {
  return {
    verdict,
    retryable,
    itemResults: [],
    unmetItems: [],
    unmetOptional: [],
    budgetExhausted: false,
    evaluatedAt: 0,
  }
}

describe('完成状态机：模型不能自己批准完成', () => {
  it('report_completion 只进入 awaiting_verification，永不直接 done', () => {
    const next = transition('running', { type: 'completion_reported' })
    expect(next).toBe('awaiting_verification')
    expect(next).not.toBe('done')
  })

  it('重复 report_completion 非法', () => {
    expect(() => transition('awaiting_verification', { type: 'completion_reported' })).toThrow(TransitionError)
  })

  it('passed + 无人门禁 -> done', () => {
    expect(transition('awaiting_verification', { type: 'verification_completed', result: result('passed') })).toBe('done')
  })

  it('passed + humanGate -> 人工确认后才 done', () => {
    const gated = transition('awaiting_verification', {
      type: 'verification_completed',
      result: result('passed'),
      humanGate: true,
    })
    expect(gated).toBe('awaiting_human_verification')
    expect(transition(gated, { type: 'human_approved' })).toBe('done')
  })

  it('人工拒绝 -> failed，不能翻成 done', () => {
    expect(transition('awaiting_human_verification', { type: 'human_rejected', reason: '不符' })).toBe('failed')
  })

  it('partial + retryable -> 回到 running；显式不可重试才落终态', () => {
    expect(transition('awaiting_verification', { type: 'verification_completed', result: result('partial', true) })).toBe('running')
    expect(transition('awaiting_verification', { type: 'verification_completed', result: result('partial', false) })).toBe('partial')
    expect(isTerminal('partial')).toBe(true)
    expect(() => transition('partial', { type: 'completion_reported' })).toThrow(TransitionError)
  })

  it('failed + retryable -> 回到 running；非 retryable -> failed', () => {
    expect(transition('awaiting_verification', { type: 'verification_completed', result: result('failed', true) })).toBe('running')
    expect(transition('awaiting_verification', { type: 'verification_completed', result: result('failed', false) })).toBe('failed')
  })

  it('自然停止 -> awaiting_user（不验证、不判成功）', () => {
    expect(transition('running', { type: 'model_stopped' })).toBe('awaiting_user')
    expect(transition('awaiting_user', { type: 'resumed' })).toBe('running')
  })
})

describe('完成状态机：取消/崩溃与非法迁移', () => {
  const active: RunState[] = ['running', 'awaiting_verification', 'awaiting_human_verification', 'awaiting_user']

  it.each(active)('%s 可取消 -> cancelled', (state) => {
    expect(transition(state, { type: 'cancelled' })).toBe('cancelled')
  })

  it.each(active)('%s 可崩溃 -> interrupted', (state) => {
    expect(transition(state, { type: 'interrupted' })).toBe('interrupted')
  })

  it('终态不可再迁移', () => {
    for (const state of ['done', 'partial', 'failed', 'cancelled', 'interrupted'] as const) {
      expect(() => transition(state, { type: 'cancelled' })).toThrow(TransitionError)
    }
  })

  it('未验证不能人工批准', () => {
    expect(() => transition('running', { type: 'human_approved' })).toThrow(TransitionError)
  })

  it('未上报完成不能直接验证', () => {
    expect(() =>
      transition('running', { type: 'verification_completed', result: result('passed') }),
    ).toThrow(TransitionError)
  })
})


describe('审批挂起与拒绝收敛（基线 §4.10.5 / mcu-verifier-change）', () => {
  it('running 在 tool_call 挂起 -> awaiting_approval', () => {
    expect(transition('running', { type: 'approval_requested' })).toBe('awaiting_approval')
    expect(isTerminal('awaiting_approval')).toBe(false)
  })

  it('批准回到 running；拒绝/超时收敛为 cancelled，不静默继续', () => {
    expect(transition('awaiting_approval', { type: 'approval_decided', approved: true })).toBe('running')
    expect(transition('awaiting_approval', { type: 'approval_decided', approved: false })).toBe('cancelled')
  })

  it('负向：审批挂起期间不得上报完成，不得直接验证，不得人工批准', () => {
    expect(() => transition('awaiting_approval', { type: 'completion_reported' })).toThrow(TransitionError)
    expect(() => transition('awaiting_approval', { type: 'verification_completed', result: result('passed') })).toThrow(TransitionError)
    expect(() => transition('awaiting_approval', { type: 'human_approved' })).toThrow(TransitionError)
  })

  it('负向：非 running 状态不得进入审批挂起；非 awaiting_approval 不得决策', () => {
    expect(() => transition('awaiting_verification', { type: 'approval_requested' })).toThrow(TransitionError)
    expect(() => transition('done', { type: 'approval_requested' })).toThrow(TransitionError)
    expect(() => transition('running', { type: 'approval_decided', approved: true })).toThrow(TransitionError)
  })

  it('负向：审批取消/崩溃仍可收敛，且不产生 done', () => {
    expect(transition('awaiting_approval', { type: 'cancelled' })).toBe('cancelled')
    expect(transition('awaiting_approval', { type: 'interrupted' })).toBe('interrupted')
  })

  it('铁律不变：completion_reported 永不直接 done；人工不能把 failed/partial 翻成 done', () => {
    expect(transition('running', { type: 'completion_reported' })).toBe('awaiting_verification')
    expect(() => transition('failed', { type: 'human_approved' })).toThrow(TransitionError)
    expect(() => transition('partial', { type: 'human_approved' })).toThrow(TransitionError)
  })
})
