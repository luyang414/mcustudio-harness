import { useState } from 'react'
import type { CodingQueueRecovery } from '@agent-desktop/desktop-protocol'
import { copyQueueRecoveryOriginal, queueRecoveryPanelView } from './queue-recovery.ts'
import css from './QueueRecoveryPanel.module.css'

export function QueueRecoveryPanel({ recovery, onAcknowledge }: {
  recovery: CodingQueueRecovery
  onAcknowledge: () => Promise<void>
}) {
  const view = queueRecoveryPanelView(recovery)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const [copied, setCopied] = useState(false)
  const copyOriginal = async (): Promise<void> => {
    try {
      const host = (window as unknown as { localDshHost?: { writeClipboard?(text: string): Promise<boolean> } }).localDshHost
      await copyQueueRecoveryOriginal(host, recovery)
      setCopied(true)
      setFailure(undefined)
    } catch {
      setFailure('无法访问剪贴板。')
    }
  }
  const acknowledge = async (): Promise<void> => {
    setBusy(true)
    setFailure(undefined)
    try { await onAcknowledge() }
    catch (error) { setFailure(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  return (
    <section className={css.recovery} aria-label="队列恢复记录" data-queue-recovery="">
      <div className={css.heading}>
        <span>队列恢复记录</span>
        <span>{view.heading}</span>
      </div>
      <p>{view.deliveryNotice}</p>
      <ul className={css.entries}>
        {view.entries.map(row => {
          return (
            <li key={row.id} className={css.entry}>
              <header><strong>{row.label}</strong><span>{row.lane === 'steer' ? '插话' : '后续消息'}</span></header>
              {row.originalText === undefined ? null : <div><small>原文</small><pre>{row.originalText}</pre></div>}
              <div><small>恢复目标文本</small><pre>{row.attemptedText}</pre></div>
              {row.status === 'restored' ? <small>已存在于队列；不能证明已送达。</small> : null}
              {row.status === 'delivery-unknown' ? <small>Host 无法确认此项是否已进入队列或送达。</small> : null}
              {row.status === 'not-restored' ? <small>此项未能确认恢复。</small> : null}
            </li>
          )
        })}
      </ul>
      {view.originalNotInTargets.map(item => (
        <div key={item.id}><strong>原队列消息（未列入恢复目标）</strong><pre>{item.text}</pre></div>
      ))}
      {failure === undefined ? null : <p className={css.failure} role="alert">{failure}</p>}
      <div className={css.actions}>
        <button type="button" onClick={() => { void copyOriginal() }}>{copied ? '已复制原文' : '复制原文'}</button>
        {view.canAcknowledge
          ? <button type="button" disabled={busy} onClick={() => { void acknowledge() }}>{busy ? '正在确认…' : '确认已查看并解锁队列编辑'}</button>
          : null}
      </div>
    </section>
  )
}
