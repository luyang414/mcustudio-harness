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

function completionBody(coding: CodingView): string {
  const label = `${workspaceLabel(coding)} · ${sessionLabel(coding)}`
  const outcome = coding.settlement?.outcome
  const reason = outcome === 'failed' ? '本轮失败'
    : outcome === 'truncated' ? '输出达到上限'
      : outcome === 'completed' ? '本轮已结束'
        : outcome === 'cancelled' ? '本轮已取消'
          : '会话已结束'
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
 * - `runState` 离开 running 时用最终 settlement 通知，按 turnId 去重；
 * - `pending` 新增审批项且仍在运行 → 一条权限确认通知；
 * - 切换 host / 工作区 / 会话或断开重连时重新建立基线，不补发旧状态。
 */
export function createNotificationObserver(): NotificationObserver {
  let generation: string | undefined
  let activeKey: string | undefined
  let wasRunning = false
  let lastSettlementTurn: string | undefined
  let knownApprovals = new Set<string>()

  const reset = (): void => {
    generation = undefined
    activeKey = undefined
    wasRunning = false
    lastSettlementTurn = undefined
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
        lastSettlementTurn = coding.settlement?.turnId
        knownApprovals = new Set(view.snapshot.pending.map(approval => approval.id))
        return []
      }

      const running = view.snapshot.runState === 'running'
      const events: NotificationCandidate[] = []
      const settledTurn = coding.settlement?.turnId
      if (wasRunning && !running && (settledTurn === undefined || settledTurn !== lastSettlementTurn)) {
        lastSettlementTurn = settledTurn ?? lastSettlementTurn
        events.push({
          kind: 'turn-complete',
          title: APP_TITLE,
          body: completionBody(coding),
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
