import { Fragment, useEffect, useRef, useState } from 'react'
import type { KnowledgeCatalogRelease, KnowledgeSkillInstallPreview, KnowledgeSkillPin, KnowledgeSkillsView, KnowledgeSkillView } from '../../../src/knowledge-skills-contract'
import type { ProjectCreationApi, ProjectCreationReceipt, StudioAssetRow } from '../../../src/project-creation-ui'
import { KnowledgeInstallDialog } from './ProjectKnowledgeSkillsCard'
import { refreshProjectKnowledgeLibrary } from './project-store'
import {
  ProjectCreationDialog,
  ProjectCreationReceiptView,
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

interface PackageRow extends KnowledgeSkillPin {
  title: string
  vendor: string
  series: string
  parts: readonly string[]
  capabilities: readonly string[]
  license?: string
  installed?: KnowledgeSkillView
  conflict?: boolean
}

const versionKey = (pin: KnowledgeSkillPin) => JSON.stringify([pin.skillId, pin.version])

export function visibleKnowledgePackages(installed: readonly KnowledgeSkillView[], releases: readonly KnowledgeCatalogRelease[], query: string, installedOnly: boolean) {
  const local = new Map(installed.map(skill => [versionKey(skill), skill]))
  const rows: PackageRow[] = installed.map(skill => ({
    ...skill, title: skill.title ?? skill.skillId, installed: skill,
    vendor: typeof skill.target?.['vendor'] === 'string' ? skill.target['vendor'] : '其他',
    series: typeof skill.target?.['series'] === 'string' ? skill.target['series'] : '',
    parts: Array.isArray(skill.target?.['parts']) ? skill.target['parts'].filter((value): value is string => typeof value === 'string') : [],
    capabilities: skill.capabilities ?? [],
  }))
  if (!installedOnly) for (const release of releases) {
    const existing = local.get(versionKey(release))
    if (existing?.contentFingerprint !== release.contentFingerprint) rows.push({ ...release, conflict: existing !== undefined })
  }
  const terms = query.trim().toLowerCase().split(/\s+/u)
  return rows.filter(row => {
    const haystack = [row.title, row.vendor, row.series, row.skillId, ...row.parts].join(' ').toLowerCase()
    return terms.every(term => haystack.includes(term))
  }).sort((a, b) => a.vendor.localeCompare(b.vendor) || a.series.localeCompare(b.series)
    || a.skillId.localeCompare(b.skillId) || a.version.localeCompare(b.version, undefined, { numeric: true }))
}

type Origin = { part: string; sessionId: string }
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

export function ProjectKnowledgePackageLink({ sessionId, meta }: { sessionId: string; meta: unknown }) {
  const part = missingKnowledgePackagePart(meta)
  return part === undefined ? null : <button type="button" className={css.button}
    onClick={() => openKnowledgePackages({ part, sessionId })}>查找 {part} 知识包</button>
}

function knowledgeAssetRows(view: KnowledgeSkillsView | undefined): StudioAssetRow[] {
  return visibleKnowledgePackages(view?.installed ?? [], [], '', true).map(row => ({
    assetId: row.skillId,
    skillId: row.skillId,
    kind: 'knowledge',
    version: row.version,
    title: row.title,
    vendor: row.vendor,
    contentFingerprint: row.contentFingerprint,
    distribution: row.installed?.distribution ?? 'distributable',
    ...(row.license === undefined ? {} : { license: row.license }),
    tags: [],
    target: {
      vendor: row.vendor,
      series: row.series,
      parts: row.parts,
    },
    ...(row.installed === undefined ? {} : { installed: true }),
    localOnly: true,
  }))
}

export function KnowledgePackagesPage({ returnToSession, assets: assetProp, projectCreation, pickDirectory, openProject }: {
  readonly returnToSession: (sessionId: string) => void
  readonly assets?: readonly StudioAssetRow[]
  readonly projectCreation?: ProjectCreationApi
  readonly pickDirectory?: () => Promise<string | null>
  readonly openProject?: (receipt: ProjectCreationReceipt) => Promise<void>
}) {
  const mcu = window.mcuDesktop?.mcu
  const api = mcu?.knowledgeLibrary
  const creation = projectCreation ?? mcu?.projectCreation
  const studioAssets = mcu?.studioAssets
  const downloadKnowledge = studioAssets?.download
  const removeTemplate = studioAssets?.removeTemplate
  const [source, setSource] = useState(origin)
  const [query, setQuery] = useState(source?.part ?? '')
  const [kind, setKind] = useState<'all' | 'knowledge' | 'project-template'>('all')
  const [installedOnly, setInstalledOnly] = useState(false)
  const [view, setView] = useState<KnowledgeSkillsView>()
  const [assets, setAssets] = useState<readonly StudioAssetRow[] | undefined>(assetProp)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [install, setInstall] = useState<KnowledgeSkillInstallPreview>()
  const [creationOpen, setCreationOpen] = useState(false)
  const creationOpenRef = useRef(false)
  creationOpenRef.current = creationOpen
  const [creationPrefillState, setCreationPrefillState] = useState<CreationPrefill>()
  const [createdReceipt, setCreatedReceipt] = useState<ProjectCreationReceipt>()
  const pending = useRef<KnowledgeSkillInstallPreview | undefined>()
  const attached = useRef(false)

  useEffect(() => {
    if (assetProp !== undefined) setAssets(assetProp)
  }, [assetProp])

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
      let current = true
      attached.current = true
      void api.list().then(value => { if (current) setView(value) }).catch((cause: unknown) => { if (current) setError(String(cause)) })
      const unlisten = listenForKnowledgePackagesOpen(next => { setSource(next); setQuery(next?.part ?? ''); setInstalledOnly(false) })
      return () => {
        current = false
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
    if (assetProp !== undefined || studioAssets === undefined) return
    let current = true
    void studioAssets.catalog().then(value => { if (current) setAssets(value) }).catch((cause: unknown) => {
      if (current) setError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => { current = false }
  }, [assetProp, studioAssets])

  async function update(action: () => Promise<KnowledgeSkillsView | null>) {
    setBusy(true)
    setError(undefined)
    try {
      const next = await action()
      if (next !== null) {
        setView(next)
        if (assetProp === undefined && studioAssets !== undefined) setAssets(await studioAssets.catalog())
      }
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

  if (api === undefined && assets === undefined && creation === undefined) return <p role="alert">当前桌面未提供知识库管理接口。</p>
  const rows = visibleStudioAssets(assets ?? knowledgeAssetRows(view), query, kind, installedOnly)
  const creationAssets = (assets ?? []).filter(row => row.localOnly !== true)
  return <main className={css.page} aria-labelledby="knowledge-packages-title">
    <header className={css.header}>
      <h1 id="knowledge-packages-title">知识库</h1>
      <div className={css.actions}>
        {source === undefined ? null : <button className={css.button} type="button" onClick={() => {
          try { returnToSession(source.sessionId); origin = undefined; setSource(undefined) }
          catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
        }}>返回会话继续</button>}
      </div>
    </header>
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
    {view === undefined && assets === undefined && error === undefined ? <p role="status" className={css.muted}>正在读取资源…</p> : null}
    {rows.length === 0 && assets !== undefined ? <div className={css.empty}>
      <p>{query.trim() ? '没有匹配的资源' : installedOnly ? '暂无已安装资源。' : '暂无已发布资源。'}</p>
      {query.trim() !== '' || installedOnly || kind !== 'all' ? <button className={css.button} type="button"
        onClick={() => { setQuery(''); setInstalledOnly(false); setKind('all') }}>清除筛选</button> : null}
    </div> : null}
    {rows.map((row, index) => {
      const pin = { skillId: row.skillId ?? row.assetId, version: row.version, contentFingerprint: row.contentFingerprint }
      const previous = rows[index - 1]
      const parts = studioAssetParts(row)
      const target = parts.length === 0 ? '' : `适用型号 ${parts.join('、')}`
      const contents = row.contents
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
            <h3>{studioAssetTitle(row)} <span className={css.muted}>{row.version}</span></h3>
            {target === '' ? null : <p>{target}</p>}
            <div className={css.badges} role="group" aria-label="资源状态">
              {row.kind === 'project-template' ? <span className={css.badge}>
                {row.templateKind === 'reference' ? '参考工程' : '基础工程'}</span> : null}
              {row.installed === true ? <span className={`${css.badge} ${css.badgeOk}`}>已安装</span>
                : row.localOnly === true || row.distribution === 'local_only' ? <span className={css.badge}>仅本机</span> : null}
              {row.conflict === true ? <span className={`${css.badge} ${css.badgeError}`}>版本内容冲突</span> : null}
              {missingSdk ? <span className={`${css.badge} ${css.badgeWarn}`}>缺少新建工程所需的 SDK 信息</span> : null}
            </div>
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
            {row.kind === 'knowledge' && row.installed !== true && row.localOnly !== true && downloadKnowledge !== undefined ? <button className={css.button}
              type="button" disabled={busy || row.conflict === true} onClick={() => void prepareInstall(() => downloadKnowledge(pin))}>
              {row.conflict === true ? '版本内容冲突' : '下载并安装'}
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
                const next = await removeTemplate({ templateId: row.assetId, version: row.version, contentFingerprint: row.contentFingerprint })
                if (next !== null) setAssets(next)
                return null
              })}>卸载</button> : null}
            {creation === undefined || !canCreateFromKnowledge(creationAssets, row) ? null : <button className={css.createAction} type="button" disabled={busy}
              onClick={() => { setCreationPrefillState({ knowledge: row }); setCreationOpen(true) }}>创建工程</button>}
          </div>
        </article>
      </Fragment>
    })}
    {createdReceipt === undefined ? null : <ProjectCreationReceiptView receipt={createdReceipt} />}
    {install === undefined ? null : <KnowledgeInstallDialog preview={install} busy={busy} error={undefined}
      onCancel={() => void finishInstall(false)} onConfirm={() => void finishInstall(true)} />}
    <ProjectCreationDialog
      open={creationOpen}
      assets={creationAssets}
      prefill={creationPrefillState}
      api={creation}
      pickDirectory={pickDirectory}
      onClose={() => { setCreationOpen(false); setCreationPrefillState(undefined) }}
      onCreated={async receipt => {
        if (openProject !== undefined) {
          await openProject(receipt)
          setCreationOpen(false)
          setCreationPrefillState(undefined)
        } else {
          setCreatedReceipt(receipt)
        }
      }}
    />
  </main>
}
