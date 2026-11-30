import { Fragment, useEffect, useRef, useState } from 'react'
import type { KnowledgeCatalogRelease, KnowledgeCatalogView, KnowledgeSkillInstallPreview, KnowledgeSkillPin, KnowledgeSkillsView, KnowledgeSkillView } from '../../../src/knowledge-skills-contract'
import { KnowledgeInstallDialog } from './ProjectKnowledgeSkillsCard'
import { refreshProjectKnowledgeLibrary } from './project-store'
import css from './KnowledgePackagesPage.module.css'

export const KNOWLEDGE_PACKAGES_PANEL = 'mcu-knowledge-packages'
const OPEN_KNOWLEDGE_PACKAGES = 'mcustudio:open-knowledge-packages'

interface PackageRow extends KnowledgeSkillPin {
  title: string
  vendor: string
  series: string
  parts: readonly string[]
  capabilities: readonly string[]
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

export function openKnowledgePackages(source?: Origin) {
  window.dispatchEvent(new CustomEvent(OPEN_KNOWLEDGE_PACKAGES, { detail: source }))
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

export function KnowledgePackagesPage({ returnToSession }: { returnToSession: (sessionId: string) => void }) {
  const api = window.mcuDesktop?.mcu.knowledgeLibrary
  const [source, setSource] = useState(origin)
  const [query, setQuery] = useState(source?.part ?? '')
  const [installedOnly, setInstalledOnly] = useState(false)
  const [view, setView] = useState<KnowledgeSkillsView>()
  const [catalog, setCatalog] = useState<KnowledgeCatalogView>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [install, setInstall] = useState<KnowledgeSkillInstallPreview>()
  const pending = useRef<KnowledgeSkillInstallPreview | undefined>()
  const attached = useRef(false)

  useEffect(() => {
    if (api === undefined) return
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
  }, [api])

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

  if (api === undefined) return <p role="alert">当前桌面未提供知识包管理接口。</p>
  const rows = visibleKnowledgePackages(view?.installed ?? [], catalog?.releases ?? [], query, installedOnly)
  return <main className={css.page} aria-labelledby="knowledge-packages-title">
    <header className={css.header}>
      <h1 id="knowledge-packages-title">知识库</h1>
      <div className={css.actions}>
        {source === undefined ? null : <button className={css.button} type="button" onClick={() => {
          try { returnToSession(source.sessionId); origin = undefined; setSource(undefined) }
          catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
        }}>返回会话继续</button>}
        <button className={css.primary} type="button" disabled={busy || view === undefined} onClick={() => void prepareInstall(api.installZip)}>导入 ZIP</button>
        <button className={css.button} type="button" disabled={busy || view === undefined} onClick={() => void prepareInstall(api.installDirectory)}>导入目录</button>
      </div>
    </header>
    <div className={css.actions} aria-label="知识包筛选">
      <button className={css.tab} type="button" aria-pressed={!installedOnly} onClick={() => setInstalledOnly(false)}>全部</button>
      <button className={css.tab} type="button" aria-pressed={installedOnly} onClick={() => setInstalledOnly(true)}>已安装</button>
    </div>
    <input className={css.search} type="search" value={query} placeholder="搜索厂商、系列或料号" aria-label="搜索厂商、系列或料号"
      onChange={event => setQuery(event.currentTarget.value)} />
    {busy ? <p role="status">正在处理知识包…</p> : null}
    {catalog?.problem === undefined ? null : <p role="status" className={css.muted}>{catalog.problem}</p>}
    {error === undefined ? null : <p role="alert">{error}</p>}
    {view === undefined && error === undefined ? <p role="status" className={css.muted}>正在读取已安装的知识包…</p> : null}
    {view !== undefined && rows.length === 0 ? <p className={css.empty}>{query.trim() ? '没有匹配的知识包' : '暂无知识包，可导入本地 ZIP 或目录。'}</p> : null}
    {rows.map((row, index) => {
      const skill = row.installed
      const pin = { skillId: row.skillId, version: row.version, contentFingerprint: row.contentFingerprint }
      const previous = rows[index - 1]
      return <Fragment key={JSON.stringify(pin)}>
        {previous?.vendor !== row.vendor || previous.series !== row.series ? <h2 className={css.group}>{[row.vendor, row.series].filter(Boolean).join(' · ')}</h2> : null}
        <article className={css.row}>
          <div>
            <h3>{row.title} <span className={css.muted}>{row.version}</span></h3>
            {row.parts.length > 0 ? <p>{row.parts.join('、')}</p> : null}
            <p className={css.muted}>{[skill === undefined ? '可下载' : '已安装', ...row.capabilities,
              ...(skill?.generator === undefined ? [] : ['工程生成']), ...(skill?.distribution === 'local_only' ? ['仅限本机使用'] : [])].join(' · ')}</p>
            {skill?.problem === undefined ? null : <p role="status">{skill.problem}</p>}
          </div>
          <div className={css.actions}>
            {skill === undefined ? <button className={css.button} type="button" disabled={busy || view === undefined || row.conflict}
              onClick={() => void prepareInstall(() => api.download(pin))}>{row.conflict ? '版本内容冲突' : '下载并安装'}</button> : <>
              <button className={css.button} type="button" disabled={busy} onClick={() => {
                if (window.confirm(`卸载 ${row.title} ${row.version}？`)) void update(async () => {
                  const next = await api.remove(pin)
                  refreshProjectKnowledgeLibrary()
                  return next
                })
              }}>卸载</button>
            </>}
          </div>
        </article>
      </Fragment>
    })}
    {install === undefined ? null : <KnowledgeInstallDialog preview={install} busy={busy} error={undefined}
      onCancel={() => void finishInstall(false)} onConfirm={() => void finishInstall(true)} />}
  </main>
}
