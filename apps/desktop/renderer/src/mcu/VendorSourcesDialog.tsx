import { useEffect, useRef, useState } from 'react'
import type { VendorCatalogView, VendorSourcesApi, VendorSourceView } from '../../../src/vendor-sources/contract'
import type { VendorIndexEntry } from '../../../src/vendor-sources/index-file'
import css from './ProjectCreationDialog.module.css'

interface Props {
  readonly api: VendorSourcesApi
  readonly onClose: () => void
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function statusLabel(source: VendorSourceView): string {
  if (source.status === 'ok') return `${source.entryCount} 个条目`
  if (source.status === 'disabled') return '已禁用'
  if (source.status === 'loading') return '读取中'
  return source.problem?.message ?? '不可用'
}

export function VendorSourcesDialog({ api, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const running = useRef(false)
  const [sources, setSources] = useState<readonly VendorSourceView[]>([])
  const [suggestions, setSuggestions] = useState<readonly VendorIndexEntry[]>([])
  const [kind, setKind] = useState<'https' | 'directory'>('https')
  const [location, setLocation] = useState('')
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    element?.querySelector<HTMLInputElement>('input')?.focus()
    return () => element?.close()
  }, [])

  useEffect(() => {
    let current = true
    setLoading(true)
    void api.list().then(value => { if (current) setSources(value.sources) })
      .catch(cause => { if (current) setError(message(cause)) })
      .finally(() => { if (current) setLoading(false) })
    void api.suggestions().then(value => { if (current) setSuggestions(value) }).catch(() => undefined)
    return () => { current = false }
  }, [api])

  async function run(operation: () => Promise<VendorCatalogView>): Promise<void> {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError(undefined)
    try {
      const view = await operation()
      setSources(view.sources)
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
      running.current = false
    }
  }

  async function add(): Promise<void> {
    if (location.trim() === '') throw new Error('请选择或填写厂商源地址')
    await run(() => api.add({ kind, location: location.trim(), ...(label.trim() === '' ? {} : { label: label.trim() }) }))
    setLocation('')
    setLabel('')
  }

  return <dialog ref={dialog} className={css.dialog} aria-labelledby="vendor-sources-title"
    onCancel={event => { event.preventDefault(); if (!running.current) onClose() }}>
    <form onSubmit={event => { event.preventDefault(); void add() }}>
      <header className={css.header}>
        <h2 id="vendor-sources-title">厂商源管理</h2>
        <button type="button" className={css.close} disabled={busy} onClick={onClose} aria-label="关闭">×</button>
      </header>
      <div className={css.sections}>
        {suggestions.length === 0 ? null : <section className={css.section}>
          <h3>推荐厂商</h3>
          <div className={css.sourceList}>
            {suggestions.map(suggestion => <div key={suggestion.vendor} className={css.sourceRow}>
              <dl className={css.summary}>
                <dt>{suggestion.name}</dt>
                <dd>{suggestion.repository}</dd>
              </dl>
              <div className={css.actions}>
                <button type="button" className={css.button} disabled={busy}
                  onClick={() => void run(() => api.add({ kind: 'https', location: suggestion.catalog ?? suggestion.repository, label: suggestion.name }))}>添加</button>
              </div>
            </div>)}
          </div>
        </section>}
        <fieldset className={css.section} disabled={busy}>
          <legend className={css.legend}>添加厂商源</legend>
          <div className={css.vendorForm}>
            <label>类型<select value={kind} onChange={event => setKind(event.currentTarget.value as 'https' | 'directory')}>
              <option value="https">HTTPS 厂商仓</option>
              <option value="directory">本地目录</option>
            </select></label>
            <label>{kind === 'https' ? '仓库或目录地址' : '本地打包目录'}
              <div className={css.pathRow}>
                <input value={location} placeholder={kind === 'https' ? 'https://github.com/owner/repo' : 'build/release/<vendor>-studio-assets'}
                  onChange={event => setLocation(event.currentTarget.value)} />
                {kind === 'directory' ? <button type="button" className={css.button} onClick={() => void run(async () => {
                  const selected = await api.pickDirectory()
                  if (selected !== null) setLocation(selected)
                  return api.list()
                })}>选择</button> : null}
              </div>
            </label>
          </div>
          <div className={css.grid}>
            <label>显示名（可选）<input value={label} maxLength={80} onChange={event => setLabel(event.currentTarget.value)} /></label>
          </div>
        </fieldset>
        <section className={css.section}>
          <h3>已添加的厂商源</h3>
          {loading ? <p className={css.muted}>正在读取…</p> : null}
          {!loading && sources.length === 0 ? <p className={css.muted}>还没有厂商源。添加本地打包目录或 HTTPS 厂商仓后会显示在这里。</p> : null}
          <div className={css.sourceList}>
            {sources.map(source => <div key={source.sourceId} className={css.sourceRow}>
              <dl className={css.summary}>
                <dt>{source.label ?? source.vendorName ?? source.vendor ?? source.sourceId}</dt>
                <dd>
                  <span className={`${css.muted} ${css.path}`}>{source.location}</span>
                  <span className={css.muted}> · {statusLabel(source)}</span>
                  {source.problem === undefined ? null : <span role="alert"> · {source.problem.message}</span>}
                </dd>
              </dl>
              <div className={css.actions}>
                <label><input type="checkbox" checked={source.enabled} disabled={busy}
                  onChange={event => void run(() => api.update({ id: source.sourceId, enabled: event.currentTarget.checked }))} /> 启用</label>
                <button type="button" className={css.button} disabled={busy}
                  onClick={() => void run(() => api.refresh())}>刷新</button>
                <button type="button" className={css.button} disabled={busy}
                  onClick={() => void run(() => api.remove(source.sourceId))}>移除</button>
              </div>
            </div>)}
          </div>
        </section>
      </div>
      {error === undefined ? null : <p role="alert">{error}</p>}
      <footer className={css.footer}>
        <button type="button" className={css.button} disabled={busy} onClick={onClose}>关闭</button>
        <button type="submit" className={css.primary} disabled={busy || location.trim() === ''}>添加</button>
      </footer>
    </form>
  </dialog>
}
