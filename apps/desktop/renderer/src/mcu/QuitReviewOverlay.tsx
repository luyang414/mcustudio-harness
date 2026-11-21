import { useEffect, useRef, useState } from 'react'
import type { BuildRecordView } from '@agent-desktop/desktop-protocol'
import type { QuitReviewAction, QuitReviewView } from '../../../src/quit-review.js'
import css from './WorkspacePanels.module.css'

export function QuitReviewOverlay() {
  const [view, setView] = useState<QuitReviewView | null>(null)
  const modal = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const api = window.mcuDesktop.mcu.quitReview
    let current = true
    let received = false
    const unsubscribe = api.onQuitView(next => {
      received = true
      setView(next)
    })
    void api.quitState().then(next => {
      if (current && !received) setView(next)
    }).catch(() => { /* A window closing during startup has no review to display. */ })
    return () => {
      current = false
      unsubscribe()
    }
  }, [])

  const open = view !== null
  useEffect(() => {
    const dialog = modal.current
    if (open && dialog !== null && !dialog.open) {
      dialog.showModal()
      dialog.querySelector<HTMLElement>('h2')?.focus()
    } else if (!open && dialog?.open) {
      dialog.close()
    }
  }, [open])

  return (
    <dialog ref={modal} aria-label="退出核对" className={css.quitModal} onCancel={event => event.preventDefault()}>
      {view === null ? null : <QuitReviewContent key={view.id} view={view} />}
    </dialog>
  )
}

const statusLabel: Record<string, string> = {
  waiting: '等待',
  awaiting_confirmation: '待确认',
  running: '运行中',
  stopping: '停止中',
  result_unknown: '构建结果未知',
  awaiting_approval: '待确认',
}

function QuitReviewContent({ view }: { view: QuitReviewView }) {
  const [selection, setSelection] = useState<string>()
  const [record, setRecord] = useState<BuildRecordView>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const backFocus = useRef<HTMLButtonElement | null>(null)
  const title = useRef<HTMLHeadingElement | null>(null)
  const checkTitle = useRef<HTMLHeadingElement | null>(null)
  const phase = view.phase
  const api = window.mcuDesktop.mcu.quitReview

  useEffect(() => {
    checkTitle.current?.focus()
  }, [phase])

  useEffect(() => {
    if (selection === undefined) return
    title.current?.focus()
    let current = true
    void api.quitRecord(view.id, selection).then(value => {
      if (current) setRecord(value)
    }, (cause: unknown) => {
      if (current) setError(cause instanceof Error ? cause.message : '读取操作记录失败')
    })
    return () => { current = false }
  }, [api, selection, view.id])

  async function act(action: QuitReviewAction): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      await api.quitAction(view.id, action)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '退出核对失败')
    } finally {
      setBusy(false)
    }
  }

  function back(): void {
    setSelection(undefined)
    setRecord(undefined)
    setError(undefined)
    requestAnimationFrame(() => {
      if (backFocus.current?.isConnected === true) backFocus.current.focus()
      else checkTitle.current?.focus()
    })
  }

  return (
    <section className={css.card} aria-label="退出核对" data-quit-review={phase}>
      <div hidden={selection !== undefined}>
        <h2 ref={checkTitle} tabIndex={-1}>退出核对</h2>
        {phase === 'confirm' ? <p>有操作尚未确认结束。可返回等待，或停止操作后退出。</p> : null}
        {phase === 'checking' ? <p role="status">正在核对操作和资源释放状态…</p> : null}
        {phase === 'blocked' ? <p>资源释放待核对。</p> : null}
        {phase === 'ready' ? <p>已核实构建资源释放，可以继续退出。</p> : null}
        {view.snapshot.known ? null : <p>未能取得完整的操作清单。</p>}
        {view.detail ? <p style={{ whiteSpace: 'pre-line' }}>{view.detail}</p> : null}
        <ul>
          {view.snapshot.items.map(item => (
            <li key={item.operationId} className={css.recentRow}>
              <div><strong>{item.kind === 'build' ? '构建' : item.kind === 'approval' ? '待确认动作' : 'Agent 轮次'} · {item.operationId}</strong>
                <p>{item.projectRoot} · {phase === 'confirm' ? (statusLabel[item.phase] ?? item.phase) : '查看原记录核对结论'}</p>
              </div>
              {item.kind === 'build' && phase !== 'checking' ? (
                <button type="button" onClick={event => {
                  backFocus.current = event.currentTarget
                  setError(undefined)
                  setSelection(item.operationId)
                }}>查看原操作</button>
              ) : null}
            </li>
          ))}
        </ul>
        <div className={css.actions}>
          {phase === 'checking' ? null : <button type="button" disabled={busy} onClick={() => void act('return')}>
            {phase === 'confirm' ? '返回等待' : '返回任务'}
          </button>}
          {phase === 'confirm' ? <button type="button" disabled={busy} onClick={() => void act('stop')}>停止操作后退出</button> : null}
          {phase === 'blocked' ? <button type="button" disabled={busy} onClick={() => void act('recheck')}>重新核对</button> : null}
          {phase === 'ready' ? <button type="button" disabled={busy} onClick={() => void act('continue')}>继续退出</button> : null}
        </div>
      </div>
      {selection === undefined ? null : (
        <div>
          <h2 ref={title} tabIndex={-1}>原构建操作</h2>
          <button type="button" onClick={back}>返回退出核对</button>
          {record === undefined ? (error === undefined ? <p role="status">读取构建记录…</p> : null) : (
            <>
              <dl className={css.definition}>
                <dt>操作编号</dt><dd>{record.operationId}</dd>
                <dt>发起会话</dt><dd>{record.sessionId}</dd>
                <dt>构建配置</dt><dd>{record.configLabel}</dd>
                <dt>构建结论</dt><dd>{record.outcomeLabel ?? record.lifecycleLabel}</dd>
                <dt>资源释放</dt><dd>{record.release.evidence ?? record.release.state}</dd>
                <dt>本次 HEX</dt><dd>{record.hexAvailable ? '已确认产物' : '暂无已确认产物'}</dd>
              </dl>
              {record.canRecheckRelease && phase === 'blocked'
                ? <button type="button" disabled={busy} onClick={() => void act('recheck')}>重新核对</button> : null}
              <h3>构建日志</h3>
              <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '22rem', overflow: 'auto' }}>
                {record.logs.length === 0 ? '暂无日志' : record.logs.map(line => line.text).join('')}
              </pre>
            </>
          )}
        </div>
      )}
      {error === undefined ? null : <p role="alert">{error}</p>}
    </section>
  )
}
