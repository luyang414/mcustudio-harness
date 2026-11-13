/** 原生通知的纯逻辑：请求校验、设置开关与窗口焦点判定（Electron 展示留在 main.ts）。 */

import type { NotificationPreferences } from './preferences.js'

export type NotificationEventKind = 'turn-complete' | 'approval'
export type NotificationRequestKind = NotificationEventKind | 'test'

/** Renderer 传给 Main 的一条通知事件；title/body 由产品层生成，Main 只做限长校验。 */
export interface DesktopNotificationEvent {
  kind: NotificationEventKind
  title: string
  body: string
  workspaceId?: string
  sessionId?: string
}

/** 设置页读取的通知状态。 */
export interface NotificationStatus {
  supported: boolean
  enabled: boolean
  turnComplete: boolean
  approval: boolean
}

const TITLE_MAX = 120
const BODY_MAX = 500
const ID_MAX = 200

function boundedText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (text === '' || text.length > max) return undefined
  // oxlint-disable-next-line no-control-regex -- 原生通知文字不能带控制字符
  if (/[\u0000-\u001f\u007f]/u.test(text)) return undefined
  return text
}

/** 校验 renderer 发来的事件；未知 kind、空文本或超长文本一律拒绝。 */
export function parseNotificationEvent(value: unknown): DesktopNotificationEvent | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const kind = record['kind']
  if (kind !== 'turn-complete' && kind !== 'approval') return undefined
  const title = boundedText(record['title'], TITLE_MAX)
  const body = boundedText(record['body'], BODY_MAX)
  if (title === undefined || body === undefined) return undefined
  const workspaceId = record['workspaceId']
  const sessionId = record['sessionId']
  if (workspaceId !== undefined && (typeof workspaceId !== 'string' || workspaceId === '' || workspaceId.length > ID_MAX)) return undefined
  if (sessionId !== undefined && (typeof sessionId !== 'string' || sessionId === '' || sessionId.length > ID_MAX)) return undefined
  return {
    kind,
    title,
    body,
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...(sessionId === undefined ? {} : { sessionId }),
  }
}

/** 设置页展示的可用性；不支持的系统仍保留偏好，避免迁移时丢设置。 */
export function notificationStatus(supported: boolean, preferences: NotificationPreferences): NotificationStatus {
  return {
    supported,
    enabled: preferences.enabled,
    turnComplete: preferences.turnComplete,
    approval: preferences.approval,
  }
}

/**
 * 是否应显示一条产品通知。
 * - 关闭总开关或对应子开关时不显示；
 * - 窗口处于前台时不显示（用户已经能看到界面）；
 * - 平台不支持原生通知时不显示。
 */
export function shouldShowNotification(
  preferences: NotificationPreferences,
  kind: NotificationEventKind,
  windowFocused: boolean,
  supported: boolean,
): boolean {
  if (!supported || windowFocused || !preferences.enabled) return false
  return kind === 'turn-complete' ? preferences.turnComplete : preferences.approval
}

/** 设置页“发送测试通知”的固定内容。 */
export const TEST_NOTIFICATION = {
  title: 'McuStudio Harness 通知测试',
  body: '如果你看到这条通知，说明系统通知已可用。',
} as const
