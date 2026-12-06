import type { DesktopView } from '@mcustudio/desktop-protocol'

export function createSessionNotices(document: Document) {
  let sessionNoticeKey: string | undefined
  let dismissedPermissionNoticeKey: string | undefined
  let dismissedSnapshotNoticeKey: string | undefined
  let sessionNoticeElement: HTMLElement | undefined

  return function updateSessionNotices(view: DesktopView): void {
    const coding = view.snapshot?.coding
    const hostInstanceId = view.hostInstanceId
    if (view.connection !== 'connected' || coding === undefined || hostInstanceId === undefined) {
      sessionNoticeElement?.remove()
      sessionNoticeElement = undefined
      sessionNoticeKey = undefined
      return
    }
    const scope = [hostInstanceId, coding.workspaceId, coding.sessionId]
    const permissionKey = JSON.stringify([...scope, coding.permissionNotice])
    const snapshotKey = JSON.stringify([...scope, coding.turnChangesMarkerFailed])
    const permission = permissionKey === dismissedPermissionNoticeKey ? undefined : coding.permissionNotice
    const snapshotFailed = coding.turnChangesMarkerFailed !== undefined && snapshotKey !== dismissedSnapshotNoticeKey
    const key = JSON.stringify([permission === undefined ? null : permissionKey, snapshotFailed ? snapshotKey : null])
    if (key === sessionNoticeKey) return
    sessionNoticeKey = key
    sessionNoticeElement?.remove()
    sessionNoticeElement = undefined
    if (permission === undefined && !snapshotFailed) return

    const notice = document.createElement('section')
    if (permission !== undefined) notice.dataset.permissionMigrationNotice = ''
    if (snapshotFailed) notice.dataset.turnChangesNotice = ''
    notice.setAttribute('role', 'status')
    notice.setAttribute('aria-live', 'polite')
    notice.style.cssText = 'position:fixed;z-index:10000;top:12px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:16px;max-width:calc(100vw - 24px);padding:12px 14px;background:var(--mcu-warning-soft, transparent);color:var(--mcu-ink, CanvasText);border:1px solid var(--mcu-warning, currentColor);border-left:4px solid var(--mcu-warning, currentColor);border-radius:var(--mcu-radius-sm, 8px);box-shadow:var(--mcu-shadow, 0 4px 16px rgba(0,0,0,.13));font-size:var(--mcu-font-secondary, 13px);line-height:1.45;font-family:var(--dsh-font-family-text-default, system-ui, sans-serif)'
    const message = document.createElement('span')
    message.textContent = [permission, snapshotFailed ? '当前会话有一轮改动快照保存失败，重开后无法查看该快照。' : undefined]
      .filter(text => text !== undefined).join(' ')
    const close = document.createElement('button')
    close.type = 'button'
    close.setAttribute('aria-label', snapshotFailed ? '关闭会话提示' : '关闭权限迁移提示')
    close.textContent = '关闭'
    close.style.cssText = 'flex:none;border:0;background:transparent;color:inherit;padding:4px 6px;cursor:pointer;font:inherit'
    close.addEventListener('click', () => {
      if (permission !== undefined) dismissedPermissionNoticeKey = permissionKey
      if (snapshotFailed) dismissedSnapshotNoticeKey = snapshotKey
      notice.remove()
      sessionNoticeElement = undefined
    })
    notice.append(message, close)
    document.body.append(notice)
    sessionNoticeElement = notice
  }
}
