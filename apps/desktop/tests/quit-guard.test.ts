import { describe, expect, it } from 'vitest'
import { needsQuitConfirmation, quitPrompt } from '../src/quit-guard.ts'

const TASK = { sessionId: 's1', runId: 'run-1', state: 'running' }

describe('退出前任务查询', () => {
  it('没有活跃任务时直接退出，不打扰用户', () => {
    expect(needsQuitConfirmation([], true)).toBe(false)
  })

  it('有活跃任务且能弹窗时才需要确认', () => {
    expect(needsQuitConfirmation([TASK], true)).toBe(true)
    // 窗口已销毁时无法询问，不得阻塞退出（否则进程会挂住）。
    expect(needsQuitConfirmation([TASK], false)).toBe(false)
  })

  it('提示文案带上 runId / 状态，并说明未知结果不会自动重试', () => {
    const prompt = quitPrompt([TASK, { sessionId: 's1', runId: 'run-2', state: 'awaiting_approval' }])
    expect(prompt.message).toBe('有 2 个任务尚未结束')
    expect(prompt.detail).toContain('run-1 · running')
    expect(prompt.detail).toContain('run-2 · awaiting_approval')
    expect(prompt.detail).toContain('已派发但结果未知的命令不会自动重试')
  })
})
