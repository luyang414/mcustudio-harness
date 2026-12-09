import { useEffect, useRef, useState } from 'react'
import { isVendorWorkspaceId, type VendorWorkspaceApi, type VendorWorkspaceReceipt } from '../../../src/vendor-workspace-contract'
import css from './ProjectCreationDialog.module.css'

interface Props {
  readonly api: VendorWorkspaceApi
  readonly onClose: () => void
  readonly onOpen: (receipt: VendorWorkspaceReceipt) => Promise<void>
  readonly onWarning?: ((message: string) => void) | undefined
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export function VendorWorkspaceDialog({ api, onClose, onOpen, onWarning }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const running = useRef(false)
  const [name, setName] = useState('')
  const [vendorId, setVendorId] = useState('')
  const [parentDirectory, setParentDirectory] = useState('')
  const [receipt, setReceipt] = useState<VendorWorkspaceReceipt>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const validId = isVendorWorkspaceId(vendorId)
  const target = parentDirectory === '' || !validId ? ''
    : parentDirectory.replace(/[\\/]+$/u, '') + (parentDirectory.includes('\\') ? '\\' : '/') + vendorId
  const canCreate = target !== '' && name.trim() !== ''

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  async function run(operation: () => Promise<void>): Promise<void> {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError(undefined)
    try { await operation() }
    catch (cause) { setError(message(cause)) }
    finally { setBusy(false); running.current = false }
  }

  async function createAndOpen(): Promise<void> {
    const created = receipt ?? await api.create({ vendorId, name: name.trim(), parentDirectory })
    if (receipt === undefined) {
      setReceipt(created)
      const warning = [created.git.status === 'initialized' ? undefined : created.git.message, created.cleanupWarning, created.guidanceWarning].filter(Boolean).join('。')
      if (warning !== '') onWarning?.(warning)
    }
    try { await onOpen(created) }
    catch (cause) { throw new Error(`厂商仓已创建。打开会话失败：${message(cause)}`, { cause }) }
    onClose()
  }

  return <dialog ref={dialog} className={css.dialog} aria-labelledby="vendor-workspace-title"
    onCancel={event => {
      event.preventDefault()
      if (!running.current) onClose()
    }}>
    <form onSubmit={event => {
      event.preventDefault()
      if (receipt !== undefined || canCreate) void run(createAndOpen)
    }}>
      <header className={css.header}>
        <h2 id="vendor-workspace-title">新建厂商仓</h2>
        <button type="button" className={css.close} disabled={busy} onClick={onClose} aria-label="关闭">×</button>
      </header>
      {receipt === undefined ? <div className={css.sections}>
        <fieldset className={css.section} disabled={busy}>
          <div className={css.grid}>
            <label>厂商显示名<input required maxLength={80} value={name} onChange={event => setName(event.currentTarget.value)} /></label>
            <label>厂商 ID<input required maxLength={48} spellCheck={false} value={vendorId}
              aria-describedby="vendor-workspace-id-hint" onChange={event => setVendorId(event.currentTarget.value)} /></label>
          </div>
          <p className={css.muted} id="vendor-workspace-id-hint">以小写字母开头，可使用小写字母、数字和连字符。</p>
          <div className={css.grid}>
            <label>父目录<div className={css.pathRow}>
              <input readOnly value={parentDirectory} placeholder="选择保存位置" />
              <button type="button" className={css.button} onClick={() => void run(async () => {
                const selected = await api.pickParent()
                if (selected !== null) setParentDirectory(selected)
              })}>选择</button>
            </div></label>
          </div>
        </fieldset>
      </div> : null}
      {target === '' && receipt === undefined ? null : <dl className={css.summary}>
        <dt>目标目录</dt><dd className={css.path}>{receipt?.projectRoot ?? target}</dd>
      </dl>}
      {receipt !== undefined && receipt.git.status !== 'initialized' ? <p role="status">{receipt.git.message}</p> : null}
      {receipt?.cleanupWarning === undefined ? null : <p role="status">{receipt.cleanupWarning}</p>}
      {receipt?.guidanceWarning === undefined ? null : <p role="status">{receipt.guidanceWarning}</p>}
      {error === undefined ? null : <p role="alert">{error}</p>}
      <footer className={css.footer}>
        <button type="button" className={css.button} disabled={busy} onClick={onClose}>{receipt === undefined ? '取消' : '关闭'}</button>
        <button type="submit" className={css.primary} disabled={busy || (receipt === undefined && !canCreate)}>
          {receipt === undefined ? '创建并打开会话' : '重试打开会话'}
        </button>
      </footer>
    </form>
  </dialog>
}
