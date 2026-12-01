import { Fragment, useEffect, useRef, useState } from 'react'
import type { KnowledgeCatalogRelease, KnowledgeCatalogView, KnowledgeSkillInstallPreview, KnowledgeSkillPin, KnowledgeSkillsView, KnowledgeSkillView } from '../../../src/knowledge-skills-contract'
import type { ProjectCreationApi, ProjectCreationReceipt, StudioAssetCatalogApi, StudioAssetRow } from '../../../src/project-creation-ui'
import { KnowledgeInstallDialog } from './ProjectKnowledgeSkillsCard'
import { refreshProjectKnowledgeLibrary } from './project-store'
import {
  ProjectCreationDialog,
  ProjectCreationReceiptView,
  creationPrefill,
  studioAssetParts,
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
let pendingCreation: CreationPrefill | undefined

if (typeof window !== 'undefined') {
  window.addEventListener(OPEN_PROJECT_CREATION, event => {
    pendingCreation = (event as CustomEvent<CreationPrefill | null>).detail ?? undefined
  })
}

export function openKnowledgePackages(source?: Origin) {
  window.dispatchEvent(new CustomEvent(OPEN_KNOWLEDGE_PACKAGES, { detail: source }))
}

export function requestProjectCreation(prefill?: CreationPrefill) {
  pendingCreation = prefill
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

function knowledgeAssetRows(view: KnowledgeSkillsView | undefined, catalog: KnowledgeCatalogView | undefined): StudioAssetRow[] {
  return visibleKnowledgePackages(view?.installed ?? [], catalog?.releases ?? [], '', false).map(row => ({
    assetId: row.skillId,
    skillId: row.skillId,
    kind: 'knowledge',
    version: row.version,
    title: row.title,
    vendor: row.vendor,
    contentFingerprint: row.contentFingerprint,
    distribution: row.installed?.distribution ?? 'distributable',
    ...(row.installed?.distribution === 'local_only' ? { localOnly: true } : {}),
    ...(row.license === undefined ? {} : { license: row.license }),
    tags: [],
    target: {
      vendor: row.vendor,
      series: row.series,
      parts: row.parts,
    },
    ...(row.installed === undefined ? {} : { installed: true }),
    ...(row.conflict === true ? { conflict: true } : {}),
  }))
}

function backendApis(): { creation?: ProjectCreationApi; studioAssets?: StudioAssetCatalogApi } {
  const desktop = window.mcuDesktop as unknown as {
    mcu?: { projectCreation?: ProjectCreationApi; studioAssets?: StudioAssetCatalogApi }
  } | undefined
  return {
    ...(desktop?.mcu?.projectCreation === undefined ? {} : { creation: desktop.mcu.projectCreation }),
    ...(desktop?.mcu?.studioAssets === undefined ? {} : { studioAssets: desktop.mcu.studioAssets }),
  }
}

export function KnowledgePackagesPage({ returnToSession, assets: assetProp, projectCreation, pickDirectory, openProject }: {
  readonly returnToSession: (sessionId: string) => void
  readonly assets?: readonly StudioAssetRow[]
  readonly projectCreation?: ProjectCreationApi
  readonly pickDirectory?: () => Promise<string | null>
  readonly openProject?: (receipt: ProjectCreationReceipt) => Promise<void>
}) {
  const api = window.mcuDesktop?.mcu.knowledgeLibrary
  const backend = backendApis()
  const creation = projectCreation ?? backend.creation
  const downloadKnowledge = backend.studioAssets?.download ?? api?.download
  const [source, setSource] = useState(origin)
  const [query, setQuery] = useState(source?.part ?? '')
  const [kind, setKind] = useState<'all' | 'knowledge' | 'project-template'>('all')
  const [installedOnly, setInstalledOnly] = useState(false)
  const [view, setView] = useState<KnowledgeSkillsView>()
  const [catalog, setCatalog] = useState<KnowledgeCatalogView>()
  const [assets, setAssets] = useState<readonly StudioAssetRow[] | undefined>(assetProp)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [install, setInstall] = useState<KnowledgeSkillInstallPreview>()
  const [creationOpen, setCreationOpen] = useState(false)
  const [creationPrefillState, setCreationPrefillState] = useState<CreationPrefill>()
  const [createdReceipt, setCreatedReceipt] = useState<ProjectCreationReceipt>()
  const pending = useRef<KnowledgeSkillInstallPreview | undefined>()
  const attached = useRef(false)

  useEffect(() => {
    if (assetProp !== undefined) setAssets(assetProp)
  }, [assetProp])

  useEffect(() => {
    if (pendingCreation !== undefined) {
      setCreationPrefillState(pendingCreation)
      setCreationOpen(true)
      pendingCreation = undefined
    }
    const onCreation = (event: Event) => {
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
      void api.catalog().then(value => { if (current) setCatalog(value) }).catch(() => {
        if (current) setCatalog({ releases: [], problem: '在线目录暂时不可用。' })
      })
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
    if (assetProp !== undefined || backend.studioAssets === undefined) return
    let current = true
    void backend.studioAssets.catalog().then(value => { if (current) setAssets(value) }).catch((cause: unknown) => {
      if (current) setError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => { current = false }
  }, [assetProp, backend.studioAssets])

  async function update(action: () => Promise<KnowledgeSkillsView | null>) {
    setBusy(true)
    setError(undefined)
    try {
      const next = await action()
      if (next !== null) setView(next)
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
  const rows: readonly StudioAssetRow[] = assets !== undefined
    ? visibleStudioAssets(assets, query, kind, installedOnly)
    : visibleKnowledgePackages(view?.installed ?? [], catalog?.releases ?? [], query, installedOnly)
      .filter(() => kind !== 'project-template')
      .map(row => ({
        assetId: row.skillId, skillId: row.skillId, kind: 'knowledge' as const, version: row.version, title: row.title,
        vendor: row.vendor, contentFingerprint: row.contentFingerprint,
        distribution: row.installed?.distribution ?? 'distributable' as const,
        tags: [], ...(row.installed === undefined ? {} : { installed: true }), ...(row.conflict === true ? { conflict: true } : {}),
        ...(row.license === undefined ? {} : { license: row.license }), target: { vendor: row.vendor, series: row.series, parts: row.parts },
      }))
  return <main className={css.page} aria-labelledby="knowledge-packages-title">
    <header className={css.header}>
      <h1 id="knowledge-packages-title">知识库</h1>
      <div className={css.actions}>
        {source === undefined ? null : <button className={css.button} type="button" onClick={() => {
          try { returnToSession(source.sessionId); origin = undefined; setSource(undefined) }
          catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
        }}>返回会话继续</button>}
        <button className={css.primary} type="button" disabled={busy || api === undefined} onClick={() => void prepareInstall(api!.installZip)}>导入 ZIP</button>
        <button className={css.button} type="button" disabled={busy || api === undefined} onClick={() => void prepareInstall(api!.installDirectory)}>导入目录</button>
      </div>
    </header>
    <div className={css.actions} aria-label="知识库筛选">
      <button className={css.tab} type="button" aria-pressed={kind === 'all'} onClick={() => setKind('all')}>全部</button>
      <button className={css.tab} type="button" aria-pressed={kind === 'knowledge'} onClick={() => setKind('knowledge')}>器件知识</button>
      <button className={css.tab} type="button" aria-pressed={kind === 'project-template'} onClick={() => setKind('project-template')}>工程模板</button>
      <button className={css.tab} type="button" aria-pressed={installedOnly} onClick={() => setInstalledOnly(value => !value)}>已安装</button>
    </div>
    <input className={css.search} type="search" value={query} placeholder="搜索厂商、系列、型号或模板" aria-label="搜索厂商、系列、型号或模板"
      onChange={event => setQuery(event.currentTarget.value)} />
    {busy ? <p role="status">正在处理知识库…</p> : null}
    {catalog?.problem === undefined ? null : <p role="status" className={css.muted}>{catalog.problem}</p>}
    {error === undefined ? null : <p role="alert">{error}</p>}
    {view === undefined && assets === undefined && error === undefined ? <p role="status" className={css.muted}>正在读取资源…</p> : null}
    {rows.length === 0 ? <p className={css.empty}>{query.trim() ? '没有匹配的资源' : '暂无资源，可导入知识包 ZIP 或目录。'}</p> : null}
    {rows.map((row, index) => {
      const pin = { skillId: row.skillId ?? row.assetId, version: row.version, contentFingerprint: row.contentFingerprint }
      const previous = rows[index - 1]
      const parts = studioAssetParts(row)
      return <Fragment key={`${row.kind}:${row.assetId}@${row.version}`}>
        {previous?.kind !== row.kind || previous.vendor !== row.vendor ? <h2 className={css.group}>
          {[row.kind === 'project-template' ? '工程模板' : '器件知识', row.vendor].join(' · ')}
        </h2> : null}
        <article className={css.row}>
          <div>
            <h3>{row.title} <span className={css.muted}>{row.version}</span></h3>
            {parts.length > 0 ? <p>{parts.join('、')}</p> : null}
            <p className={css.muted}>{[
              row.kind === 'project-template' ? (row.templateKind === 'reference' ? '参考工程' : '基础工程') : '器件知识',
              row.installed === true ? '已安装' : row.localOnly === true ? '仅本机' : '可获取',
              ...(row.conflict === true ? ['版本内容冲突'] : []),
              ...(row.license === undefined ? [] : [row.license]),
              ...(row.distribution === 'local_only' ? ['仅限本机使用'] : []),
            ].join(' · ')}</p>
            {row.contents?.documents.length ? <p className={css.muted}>资料：{row.contents.documents.map(doc => doc.title).join('、')}</p> : null}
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
            {creation === undefined ? null : <button className={css.primary} type="button" disabled={busy || row.conflict === true}
              onClick={() => { setCreationPrefillState(creationPrefill(row)); setCreationOpen(true) }}>创建工程</button>}
          </div>
        </article>
      </Fragment>
    })}
    {createdReceipt === undefined ? null : <ProjectCreationReceiptView receipt={createdReceipt} />}
    {install === undefined ? null : <KnowledgeInstallDialog preview={install} busy={busy} error={undefined}
      onCancel={() => void finishInstall(false)} onConfirm={() => void finishInstall(true)} />}
    <ProjectCreationDialog
      open={creationOpen}
      assets={assets ?? knowledgeAssetRows(view, catalog)}
      prefill={creationPrefillState}
      api={creation}
      pickDirectory={pickDirectory}
      onClose={() => { setCreationOpen(false); setCreationPrefillState(undefined) }}
      onCreated={async receipt => {
        if (openProject !== undefined) await openProject(receipt)
        setCreatedReceipt(receipt)
      }}
    />
  </main>
}
