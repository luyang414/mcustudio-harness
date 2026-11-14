import type { CodingAction, CodingActionResult, CodingQueueRecovery, DesktopView } from '@agent-desktop/desktop-protocol'

type RecoveryItem = CodingQueueRecovery['items'][number]

const STATUS_LABELS: Record<RecoveryItem['status'], string> = {
  restored: '已恢复到队列',
  'not-restored': '未恢复',
  'delivery-unknown': '送达状态未知',
}

export function queueRecoveryRowView(recovery: CodingQueueRecovery, itemId: string) {
  const item = recovery.items.find(row => row.id === itemId)
  if (item === undefined) return undefined
  return {
    originalText: recovery.original.find(row => row.id === item.id)?.text,
    attemptedText: item.text,
    status: item.status,
    label: STATUS_LABELS[item.status],
    deliveryKnown: false as const,
  }
}

export interface QueueRecoveryBridge {
  getView(): Promise<DesktopView>
  codingAction(input: CodingAction): Promise<CodingActionResult>
}

export function queueRecoveryLocksQueue(recovery: CodingQueueRecovery | undefined): boolean {
  return recovery?.status === 'rebuilding' || (recovery?.status === 'failed' && recovery.acknowledgedAt === undefined)
}

export function queueRecoveryPanelView(recovery: CodingQueueRecovery) {
  return {
    heading: recovery.status === 'rebuilding' ? '恢复处理中' : recovery.status === 'recovered' ? '队列已重建' : recovery.acknowledgedAt === undefined ? '队列操作已锁定' : '已确认查看',
    locked: queueRecoveryLocksQueue(recovery),
    entries: recovery.items.flatMap(item => {
      const row = queueRecoveryRowView(recovery, item.id)
      return row === undefined ? [] : [{ ...row, id: item.id, lane: item.lane }]
    }),
    originalNotInTargets: recovery.original.filter(original => !recovery.items.some(item => item.id === original.id)),
    canAcknowledge: recovery.status === 'failed' && recovery.acknowledgedAt === undefined,
    canCopy: recovery.original.length > 0,
    deliveryNotice: '原消息供核对。恢复到队列不代表已送达；送达状态未知的消息不会自动重发。',
  }
}

export async function copyQueueRecoveryOriginal(bridge: { writeClipboard?(text: string): Promise<boolean> } | undefined, recovery: CodingQueueRecovery): Promise<void> {
  const text = recovery.original.map(item => item.text).join('\n\n')
  if (text.length > 256 * 1024 || bridge?.writeClipboard === undefined || !await bridge.writeClipboard(text)) {
    throw new Error('原文复制未被桌面 Host 接受。')
  }
}

export async function acknowledgeQueueRecovery(bridge: QueueRecoveryBridge, sessionId: string, recovery: CodingQueueRecovery): Promise<void> {
  const view = await bridge.getView()
  const coding = view.snapshot?.coding
  const current = coding?.queue?.recovery
  if (view.hostInstanceId === undefined || coding === undefined || `${coding.workspaceId}:${coding.sessionId}` !== sessionId
    || current?.id !== recovery.id || current.revision !== recovery.revision || current.status !== 'failed' || current.acknowledgedAt !== undefined) {
    throw new Error('队列恢复记录已变化或会话已切换，请刷新后检查。')
  }
  const result = await bridge.codingAction({ kind: 'acknowledgeQueueRecovery', context: {
    hostInstanceId: view.hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId,
  }, recoveryId: recovery.id, revision: recovery.revision })
  if (result.sessionId !== coding.sessionId) throw new Error('Host 未确认队列恢复记录。')
}
