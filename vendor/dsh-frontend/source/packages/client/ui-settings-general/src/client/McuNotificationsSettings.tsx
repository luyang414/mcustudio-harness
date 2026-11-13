/**
 * McuStudio 通知设置（ThinkRail Notifications 设置设计参考，Apache-2.0）：
 * 系统通知总开关、轮次完成/权限确认子开关与测试通知。所有通知只在窗口
 * 不在前台时由 Electron Main 展示；renderer 只发送状态事件。
 */
import { useEffect, useState } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import css from './McuSettings.module.css'

interface NotificationPreferences {
  enabled?: boolean
  turnComplete?: boolean
  approval?: boolean
}
interface NotificationStatus {
  supported?: boolean
  enabled?: boolean
  turnComplete?: boolean
  approval?: boolean
}
interface NotificationBridge {
  getPreferences?: () => Promise<{ uiNotifications?: NotificationPreferences }>
  setPreferences?: (patch: unknown) => Promise<boolean>
  notifications?: (request: unknown) => Promise<unknown>
}

const DEFAULT_NOTIFICATIONS = { enabled: true, turnComplete: true, approval: true }

function ToggleRow({ labelText, hint, checked, testId, disabled = false, onChange }: {
  labelText: string
  hint: string
  checked: boolean
  testId: string
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <div className={css.row} data-testid={testId}>
      <div className={css.rowText}>
        <span className={css.title}>{labelText}</span>
        <span className={css.description}>{hint}</span>
      </div>
      <div className={css.control}>
        <Switch checked={checked} label={labelText} disabled={disabled} onChange={onChange} />
      </div>
    </div>
  )
}

export function McuNotificationsSettings() {
  const [preferences, setPreferences] = useState<NotificationPreferences>({})
  const [status, setStatus] = useState<NotificationStatus | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | undefined>(undefined)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const bridge = (): NotificationBridge | undefined => (window as unknown as { localDshHost?: NotificationBridge }).localDshHost

  const load = async (): Promise<void> => {
    const host = bridge()
    try {
      const [next, nextStatus] = await Promise.all([
        host?.getPreferences?.() ?? Promise.resolve({}),
        host?.notifications?.({ op: 'status' }) ?? Promise.resolve(undefined),
      ])
      setPreferences(next.uiNotifications ?? {})
      setStatus((nextStatus as NotificationStatus | undefined) ?? undefined)
      setFailure(undefined)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    }
  }

  useEffect(() => {
    void load()
    const listener = (): void => { void load() }
    window.addEventListener('mcu:preferences-changed', listener)
    return () => { window.removeEventListener('mcu:preferences-changed', listener) }
  }, [])

  const persist = async (patch: NotificationPreferences): Promise<void> => {
    const host = bridge()
    if (host?.setPreferences === undefined) { setFailure('当前未连接本地偏好存储。'); return }
    setBusy(true)
    setFailure(undefined)
    try {
      const ok = await host.setPreferences({ uiNotifications: patch })
      if (!ok) throw new Error('保存失败。')
      setPreferences(current => ({ ...current, ...patch }))
      window.dispatchEvent(new CustomEvent('mcu:preferences-changed'))
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const testNotification = async (): Promise<void> => {
    setBusy(true)
    setFailure(undefined)
    try {
      const result = await bridge()?.notifications?.({ op: 'test' }) as { supported?: boolean; shown?: boolean } | undefined
      if (result?.shown === true) setMessage('测试通知已发送')
      else if (result?.supported === false) setFailure('当前系统不支持原生通知。')
      else setFailure('无法显示测试通知，请检查系统通知设置。')
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const current = { ...DEFAULT_NOTIFICATIONS, ...preferences }
  const supported = status?.supported !== false

  return (
    <div className={css.page} data-testid="mcu-notifications-settings">
      {failure === undefined ? null : <p className={css.error} role="alert">{failure}</p>}
      {message === undefined ? null : <p className={css.notice}>{message}</p>}
      <section className={css.group}>
        <div className={css.heading}>
          <h3 className={css.title}>系统通知</h3>
          <p className={css.description}>窗口不在前台时，在系统通知中心提醒任务结果；点击通知会恢复并聚焦 McuStudio Harness。</p>
        </div>
        <ToggleRow labelText="启用系统通知" hint={supported ? '当前系统支持原生通知。' : '当前系统不支持原生通知，通知不会显示。'}
          testId="mcu-notification-enabled" checked={current.enabled} disabled={busy || !supported}
          onChange={value => { void persist({ enabled: value }) }} />
        <ToggleRow labelText="轮次完成提醒" hint="Agent 回复结束、失败或被取消时提醒一次。" testId="mcu-notification-turn-complete"
          checked={current.turnComplete} disabled={busy || !supported || !current.enabled}
          onChange={value => { void persist({ turnComplete: value }) }} />
        <ToggleRow labelText="权限确认提醒" hint="工具执行等待授权时提醒，方便你及时回到应用确认。" testId="mcu-notification-approval"
          checked={current.approval} disabled={busy || !supported || !current.enabled}
          onChange={value => { void persist({ approval: value }) }} />
        <div className={css.row}>
          <div className={css.rowText}>
            <span className={css.title}>测试通知</span>
            <span className={css.description}>发送一条系统通知，确认当前系统设置是否可用。</span>
          </div>
          <div className={css.control}>
            <Button variant="outline" size="sm" disabled={busy || !supported} onClick={() => { void testNotification() }} data-testid="mcu-notification-test">发送测试通知</Button>
            <span className={css.meta}>{supported ? '原生通知' : '不支持原生通知'}</span>
          </div>
        </div>
      </section>
      <section className={css.group}>
        <div className={css.heading}>
          <h3 className={css.title}>如何开启系统通知</h3>
          <p className={css.description}>如果测试通知没有出现，请检查系统通知权限。</p>
        </div>
        <details className={css.description}>
          <summary className={css.summary}>查看系统设置步骤</summary>
          <ol className={css.steps}>
            <li>Windows：打开「设置 → 系统 → 通知」，找到「McuStudio Harness」并允许通知。</li>
            <li>macOS：打开「系统设置 → 通知 → McuStudio Harness」，允许通知并选择提醒样式。</li>
            <li>如果刚刚修改过系统设置，请重新聚焦本窗口后再测试。</li>
          </ol>
        </details>
      </section>
    </div>
  )
}
