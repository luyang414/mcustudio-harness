import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '../ui'
import styles from './ProjectWorkspaceView.module.css'
import menuStyles from './SessionDeleteAction.module.css'

interface PendingSessionDelete {
  readonly sessionId: string
  readonly displayTitle: string
}

type DesktopSessionHost = {
  deleteSession?(sessionId: string): Promise<boolean>
}

const desktopHost = (): DesktopSessionHost | undefined =>
  (window as unknown as { localDshHost?: DesktopSessionHost }).localDshHost

let pendingDelete: PendingSessionDelete | undefined
const listeners = new Set<() => void>()

function publish(next: PendingSessionDelete | undefined): void {
  pendingDelete = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function snapshot(): PendingSessionDelete | undefined {
  return pendingDelete
}

/** The menu row closes the shared popup, then the frame-wide dialog owns the confirmation. */
export interface SessionDeleteMenuItemProps {
  readonly sessionId: string
  readonly displayTitle: string
  readonly t: (key: string, params?: Record<string, string>) => string
  readonly useMenuOpenState: () => readonly [boolean, (open: boolean) => void]
}

export function SessionDeleteMenuItem({ sessionId, displayTitle, t, useMenuOpenState }: SessionDeleteMenuItemProps) {
  const [, setMenuOpen] = useMenuOpenState()
  return <button type="button" role="menuitem" className={menuStyles.menuItem} onClick={() => {
    setMenuOpen(false)
    publish({ sessionId, displayTitle })
  }}>
    <span className={menuStyles.itemIcon}>
      <svg width="14" height="14" aria-hidden="true"><use href="#dsw-icon-trash-outline-regular" /></svg>
    </span>
    <span className={menuStyles.itemLabel}>{t('delete.session')}</span>
  </button>
}

/** `shell.overlay` entry; survives the menu unmount and asks Main to delete exactly once. */
export function SessionDeleteDialog({ t }: { t: (key: string, params?: Record<string, string>) => string }) {
  const pending = useSyncExternalStore(subscribe, snapshot, snapshot)
  return pending === undefined ? null : <SessionDeleteForm key={pending.sessionId} pending={pending} t={t} />
}

function SessionDeleteForm({ pending, t }: {
  pending: PendingSessionDelete
  t: (key: string, params?: Record<string, string>) => string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  useLayoutEffect(() => {
    const element = dialog.current
    if (element === null) return
    element.showModal()
    return () => element.close()
  }, [])

  const close = (): void => {
    if (!busy) publish(undefined)
  }

  async function confirm(): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      const host = desktopHost()
      if (host?.deleteSession === undefined) throw new Error('当前桌面版本不支持删除会话。')
      if (!await host.deleteSession(pending.sessionId)) {
        throw new Error('无法删除该会话。请先切换到它所在的工作区，并保留至少一个会话。')
      }
      publish(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法删除该会话。')
      setBusy(false)
    }
  }

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={title} onCancel={event => {
    event.preventDefault()
    close()
  }}>
    <h2 id={title}>{t('delete.session')}</h2>
    <p className={styles.note}>{t('delete.session.desc', { name: pending.displayTitle || pending.sessionId })}</p>
    {error === undefined ? null : <p className={styles.error} role="alert">{error}</p>}
    <div className={styles.actions}>
      <Button variant="danger" disabled={busy} onClick={() => void confirm()}>{t('delete.session')}</Button>
      <Button disabled={busy} onClick={close}>{t('cancel')}</Button>
    </div>
  </dialog>
}
