import { expect, it } from 'vitest'
import type { DesktopView } from '@agent-desktop/desktop-protocol'
import { createNotificationObserver } from '../src/adapters/desktop-client/notifications.js'

type ViewInput = {
  runState?: 'idle' | 'running' | 'failed' | 'cancelled'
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
  expect(events[0]?.body ?? '').toContain('demo · 修复登录 · 任务已完成')
  expect(observer.observe(view({ runState: 'idle' }))).toEqual([])
})

it('运行中新增权限确认只提醒一次，不重复提醒已有审批', () => {
  const observer = createNotificationObserver()
  observer.observe(view({ runState: 'running' }))
  const first = observer.observe(view({ runState: 'running', pending: [{ id: 'a1', toolName: 'bash', command: 'pnpm test' }] }))
  expect(first).toHaveLength(1)
  expect(first[0]).toMatchObject({ kind: 'approval' })
  expect(first[0]?.body ?? '').toContain('需要确认：bash · pnpm test')
  expect(observer.observe(view({ runState: 'running', pending: [{ id: 'a1', toolName: 'bash', command: 'pnpm test' }] }))).toEqual([])
})

it('失败轮次报告任务失败，切换会话重新建基线', () => {
  const observer = createNotificationObserver()
  observer.observe(view({ runState: 'running' }))
  expect(observer.observe(view({ runState: 'failed' }))[0]?.body ?? '').toContain('任务失败')
  observer.observe(view({ runState: 'running', sessionId: 'session-2', sessionName: '另一个会话' }))
  expect(observer.observe(view({ runState: 'idle', sessionId: 'session-3', sessionName: '新会话' }))).toEqual([])
})

it('断开连接重置基线，重连后的运行快照不会补发完成通知', () => {
  const observer = createNotificationObserver()
  observer.observe(view({ runState: 'running' }))
  observer.observe({ viewRevision: 2, connection: 'disconnected' })
  expect(observer.observe(view({ runState: 'running' }))).toEqual([])
  expect(observer.observe(view({ runState: 'idle' }))).toHaveLength(1)
})
