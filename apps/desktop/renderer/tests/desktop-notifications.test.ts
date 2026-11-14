import { expect, it } from 'vitest'
import type { DesktopView } from '@agent-desktop/desktop-protocol'
import { createNotificationObserver } from '../src/adapters/desktop-client/notifications.js'

type ViewInput = {
  runState?: 'idle' | 'running' | 'failed' | 'cancelled'
  settlement?: { turnId: string; outcome: 'failed' | 'truncated' | 'completed' }
  pending?: readonly { id: string; toolName: string; command: string | null }[]
  workspaceRoot?: string
  workspaceId?: string
  sessionId?: string
  sessionName?: string
}

function view(input: ViewInput = {}): DesktopView {
  return {
    viewRevision: 1,
    connection: 'connected',
    hostInstanceId: 'host-1',
    snapshot: {
      runState: input.runState ?? 'idle',
      pending: input.pending ?? [],
      session: { status: 'ready', mode: 'coding' },
      coding: {
        workspaceRoot: input.workspaceRoot ?? 'C:\\workspace\\demo',
        workspaceId: input.workspaceId ?? 'workspace-1',
        sessionId: input.sessionId ?? 'session-1',
        settlement: input.settlement,
        permissionMode: 'workspace-write',
        toolCalls: [],
        messages: [],
        sessions: [{ id: input.sessionId ?? 'session-1', name: input.sessionName ?? '修复登录' }],
      },
    },
  } as unknown as DesktopView
}

it('running → idle 发出完成通知，首帧只建基线', () => {
  const observer = createNotificationObserver()
  expect(observer.observe(view({ runState: 'running' }))).toEqual([])
  const events = observer.observe(view({ runState: 'idle' }))
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ kind: 'turn-complete', title: 'McuStudio Harness' })
  expect(events[0]?.body ?? '').toContain('demo · 修复登录 · 会话已结束')
  expect(observer.observe(view({ runState: 'idle' }))).toEqual([])
})

it.each([['failed', '本轮失败'], ['truncated', '输出达到上限'], ['completed', '本轮已结束']] as const)(
  'idle 使用 %s 结算生成通知',
  (outcome, expected) => {
    const observer = createNotificationObserver()
    observer.observe(view({ runState: 'running' }))
    const settled = view({ settlement: { turnId: 'turn-1', outcome } })
    expect(observer.observe(settled)[0]?.body).toContain(expected)
    expect(observer.observe(settled)).toEqual([])
  },
)

it('运行中新增权限确认只提醒一次，不重复提醒已有审批', () => {
  const observer = createNotificationObserver()
  observer.observe(view({ runState: 'running' }))
  const first = observer.observe(view({ runState: 'running', pending: [{ id: 'a1', toolName: 'bash', command: 'pnpm test' }] }))
  expect(first).toHaveLength(1)
  expect(first[0]).toMatchObject({ kind: 'approval' })
  expect(first[0]?.body ?? '').toContain('需要确认：bash · pnpm test')
  expect(observer.observe(view({ runState: 'running', pending: [{ id: 'a1', toolName: 'bash', command: 'pnpm test' }] }))).toEqual([])
})

it('没有最终结算的旧快照只报告会话结束，切换会话重新建基线', () => {
  const observer = createNotificationObserver()
  observer.observe(view({ runState: 'running' }))
  expect(observer.observe(view({ runState: 'failed' }))[0]?.body ?? '').toContain('会话已结束')
  observer.observe(view({ runState: 'running', sessionId: 'session-2', sessionName: '另一个会话' }))
  expect(observer.observe(view({ runState: 'idle', sessionId: 'session-3', sessionName: '新会话' }))).toEqual([])
})

it('相同轮次再次出现在运行到结束的快照序列中也不重复提醒', () => {
  const observer = createNotificationObserver()
  const running = view({ runState: 'running' })
  const first = view({ settlement: { turnId: 'first', outcome: 'completed' } })
  const second = view({ settlement: { turnId: 'second', outcome: 'completed' } })
  observer.observe(running)
  expect(observer.observe(first)).toHaveLength(1)
  observer.observe(running)
  expect(observer.observe(first)).toEqual([])
  observer.observe(running)
  expect(observer.observe(second)).toHaveLength(1)
})

it('断开连接重置基线，重连后的运行快照不会补发完成通知', () => {
  const observer = createNotificationObserver()
  observer.observe(view({ runState: 'running' }))
  observer.observe({ viewRevision: 2, connection: 'disconnected' })
  expect(observer.observe(view({ runState: 'running' }))).toEqual([])
  expect(observer.observe(view({ runState: 'idle' }))).toHaveLength(1)
})
