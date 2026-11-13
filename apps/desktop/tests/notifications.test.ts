import { expect, it } from 'vitest'
import { notificationStatus, parseNotificationEvent, shouldShowNotification } from '../src/notifications.js'
import { DEFAULT_NOTIFICATION_PREFERENCES, type NotificationPreferences } from '../src/preferences.js'

const enabled: NotificationPreferences = DEFAULT_NOTIFICATION_PREFERENCES

it('通知事件只接受已知 kind 与限长文本', () => {
  expect(parseNotificationEvent({ kind: 'turn-complete', title: 'McuStudio Harness', body: '任务已完成' })).toEqual({
    kind: 'turn-complete', title: 'McuStudio Harness', body: '任务已完成',
  })
  expect(parseNotificationEvent({ kind: 'approval', title: 'McuStudio Harness', body: '需要确认：bash', workspaceId: 'w', sessionId: 's' }))
    .toMatchObject({ kind: 'approval', workspaceId: 'w', sessionId: 's' })
  expect(parseNotificationEvent({ kind: 'unknown', title: 'x', body: 'y' })).toBeUndefined()
  expect(parseNotificationEvent({ kind: 'turn-complete', title: '', body: 'y' })).toBeUndefined()
  expect(parseNotificationEvent({ kind: 'turn-complete', title: 'x'.repeat(121), body: 'y' })).toBeUndefined()
  expect(parseNotificationEvent({ kind: 'approval', title: 'x', body: 'y', workspaceId: 1 })).toBeUndefined()
})

it('窗口聚焦、总开关和子开关共同决定是否展示', () => {
  expect(shouldShowNotification(enabled, 'turn-complete', false, true)).toBe(true)
  expect(shouldShowNotification(enabled, 'approval', false, true)).toBe(true)
  expect(shouldShowNotification(enabled, 'turn-complete', true, true)).toBe(false)
  expect(shouldShowNotification(enabled, 'turn-complete', false, false)).toBe(false)
  expect(shouldShowNotification({ ...enabled, enabled: false }, 'turn-complete', false, true)).toBe(false)
  expect(shouldShowNotification({ ...enabled, turnComplete: false }, 'turn-complete', false, true)).toBe(false)
  expect(shouldShowNotification({ ...enabled, approval: false }, 'approval', false, true)).toBe(false)
})

it('状态快照保留偏好并提供支持标志', () => {
  expect(notificationStatus(true, enabled)).toEqual({ supported: true, enabled: true, turnComplete: true, approval: true })
  expect(notificationStatus(false, { enabled: false, turnComplete: false, approval: true })).toEqual({
    supported: false, enabled: false, turnComplete: false, approval: true,
  })
})
