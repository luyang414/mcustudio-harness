/**
 * Providers settings section (McuStudio local). Lists Pi providers, lets the
 * user set an API key for one, and manages custom OpenAI-compatible servers.
 * Data comes from the local DSH transport through the generic /api RPC channel
 * (`providers/call`), not a generated Remote: the Host is the Pi agent host.
 */
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ProvidersKey } from './locales.ts'
import css from './ProvidersSection.module.css'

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
  maxTokens?: number | null
  reasoning?: boolean
  reasoningEfforts?: readonly string[]
  vision?: boolean
}
export interface EndpointView {
  id: string
  name: string
  baseUrl: string
  models: readonly EndpointModelView[]
  hasKey: boolean
}
/** 自定义服务器的一键预设：只填 name + baseUrl，模型仍由「探测模型」从端点实时拉取。 */
export interface EndpointPreset {
  id: string
  labelKey: ProvidersKey
  name: string
  baseUrl: string
}
export const ENDPOINT_PRESETS: readonly EndpointPreset[] = [
  { id: 'magpie', labelKey: 'presetMagpie', name: 'Magpie', baseUrl: 'http://127.0.0.1:3425/v1' },
]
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

function fmt(tpl: string, params?: Record<string, string | number>): string {
  if (params === undefined) return tpl
  return tpl.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? `{${k}}`))
}

function formatTokens(n: number): string {
  return n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : n >= 1_000 ? `${Math.round(n / 1_000)}K` : String(n)
}

/** 模型列表里的元数据后缀：上下文 / 输出上限 / 推理档位 / 视觉。 */
function modelMetaLabel(model: EndpointModelView, t: (key: ProvidersKey) => string): string {
  const parts: string[] = []
  if (typeof model.contextWindow === 'number' && model.contextWindow > 0) parts.push(formatTokens(model.contextWindow))
  if (typeof model.maxTokens === 'number' && model.maxTokens > 0) parts.push(`${t('outputLabel')} ${formatTokens(model.maxTokens)}`)
  if (model.reasoningEfforts !== undefined && model.reasoningEfforts.length > 0) parts.push(model.reasoningEfforts.join(' / '))
  if (model.vision === true) parts.push(t('visionLabel'))
  return parts.length === 0 ? '' : ` · ${parts.join(' · ')}`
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

  const applyPreset = (preset: EndpointPreset) => {
    const draft: EndpointDraft = { name: preset.name, baseUrl: preset.baseUrl, apiKey: '', models: [] }
    setEditing(draft)
    void probe(draft, setEditing)
  }

  if (failed && status === undefined) {
    return <div className={css.page}>
      <p className={css.muted}>{t('loadFailed')}</p>
      <Button variant="outline" size="sm" onClick={() => void load()}>{t('retry')}</Button>
    </div>
  }

  const providers = status?.providers ?? []
  const connected = providers.filter((p) => p.configured)
  const available = providers.filter((p) => !p.configured)

  return <div className={css.page}>
    <div className={css.headingRow}>
      <div className={css.heading}>
        <h3 className={css.title}>{t('title')}</h3>
        <p className={css.description}>{t('intro')}</p>
      </div>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void load()}>{t('refresh')}</Button>
    </div>
    {notice === undefined ? null : <p className={notice.tone === 'ok' ? css.ok : css.error}>{notice.text}</p>}

    <section className={css.group}>
      <div className={css.groupTitle}>{t('connected')}</div>
      {connected.length === 0 ? <p className={css.muted}>{t('loading')}</p> : null}
      {connected.map((p) => <div key={p.id} className={css.row}>
        <span className={css.grow}>{p.name} <span className={css.muted}>{p.kind ?? ''}{p.modelCount === undefined ? '' : ` · ${p.modelCount}`}</span></span>
        {p.canLogout === true ? <Button variant="outline" size="sm" disabled={busy} onClick={() => void signOut(p.id)}>{t('signOut')}</Button> : null}
      </div>)}
    </section>

    <section className={css.group}>
      <div className={css.groupTitle}>{t('available')}</div>
      {available.length === 0 ? <p className={css.muted}>—</p> : null}
      {available.map((p) => <div key={p.id} className={css.row}>
        <span className={css.grow}>{p.name}</span>
        {p.canApiKey === true ? (keyFor === p.id
          ? <span className={css.actions}>
            <input type="password" className={`${css.input} ${css.keyInput}`} value={keyValue} placeholder={t('apiKey')} onChange={(e) => setKeyValue(e.currentTarget.value)} />
            <Button variant="outline" size="sm" disabled={busy || keyValue.trim() === ''} onClick={() => void saveKey(p.id)}>{t('save')}</Button>
            <Button variant="outline" size="sm" onClick={() => { setKeyFor(undefined); setKeyValue('') }}>{t('cancel')}</Button>
          </span>
          : <Button variant="outline" size="sm" onClick={() => { setKeyFor(p.id); setKeyValue('') }}>{t('setKey')}</Button>)
          : null}
      </div>)}
    </section>

    <section className={css.group}>
      <div className={css.groupTitle}>{t('customServers')}</div>
      <p className={css.groupHint}>{t('customServersHint')}</p>
      {endpoints.map((e) => <div key={e.id} className={css.row}>
        <span className={css.grow}>{e.name} <span className={css.muted}>{e.baseUrl} · {e.models.length}</span></span>
        <span className={css.muted}>{e.hasKey ? t('hasKey') : t('noKey')}</span>
        <Button variant="outline" size="sm" onClick={() => setEditing({ id: e.id, name: e.name, baseUrl: e.baseUrl, apiKey: '', models: e.models })}>{t('edit')}</Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void removeEndpoint(e.id)}>{t('remove')}</Button>
      </div>)}
      {editing === undefined
        ? <div className={css.actions}>
          {ENDPOINT_PRESETS.map((preset) => (
            <Button key={preset.id} variant="outline" size="sm" disabled={busy}
              onClick={() => applyPreset(preset)}>{t('usePreset', { name: t(preset.labelKey) })}</Button>
          ))}
          <Button variant="outline" size="sm" onClick={() => setEditing({ name: '', baseUrl: '', apiKey: '', models: [] })}>{t('addServer')}</Button>
        </div>
        : <EndpointEditor draft={editing} busy={busy} t={t} onChange={setEditing}
            onProbe={() => probe(editing, setEditing)} onSave={() => void saveEndpoint(editing)} onCancel={() => setEditing(undefined)} />}
      {status === undefined ? null : <p className={css.muted}>{t('paths', { modelsPath: status.modelsPath })}</p>}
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
  return <div className={css.card}>
    <div className={css.field}>
      <label className={css.label}>{t('name')}</label>
      <input className={css.input} value={draft.name} onChange={(e) => props.onChange({ ...draft, name: e.currentTarget.value })} />
    </div>
    <div className={css.field}>
      <label className={css.label}>{t('url')}</label>
      <input className={css.input} value={draft.baseUrl} placeholder="http://localhost:11434/v1" onChange={(e) => props.onChange({ ...draft, baseUrl: e.currentTarget.value })} />
    </div>
    <div className={css.field}>
      <label className={css.label}>{t('apiKey')}</label>
      <input type="password" className={css.input} value={draft.apiKey} placeholder={t('apiKeySaved')} onChange={(e) => props.onChange({ ...draft, apiKey: e.currentTarget.value })} />
    </div>
    <div className={css.field}>
      <label className={css.label}>{t('models')}</label>
      {draft.models.length === 0 ? <p className={css.muted}>{t('noModels')}</p>
        : <ul className={css.modelList}>{draft.models.map((m) => <li key={m.id}>{m.id}{modelMetaLabel(m, t)}</li>)}</ul>}
    </div>
    <div className={css.actions}>
      <Button variant="outline" size="sm" disabled={props.busy || draft.baseUrl.trim() === ''} onClick={() => void props.onProbe()}>{t('detect')}</Button>
      <Button variant="primary" size="sm" disabled={props.busy || draft.name.trim() === '' || draft.baseUrl.trim() === ''} onClick={props.onSave}>{t('save')}</Button>
      <Button variant="outline" size="sm" onClick={props.onCancel}>{t('cancel')}</Button>
    </div>
  </div>
}
