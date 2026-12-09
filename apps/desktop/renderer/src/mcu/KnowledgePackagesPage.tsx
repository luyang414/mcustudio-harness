import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { KnowledgeSkillInstallPreview, KnowledgeSkillsView } from '../../../src/knowledge-skills-contract'
import { MISSING_STUDIO_ASSET_CATALOG, mergeStudioAssetRows, type ProjectCreationApi, type ProjectCreationReceipt,
  type StudioAssetLocalState, type StudioAssetRow } from '../../../src/project-creation-ui'
import type { VendorCatalogView } from '../../../src/vendor-sources/contract'
import { KnowledgeInstallDialog } from './KnowledgeInstallDialog'
import type { VendorWorkspaceReceipt } from '../../../src/vendor-workspace-contract'
import { VendorWorkspaceDialog } from './VendorWorkspaceDialog'
import { VendorSourcesDialog } from './VendorSourcesDialog'
import { refreshProjectKnowledgeLibrary } from './project-store'
import {
  ProjectCreationDialog,
  canUseKnowledgeForCreation,
  canCreateFromKnowledge,
  studioAssetParts,
  studioAssetTitle,
  studioVendorName,
  visibleStudioAssets,
  type CreationPrefill,
} from './ProjectCreationDialog'
import css from './KnowledgePackagesPage.module.css'

export const KNOWLEDGE_PACKAGES_PANEL = 'mcu-knowledge-packages'
const OPEN_KNOWLEDGE_PACKAGES = 'mcustudio:open-knowledge-packages'
const OPEN_PROJECT_CREATION = 'mcustudio:open-project-creation'

type Origin = { part: string; sessionId?: string }
let origin: Origin | undefined
let pendingCreation: CreationPrefill | null | undefined

if (typeof window !== 'undefined') {
  window.addEventListener(OPEN_PROJECT_CREATION, event => {
    pendingCreation = (event as CustomEvent<CreationPrefill | null>).detail ?? null
  })
}

export function openKnowledgePackages(source?: Origin) {
  window.dispatchEvent(new CustomEvent(OPEN_KNOWLEDGE_PACKAGES, { detail: source }))
}

export function requestProjectCreation(prefill?: CreationPrefill) {
  openKnowledgePackages()
  window.dispatchEvent(new CustomEvent(OPEN_PROJECT_CREATION, { detail: prefill ?? null }))
}

export function listenForKnowledgePackagesOpen(listener: (source: Origin | undefined) => void) {
  const onOpen = (event: Event) => {
    // DSH packages can have separate copies of this module. The event owns the handoff.
    origin = (event as CustomEvent<Origin | null>).detail ?? undefined
    listener(origin)
  }
  window.addEventListener(OPEN_KNOWLEDGE_PACKAGES, onOpen)
  return () => window.removeEventListener(OPEN_KNOWLEDGE_PACKAGES, onOpen)
}

export function missingKnowledgePackagePart(meta: unknown): string | undefined {
  if (meta === null || typeof meta !== 'object' || !('projectPackagePart' in meta)) return undefined
  const part = meta.projectPackagePart
  return typeof part === 'string' && /^[A-Z0-9][A-Z0-9_+.-]{0,79}$/iu.test(part) ? part : undefined
}

function baseVersion(value: string): string {
  const index = value.indexOf('+')
  return index < 0 ? value : value.slice(0, index)
}

function revisionNumber(value: string): number {
  const index = value.indexOf('+')
  return index < 0 ? 0 : Number(value.slice(index + 1)) || 0
}

function collapseCatalogRevisions(rows: readonly StudioAssetRow[]): StudioAssetRow[] {
  const latest = new Map<string, StudioAssetRow>()
  for (const row of rows) {
    if (row.installed === true) continue
    const key = JSON.stringify([row.kind, row.assetId, baseVersion(row.version)])
    if (row.conflict === true) {
      latest.set(`${key}\u0000${row.contentFingerprint}`, row)
      continue
    }
    const previous = latest.get(key)
    if (previous === undefined || revisionNumber(row.version) > revisionNumber(previous.version)) latest.set(key, row)
  }
  const installed = rows.filter(row => row.installed === true)
  return [...installed, ...latest.values()]
}

export function ProjectKnowledgePackageLink({ sessionId, meta }: { sessionId: string; meta: unknown }) {
  const part = missingKnowledgePackagePart(meta)
  return part === undefined ? null : <button type="button" className={css.button}
    onClick={() => openKnowledgePackages({ part, sessionId })}>查找 {part} 知识包</button>
}

export function KnowledgePackagesPage({ returnToSession, assets: assetProp, projectCreation, pickDirectory, openProject, openVendorWorkspace, onProjectWarning }: {
  readonly returnToSession: (sessionId: string) => void
  readonly assets?: readonly StudioAssetRow[]
  readonly projectCreation?: ProjectCreationApi
  readonly pickDirectory?: () => Promise<string | null>
  readonly openProject?: (receipt: ProjectCreationReceipt) => Promise<void>
  readonly openVendorWorkspace?: (receipt: VendorWorkspaceReceipt) => Promise<void>
  readonly onProjectWarning?: (message: string) => void
}) {
  const mcu = window.mcuDesktop?.mcu
  const api = mcu?.knowledgeLibrary
  const creation = projectCreation ?? mcu?.projectCreation
  const studioAssets = mcu?.studioAssets
  const vendorSources = mcu?.vendorSources
  const downloadKnowledge = studioAssets?.download
  const removeTemplate = studioAssets?.removeTemplate
  const [source, setSource] = useState(origin)
  const [query, setQuery] = useState(source?.part ?? '')
  const [kind, setKind] = useState<'all' | 'knowledge' | 'project-template'>('all')
  const [installedOnly, setInstalledOnly] = useState(false)
  const [published, setPublished] = useState<VendorCatalogView | null>()
  const [installed, setInstalled] = useState<StudioAssetLocalState>()
  const [installedRevision, setInstalledRevision] = useState(0)
  const [catalogRevision, setCatalogRevision] = useState(0)
  const [vendor, setVendor] = useState<string>()
  const [sourcesOpen, setSourcesOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(assetProp === undefined && studioAssets !== undefined)
  const [checkingInstalled, setCheckingInstalled] = useState(refreshing)
  const [catalogError, setCatalogError] = useState<string>()
  const [installedError, setInstalledError] = useState<string>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [install, setInstall] = useState<KnowledgeSkillInstallPreview>()
  const [creationOpen, setCreationOpen] = useState(false)
  const [vendorWorkspaceOpen, setVendorWorkspaceOpen] = useState(false)
  const creationOpenRef = useRef(false)
  creationOpenRef.current = creationOpen
  const [creationPrefillState, setCreationPrefillState] = useState<CreationPrefill>()
  const pending = useRef<KnowledgeSkillInstallPreview | undefined>()
  const attached = useRef(false)

  useEffect(() => {
    if (pendingCreation !== undefined) {
      setCreationPrefillState(pendingCreation ?? undefined)
      setCreationOpen(true)
      pendingCreation = undefined
    }
    const onCreation = (event: Event) => {
      if (creationOpenRef.current) { pendingCreation = undefined; return }
      const value = (event as CustomEvent<CreationPrefill | null>).detail ?? undefined
      setCreationPrefillState(value)
      setCreationOpen(true)
      pendingCreation = undefined
    }
    window.addEventListener(OPEN_PROJECT_CREATION, onCreation)
    return () => window.removeEventListener(OPEN_PROJECT_CREATION, onCreation)
  }, [])

  useEffect(() => {
    if (api !== undefined) {
      attached.current = true
      const unlisten = listenForKnowledgePackagesOpen(next => { setSource(next); setQuery(next?.part ?? ''); setInstalledOnly(false) })
      return () => {
        attached.current = false
        unlisten()
        const preview = pending.current
        pending.current = undefined
        if (preview !== undefined) void api.cancelInstall(preview.token).catch(() => undefined)
      }
    }
    return undefined
  }, [api])

  useEffect(() => {
    if (assetProp !== undefined || studioAssets !== undefined || api === undefined) return
    setError('当前桌面未提供厂商源目录接口。')
  }, [api, assetProp, studioAssets])

  useEffect(() => {
    if (assetProp !== undefined || studioAssets === undefined) return
    let current = true
    let refreshed = false
    setRefreshing(true)
    setCatalogError(undefined)
    void studioAssets.catalog().then(value => {
      if (!current) return
      refreshed = true
      setPublished(value)
    }).catch((cause: unknown) => {
      if (current) setCatalogError(cause instanceof Error ? cause.message : String(cause))
    }).finally(() => {
      if (current) setRefreshing(false)
    })
    void studioAssets.snapshot().then(value => {
      if (current && !refreshed) setPublished(value)
    }).catch(() => undefined)
    return () => { current = false }
  }, [assetProp, studioAssets, catalogRevision])

  useEffect(() => {
    if (assetProp !== undefined || studioAssets === undefined) return
    let current = true
    setCheckingInstalled(true)
    setInstalledError(undefined)
    void studioAssets.installed().then(value => {
      if (current) setInstalled(value)
    }).catch((cause: unknown) => {
      if (current) setInstalledError(cause instanceof Error ? cause.message : String(cause))
    }).finally(() => {
      if (current) setCheckingInstalled(false)
    })
    return () => { current = false }
  }, [assetProp, installedRevision, studioAssets])

  const vendorOptions = useMemo(() => {
    const vendors = new Map<string, string>()
    for (const source of published?.sources ?? []) {
      if (source.vendor !== '') vendors.set(source.vendor, source.vendorName || source.vendor)
    }
    for (const row of [...(assetProp ?? []), ...(installed?.knowledge ?? []), ...(installed?.templates ?? [])]) {
      if (typeof row.vendor === 'string' && row.vendor !== '') vendors.set(row.vendor, vendors.get(row.vendor) ?? row.vendor)
    }
    return [...vendors.entries()]
  }, [assetProp, published, installed])
  useEffect(() => {
    if (vendorOptions.length === 0) {
      if (vendor !== undefined) setVendor(undefined)
      return
    }
    if (vendor === undefined || !vendorOptions.some(([id]) => id === vendor)) setVendor(vendorOptions[0]![0])
  }, [vendorOptions, vendor])

  async function update(action: () => Promise<KnowledgeSkillsView | null>) {
    setBusy(true)
    setError(undefined)
    try {
      const next = await action()
      if (next !== null && studioAssets !== undefined) setInstalledRevision(revision => revision + 1)
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }

  async function prepareInstall(action: () => Promise<KnowledgeSkillInstallPreview | null>) {
    if (api === undefined || pending.current !== undefined) return
    await update(async () => {
      const preview = await action()
      if (preview === null) return null
      if (!attached.current) {
        await api.cancelInstall(preview.token).catch(() => undefined)
        return null
      }
      pending.current = preview
      setInstall(preview)
      return null
    })
  }

  async function finishInstall(confirm: boolean) {
    const preview = pending.current
    if (api === undefined || preview === undefined) return
    pending.current = undefined
    setInstall(undefined)
    await update(async () => {
      if (!confirm) {
        await api.cancelInstall(preview.token)
        return null
      }
      const next = await api.confirmInstall(preview.token)
      refreshProjectKnowledgeLibrary()
      return next
    })
  }

  const availableAssets = useMemo(() => assetProp ?? mergeStudioAssetRows(published?.entries ?? [], installed), [assetProp, installed, published])
  if (api === undefined && studioAssets === undefined && assetProp === undefined && creation === undefined) return <p role="alert">当前桌面未提供知识库管理接口。</p>
  const scopedAssets = assetProp !== undefined ? availableAssets : vendor === undefined ? [] : availableAssets.filter(row => row.vendor === vendor)
  const displayAssets = collapseCatalogRevisions(scopedAssets)
  const rows = visibleStudioAssets(displayAssets, query, kind, installedOnly || displayAssets.every(row => row.localOnly === true))
  const creationAssets = displayAssets.filter(row => row.localOnly !== true)
  const loadingLocal = assetProp === undefined && studioAssets !== undefined && checkingInstalled && (installedOnly || availableAssets.length === 0)
  const loadingOnline = assetProp === undefined && refreshing && !installedOnly
  const missingCatalog = published !== undefined && (published === null || published.sources.length === 0)
    && installed !== undefined && availableAssets.length === 0
  const hasResults = assetProp !== undefined || published !== undefined || installed !== undefined
  const sourceSessionId = source?.sessionId
  return <main className={css.page} aria-labelledby="knowledge-packages-title">
    <header className={css.header}>
      <h1 id="knowledge-packages-title">知识库</h1>
      <div className={css.actions}>
        {vendorSources === undefined ? null : <button className={css.button} type="button" onClick={() => setSourcesOpen(true)}>厂商源管理</button>}
        {mcu?.vendorWorkspace === undefined || openVendorWorkspace === undefined ? null
          : <button className={css.button} type="button" onClick={() => setVendorWorkspaceOpen(true)}>新建厂商仓</button>}
        {sourceSessionId === undefined ? null : <button className={css.button} type="button" onClick={() => {
          try { returnToSession(sourceSessionId); origin = undefined; setSource(undefined) }
          catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
        }}>返回会话继续</button>}
      </div>
    </header>
    <div className={css.vendorBar}>
      <span className={css.filterLabel}>厂商</span>
      <div className={css.tabs} role="tablist" aria-label="厂商">
        {vendorOptions.length === 0 ? <span className={css.muted}>暂无厂商源</span>
          : vendorOptions.map(([id, name]) => <button key={id} className={css.tab} type="button" role="tab"
            aria-pressed={vendor === id} onClick={() => { setVendor(id); setInstalledOnly(false) }}>{name}</button>)}
      </div>
    </div>
    <div className={css.filters}>
      <div className={css.tabs} role="group" aria-label="资源类型">
        <button className={css.tab} type="button" aria-pressed={kind === 'all'} onClick={() => setKind('all')}>全部</button>
        <button className={css.tab} type="button" aria-pressed={kind === 'knowledge'} onClick={() => setKind('knowledge')}>芯片</button>
        <button className={css.tab} type="button" aria-pressed={kind === 'project-template'} onClick={() => setKind('project-template')}>工程模板</button>
      </div>
      <label className={css.installedToggle}>
        <input type="checkbox" checked={installedOnly} onChange={event => setInstalledOnly(event.currentTarget.checked)} />
        已安装
      </label>
    </div>
    <input className={css.search} type="search" value={query} placeholder="搜索厂商、系列、型号或模板" aria-label="搜索厂商、系列、型号或模板"
      onChange={event => setQuery(event.currentTarget.value)} />
    {busy ? <p role="status">正在处理知识库…</p> : null}
    {error === undefined ? null : <p role="alert">{error}</p>}
    {catalogError === undefined ? null : <p role="alert">在线目录刷新失败。{catalogError}</p>}
    {installedError === undefined ? null : <p role="alert">本机安装状态读取失败。{installedError}</p>}
    {missingCatalog ? <div className={css.emptyPanel}>
      <p>{MISSING_STUDIO_ASSET_CATALOG}</p>
      {vendorSources === undefined ? null : <button className={css.button} type="button" onClick={() => setSourcesOpen(true)}>打开厂商源管理</button>}
    </div> : null}
    {loadingLocal ? <p role="status" className={css.muted}>正在读取本机安装状态…</p>
      : loadingOnline ? <p role="status" className={css.muted}>正在刷新在线目录…</p> : null}
    {rows.length === 0 && !loadingLocal && !loadingOnline && !missingCatalog && catalogError === undefined && installedError === undefined && hasResults ? <div className={css.empty}>
      <p>{query.trim() ? '没有匹配的资源' : installedOnly ? '暂无已安装资源。' : '暂无已发布资源。'}</p>
      {query.trim() !== '' || installedOnly || kind !== 'all' ? <button className={css.button} type="button"
        onClick={() => { setQuery(''); setInstalledOnly(false); setKind('all') }}>清除筛选</button> : null}
    </div> : null}
    {rows.map((row, index) => {
      const sourceIds = row.sourceIds ?? []
      const sourceId = sourceIds.find(id => published?.sources.some(source => source.sourceId === id && source.kind === 'directory')) ?? sourceIds[0]
      const pin = { skillId: row.skillId ?? row.assetId, version: row.version, contentFingerprint: row.contentFingerprint,
        ...(sourceId === undefined ? {} : { sourceId }) }
      const previous = rows[index - 1]
      const parts = [...new Set(studioAssetParts(row))]
      const contents = row.contents
      const localSource = sourceId !== undefined && sourceIds.some(id => published?.sources.some(source => source.sourceId === id && source.kind === 'directory'))
      const localOnly = row.installed !== true && (row.localOnly === true || row.distribution === 'local_only') && !localSource
      const missingSdk = row.kind === 'knowledge' && row.localOnly !== true && row.conflict !== true && !canUseKnowledgeForCreation(row)
      const packs = contents?.devicePacks.map(pack => `${pack.id} ${pack.version}`) ?? []
      const documents = contents?.documents.map(doc =>
        doc.version === undefined ? doc.title : `${doc.title} ${doc.version}`).join('、') ?? ''
      const hasDetails = documents !== '' || contents?.sdk !== undefined || packs.length > 0 || row.license !== undefined
      return <Fragment key={`${row.kind}:${row.assetId}@${row.version}`}>
        {previous?.kind !== row.kind || previous.vendor !== row.vendor ? <h2 className={css.group}>
          {[row.kind === 'project-template' ? '工程模板' : '芯片', studioVendorName(row)].join(' · ')}
        </h2> : null}
        <article className={css.row}>
          <div>
            <div className={css.rowTitle}>
              <h3>{studioAssetTitle(row)} <span className={css.muted}>{row.version}</span></h3>
              {row.installed === true ? <span className={`${css.badge} ${css.badgeOk}`}>已安装</span> : null}
            </div>
            {parts.length === 1 ? <p>{`适用型号 ${parts[0]}`}</p> : null}
            {parts.length > 1 ? <details className={css.details}>
              <summary className={css.detailsSummary}>{`适用型号（${parts.length} 个）`}</summary>
              <p>{parts.join('、')}</p>
            </details> : null}
            {row.kind === 'project-template' || localOnly || row.conflict === true || missingSdk ? <div className={css.badges} role="group" aria-label="资源状态">
              {row.kind === 'project-template' ? <span className={css.badge}>
                {row.templateKind === 'reference' ? '参考工程' : '基础工程'}</span> : null}
              {localOnly ? <span className={css.badge}>仅本机</span> : null}
              {row.conflict === true ? <span className={`${css.badge} ${css.badgeError}`}>版本内容冲突</span> : null}
              {missingSdk ? <span className={`${css.badge} ${css.badgeWarn}`}>缺少新建工程所需的 SDK 信息</span> : null}
            </div> : null}
            {hasDetails ? <details className={css.details}>
              <summary className={css.detailsSummary}>资料 · SDK · Pack</summary>
              <dl className={css.detailsBody}>
                {documents === '' ? null : <><dt>资料</dt><dd>{documents}</dd></>}
                {contents?.sdk === undefined ? null : <><dt>SDK</dt><dd>{contents.sdk.version}</dd></>}
                {packs.length === 0 ? null : <><dt>器件 Pack</dt><dd>{packs.join('、')}</dd></>}
                {row.license === undefined ? null : <><dt>许可</dt><dd>{row.license}</dd></>}
              </dl>
            </details> : null}
          </div>
          <div className={css.actions}>
            {row.kind === 'knowledge' && row.installed !== true && (row.localOnly !== true || localSource) && !checkingInstalled && downloadKnowledge !== undefined ? <button className={css.button}
              type="button" disabled={busy || row.conflict === true} onClick={() => void prepareInstall(() => downloadKnowledge(pin))}>
              {row.conflict === true ? '版本内容冲突' : localSource ? '从本地安装' : '下载并安装'}
            </button> : null}
            {row.kind === 'knowledge' && row.installed === true && api !== undefined ? <button className={css.button} type="button" disabled={busy}
              onClick={() => void update(async () => {
                const next = await api.remove(pin)
                if (next !== null) refreshProjectKnowledgeLibrary()
                return next
              })}>卸载</button> : null}
            {row.kind === 'project-template' && row.installed === true && removeTemplate !== undefined ? <button className={css.button}
              type="button" disabled={busy} aria-label={`卸载 ${studioAssetTitle(row)} ${row.version}`}
              onClick={() => void update(async () => {
                const removed = await removeTemplate({ templateId: row.assetId, version: row.version, contentFingerprint: row.contentFingerprint })
                if (removed) setInstalledRevision(revision => revision + 1)
                return null
              })}>卸载</button> : null}
            {creation === undefined || !canCreateFromKnowledge(creationAssets, row) ? null : <button className={css.createAction} type="button" disabled={busy}
              onClick={() => { setCreationPrefillState({ knowledge: row }); setCreationOpen(true) }}>创建工程</button>}
          </div>
        </article>
      </Fragment>
    })}
    {install === undefined ? null : <KnowledgeInstallDialog preview={install} busy={busy} error={undefined}
      onCancel={() => void finishInstall(false)} onConfirm={() => void finishInstall(true)} />}
    {vendorWorkspaceOpen && mcu?.vendorWorkspace !== undefined && openVendorWorkspace !== undefined
      ? <VendorWorkspaceDialog api={mcu.vendorWorkspace} onOpen={openVendorWorkspace}
        onClose={() => setVendorWorkspaceOpen(false)} onWarning={onProjectWarning} /> : null}
    {sourcesOpen && vendorSources !== undefined
      ? <VendorSourcesDialog api={vendorSources} onClose={() => { setSourcesOpen(false); setCatalogRevision(revision => revision + 1) }} /> : null}
    <ProjectCreationDialog
      open={creationOpen}
      assets={creationAssets}
      prefill={creationPrefillState}
      api={creation}
      pickDirectory={pickDirectory}
      onClose={() => { setCreationOpen(false); setCreationPrefillState(undefined) }}
      onWarning={onProjectWarning}
      onCreated={async receipt => {
        if (openProject === undefined) throw new Error('打开工程接口不可用。')
        await openProject(receipt)
      }}
    />
  </main>
}
