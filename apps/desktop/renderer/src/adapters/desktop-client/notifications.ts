/** 把 Host 视图的轮次/审批状态变化转成系统通知候选；纯逻辑，便于单测。 */
import type { CodingView, DesktopView } from '@agent-desktop/desktop-protocol'

export type NotificationEventKind = 'turn-complete' | 'approval'

export interface NotificationCandidate {
  kind: NotificationEventKind
  title: string
  body: string
  workspaceId: string
  sessionId: string
}

export interface NotificationObserver {
  /** 每次收到新视图返回 0..n 条应展示的通知；首帧只建立基线，不会补发历史状态。 */
  observe: (view: DesktopView) => readonly NotificationCandidate[]
  /** 断开或页面重载时清空，避免重连快照被当成新事件。 */
  reset: () => void
}

const APP_TITLE = 'McuStudio Harness'
const BODY_MAX = 500

function workspaceLabel(coding: CodingView): string {
  const root = coding.workspaceRoot.trim()
  const name = root.split(/[\\/]/u).filter(Boolean).at(-1)
  return name === undefined || name === '' ? '工作区' : name
}

function sessionLabel(coding: CodingView): string {
  const name = coding.sessions?.find(session => session.id === coding.sessionId)?.name?.trim()
  return name === undefined || name === '' ? '当前会话' : name
}

function truncate(text: string, max: number): string {
  const compact = text.replace(/\s+/gu, ' ').trim()
  return compact.length <= max ? compact : `${compact.slice(0, max - 1)}…`
}

function completionBody(view: DesktopView, coding: CodingView): string {
  const label = `${workspaceLabel(coding)} · ${sessionLabel(coding)}`
  const state = view.snapshot?.runState
  const reason = state === 'failed' ? '任务失败' : state === 'cancelled' ? '任务已取消' : '任务已完成'
  return truncate(`${label} · ${reason}`, BODY_MAX)
}

function approvalBody(view: DesktopView, coding: CodingView, count: number): string {
  const label = `${workspaceLabel(coding)} · ${sessionLabel(coding)}`
  if (count > 1) return truncate(`${label} · 有 ${count} 个操作等待确认`, BODY_MAX)
  const approval = view.snapshot?.pending?.[0]
  const detail = approval === undefined
    ? '需要你的确认'
    : `需要确认：${approval.toolName}${approval.command === null || approval.command === '' ? '' : ` · ${truncate(approval.command, 80)}`}`
  return truncate(`${label} · ${detail}`, BODY_MAX)
}

function keyOf(view: DesktopView, coding: CodingView): string {
  return `${view.hostInstanceId ?? 'local'}\u0000${coding.workspaceId}\u0000${coding.sessionId}`
}

/**
 * 观察当前活动会话：
 * - `runState` 从 running 变为 idle/failed/cancelled → 一条完成通知；
 * - `pending` 新增审批项且仍在运行 → 一条权限确认通知；
 * - 切换 host / 工作区 / 会话或断开重连时重新建立基线，不补发旧状态。
 */
export function createNotificationObserver(): NotificationObserver {
  let generation: string | undefined
  let activeKey: string | undefined
  let wasRunning = false
  let knownApprovals = new Set<string>()

  const reset = (): void => {
    generation = undefined
    activeKey = undefined
    wasRunning = false
    knownApprovals = new Set()
  }

  return {
    reset,
    observe(view: DesktopView): readonly NotificationCandidate[] {
      if (view.connection !== 'connected' || view.snapshot === undefined || view.snapshot.coding === undefined) {
        reset()
        return []
      }
      const coding = view.snapshot.coding
      const nextGeneration = view.hostInstanceId ?? 'local'
      const nextKey = keyOf(view, coding)
      if (generation !== nextGeneration || activeKey !== nextKey) {
        generation = nextGeneration
        activeKey = nextKey
        wasRunning = view.snapshot.runState === 'running'
        knownApprovals = new Set(view.snapshot.pending.map(approval => approval.id))
        return []
      }

      const running = view.snapshot.runState === 'running'
      const events: NotificationCandidate[] = []
      if (wasRunning && !running) {
        events.push({
          kind: 'turn-complete',
          title: APP_TITLE,
          body: completionBody(view, coding),
          workspaceId: coding.workspaceId,
          sessionId: coding.sessionId,
        })
      }

      const currentApprovals = new Set(view.snapshot.pending.map(approval => approval.id))
      const added = [...currentApprovals].filter(id => !knownApprovals.has(id))
      if (running && added.length > 0) {
        events.push({
          kind: 'approval',
          title: APP_TITLE,
          body: approvalBody(view, coding, added.length),
          workspaceId: coding.workspaceId,
          sessionId: coding.sessionId,
        })
      }

      wasRunning = running
      knownApprovals = currentApprovals
      return events
    },
  }
}
