/**
 * Providers settings section (McuStudio local). Lists Pi providers, lets the
 * user set an API key for one, and manages custom OpenAI-compatible servers.
 * Data comes from the local DSH transport through the generic /api RPC channel
 * (`providers/call`), not a generated Remote: the Host is the Pi agent host.
 */
import { useCallback, useEffect, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ProvidersKey } from './locales.ts'

export interface ProviderRowView {
  id: string
  name: string
  configured: boolean
  kind?: string
  detail?: string
  canApiKey?: boolean
  canLogout?: boolean
  modelCount?: number
}
export interface ProviderStatusReportView {
  providers: ProviderRowView[]
  modelsPath: string
  authPath: string
}
export interface EndpointModelView {
  id: string
  name?: string
  contextWindow?: number | null
  reasoning?: boolean
  vision?: boolean
}
export interface EndpointView {
  id: string
  name: string
  baseUrl: string
  models: readonly EndpointModelView[]
  hasKey: boolean
}
export type ProviderRequestView =
  | { op: 'status' }
  | { op: 'setApiKey'; providerId: string; apiKey: string }
  | { op: 'clearCredential'; providerId: string }
  | { op: 'listEndpoints' }
  | { op: 'saveEndpoint'; endpoint: { id?: string; name: string; baseUrl: string; apiKey?: string; models: readonly EndpointModelView[] } }
  | { op: 'removeEndpoint'; id: string }
  | { op: 'probeEndpoint'; baseUrl: string; apiKey?: string }
  | { op: 'refreshModelCatalog'; providerId?: string }

export interface ProvidersInjected {
  /** Raw generic RPC call to the local transport: providers/call → { args: request }. */
  call(request: ProviderRequestView): Promise<unknown>
  t: (key: ProvidersKey, params?: Record<string, string | number>) => string
}

type ProvidersProps = PropsRuntime<'settings.section'> & PropsLocale<'settings.providers'> & ProvidersInjected

const styles = {
  section: { display: 'flex', flexDirection: 'column', gap: '20px', fontSize: '13px', color: 'var(--dsh-text-default, #1f2328)' } as const,
  groupTitle: { fontWeight: 600, marginBottom: '6px' } as const,
  row: { display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 0', borderBottom: '1px solid var(--dsh-border-muted, #eee)' } as const,
  grow: { flex: 1, minWidth: 0 } as const,
  muted: { color: 'var(--dsh-text-muted, #6b7280)', fontSize: '12px' } as const,
  btn: { border: '1px solid #d0d7de', background: '#fff', borderRadius: '6px', padding: '4px 10px', cursor: 'pointer', fontSize: '13px' } as const,
  danger: { borderColor: '#f0b4b4', color: '#b42318' } as const,
  input: { border: '1px solid #d0d7de', borderRadius: '6px', padding: '6px 8px', fontSize: '13px', width: '100%', boxSizing: 'border-box' } as const,
  field: { display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '10px' } as const,
  card: { border: '1px solid #d0d7de', borderRadius: '8px', padding: '14px', marginTop: '8px' } as const,
  err: { color: '#b42318', fontSize: '12px' } as const,
  ok: { color: '#116329', fontSize: '12px' } as const,
}

function fmt(tpl: string, params?: Record<string, string | number>): string {
  if (params === undefined) return tpl
  return tpl.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? `{${k}}`))
}

export function ProvidersSection(props: ProvidersProps) {
  const { call } = props
  const t = (key: ProvidersKey, params?: Record<string, string | number>) => fmt(String(props.t(key)), params)
  const [status, setStatus] = useState<ProviderStatusReportView | undefined>(undefined)
  const [endpoints, setEndpoints] = useState<readonly EndpointView[]>([])
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | undefined>(undefined)
  const [keyFor, setKeyFor] = useState<string | undefined>(undefined)
  const [keyValue, setKeyValue] = useState('')
  const [editing, setEditing] = useState<EndpointDraft | undefined>(undefined)

  const load = useCallback(async () => {
    setFailed(false)
    try {
      const s = await call({ op: 'status' }) as { op: 'status'; status: ProviderStatusReportView }
      setStatus(s.status)
      const e = await call({ op: 'listEndpoints' }) as { endpoints: EndpointView[] }
      setEndpoints(e.endpoints)
    } catch {
      setFailed(true)
    }
  }, [call])

  useEffect(() => { void load() }, [load])

  const run = async (fn: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    try { await fn() } finally { setBusy(false) }
  }

  const saveKey = (providerId: string) => run(async () => {
    const res = await call({ op: 'setApiKey', providerId, apiKey: keyValue }) as { ok: boolean }
    if (res.ok) { setKeyFor(undefined); setKeyValue(''); setNotice({ tone: 'ok', text: t('keySaved') }); await load() }
    else setNotice({ tone: 'err', text: t('keyFailed') })
  })

  const signOut = (providerId: string) => run(async () => {
    const res = await call({ op: 'clearCredential', providerId }) as { ok: boolean }
    setNotice(res.ok ? { tone: 'ok', text: t('signedOut') } : { tone: 'err', text: t('signOutFailed') })
    await load()
  })

  const saveEndpoint = (draft: EndpointDraft) => run(async () => {
    try {
      await call({ op: 'saveEndpoint', endpoint: {
        ...(draft.id === undefined ? {} : { id: draft.id }),
        name: draft.name, baseUrl: draft.baseUrl,
        ...(draft.apiKey.trim() === '' ? {} : { apiKey: draft.apiKey.trim() }),
        models: draft.models,
      } })
      setEditing(undefined)
      await load()
    } catch { setNotice({ tone: 'err', text: t('saveFailed') }) }
  })

  const removeEndpoint = (id: string) => run(async () => {
    try { await call({ op: 'removeEndpoint', id }); await load() }
    catch { setNotice({ tone: 'err', text: t('removeFailed') }) }
  })

  const probe = (draft: EndpointDraft, onUpdate: (next: EndpointDraft) => void) => run(async () => {
    try {
      const res = await call({ op: 'probeEndpoint', baseUrl: draft.baseUrl, ...(draft.apiKey.trim() === '' ? {} : { apiKey: draft.apiKey.trim() }) }) as { result: { models: EndpointModelView[] } }
      onUpdate({ ...draft, models: res.result.models })
      setNotice({ tone: 'ok', text: t('found', { count: res.result.models.length }) })
    } catch { setNotice({ tone: 'err', text: t('probeFailed') }) }
  })

  if (failed && status === undefined) {
    return <div style={styles.section}>
      <p style={styles.muted}>{t('loadFailed')}</p>
      <button type="button" style={styles.btn} onClick={() => void load()}>{t('retry')}</button>
    </div>
  }

  const providers = status?.providers ?? []
  const connected = providers.filter((p) => p.configured)
  const available = providers.filter((p) => !p.configured)

  return <div style={styles.section}>
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
      <p style={{ ...styles.muted, flex: 1 }}>{t('intro')}</p>
      <button type="button" style={styles.btn} disabled={busy} onClick={() => void load()}>{t('refresh')}</button>
    </div>
    {notice === undefined ? null : <p style={notice.tone === 'ok' ? styles.ok : styles.err}>{notice.text}</p>}

    <section>
      <div style={styles.groupTitle}>{t('connected')}</div>
      {connected.length === 0 ? <p style={styles.muted}>{t('loading')}</p> : null}
      {connected.map((p) => <div key={p.id} style={styles.row}>
        <span style={styles.grow}>{p.name} <span style={styles.muted}>{p.kind ?? ''}{p.modelCount === undefined ? '' : ` · ${p.modelCount}`}</span></span>
        {p.canLogout === true ? <button type="button" style={styles.btn} disabled={busy} onClick={() => void signOut(p.id)}>{t('signOut')}</button> : null}
      </div>)}
    </section>

    <section>
      <div style={styles.groupTitle}>{t('available')}</div>
      {available.length === 0 ? <p style={styles.muted}>—</p> : null}
      {available.map((p) => <div key={p.id} style={styles.row}>
        <span style={styles.grow}>{p.name}</span>
        {p.canApiKey === true ? (keyFor === p.id
          ? <span style={{ display: 'flex', gap: '6px' }}>
            <input type="password" style={{ ...styles.input, width: '220px' }} value={keyValue} placeholder={t('apiKey')} onChange={(e) => setKeyValue(e.currentTarget.value)} />
            <button type="button" style={styles.btn} disabled={busy || keyValue.trim() === ''} onClick={() => void saveKey(p.id)}>{t('save')}</button>
            <button type="button" style={styles.btn} onClick={() => { setKeyFor(undefined); setKeyValue('') }}>{t('cancel')}</button>
          </span>
          : <button type="button" style={styles.btn} onClick={() => { setKeyFor(p.id); setKeyValue('') }}>{t('setKey')}</button>)
          : null}
      </div>)}
    </section>

    <section>
      <div style={styles.groupTitle}>{t('customServers')}</div>
      <p style={styles.muted}>{t('customServersHint')}</p>
      {endpoints.map((e) => <div key={e.id} style={styles.row}>
        <span style={styles.grow}>{e.name} <span style={styles.muted}>{e.baseUrl} · {e.models.length}</span></span>
        <span style={styles.muted}>{e.hasKey ? t('hasKey') : t('noKey')}</span>
        <button type="button" style={styles.btn} onClick={() => setEditing({ id: e.id, name: e.name, baseUrl: e.baseUrl, apiKey: '', models: e.models })}>{t('edit')}</button>
        <button type="button" style={{ ...styles.btn, ...styles.danger }} disabled={busy} onClick={() => void removeEndpoint(e.id)}>{t('remove')}</button>
      </div>)}
      {editing === undefined
        ? <button type="button" style={{ ...styles.btn, marginTop: '8px' }} onClick={() => setEditing({ name: '', baseUrl: '', apiKey: '', models: [] })}>{t('addServer')}</button>
        : <EndpointEditor draft={editing} busy={busy} t={t} onChange={setEditing}
            onProbe={() => probe(editing, setEditing)} onSave={() => void saveEndpoint(editing)} onCancel={() => setEditing(undefined)} />}
      {status === undefined ? null : <p style={{ ...styles.muted, marginTop: '10px' }}>{t('paths', { modelsPath: status.modelsPath })}</p>}
    </section>
  </div>
}

interface EndpointDraft {
  id?: string
  name: string
  baseUrl: string
  apiKey: string
  models: readonly EndpointModelView[]
}

function EndpointEditor(props: {
  draft: EndpointDraft
  busy: boolean
  t: (key: ProvidersKey, params?: Record<string, string | number>) => string
  onChange: (next: EndpointDraft) => void
  onProbe: () => Promise<void> | void
  onSave: () => void
  onCancel: () => void
}) {
  const { draft, t } = props
  return <div style={styles.card}>
    <div style={styles.field}>
      <label>{t('name')}</label>
      <input style={styles.input} value={draft.name} onChange={(e) => props.onChange({ ...draft, name: e.currentTarget.value })} />
    </div>
    <div style={styles.field}>
      <label>{t('url')}</label>
      <input style={styles.input} value={draft.baseUrl} placeholder="http://localhost:11434/v1" onChange={(e) => props.onChange({ ...draft, baseUrl: e.currentTarget.value })} />
    </div>
    <div style={styles.field}>
      <label>{t('apiKey')}</label>
      <input type="password" style={styles.input} value={draft.apiKey} placeholder={t('apiKeySaved')} onChange={(e) => props.onChange({ ...draft, apiKey: e.currentTarget.value })} />
    </div>
    <div style={styles.field}>
      <label>{t('models')}</label>
      {draft.models.length === 0 ? <p style={styles.muted}>{t('noModels')}</p>
        : <ul style={{ margin: 0, paddingLeft: '18px' }}>{draft.models.map((m) => <li key={m.id}>{m.id}</li>)}</ul>}
    </div>
    <div style={{ display: 'flex', gap: '8px' }}>
      <button type="button" style={styles.btn} disabled={props.busy || draft.baseUrl.trim() === ''} onClick={() => void props.onProbe()}>{t('detect')}</button>
      <button type="button" style={styles.btn} disabled={props.busy || draft.name.trim() === '' || draft.baseUrl.trim() === ''} onClick={props.onSave}>{t('save')}</button>
      <button type="button" style={styles.btn} onClick={props.onCancel}>{t('cancel')}</button>
    </div>
  </div>
}
