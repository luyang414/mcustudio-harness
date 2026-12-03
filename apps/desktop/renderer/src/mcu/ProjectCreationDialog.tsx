import { useEffect, useRef, useState } from 'react'
import type {
  ProjectCreationApi,
  ProjectCreationRequest,
  ProjectCreationReceipt,
  ProjectCreationResult,
  StudioAssetSupport,
  StudioAssetRow,
} from '../../../src/project-creation-ui'
import css from './ProjectCreationDialog.module.css'

export interface CreationPrefill {
  readonly knowledge: StudioAssetRow
}

export interface ProjectCreationDialogProps {
  readonly open: boolean
  readonly assets: readonly StudioAssetRow[]
  readonly prefill?: CreationPrefill | undefined
  readonly api?: ProjectCreationApi | undefined
  readonly pickDirectory?: (() => Promise<string | null>) | undefined
  readonly onClose: () => void
  readonly onWarning?: ((message: string) => void) | undefined
  readonly onCreated: (receipt: ProjectCreationReceipt) => Promise<void>
}

export function studioAssetParts(row: StudioAssetRow | undefined): string[] {
  if (row === undefined) return []
  const target = row.target
  if (target !== undefined && Array.isArray(target['parts'])) return target['parts'].filter((value): value is string => typeof value === 'string')
  if (typeof target?.['part'] === 'string') return [target['part']]
  if (Array.isArray(target?.['part'])) return target['part'].filter((value): value is string => typeof value === 'string')
  return row.supports?.map(support => support.part) ?? []
}

export function templatesFor(
  assets: readonly StudioAssetRow[],
  knowledge: StudioAssetRow | undefined,
  part: string,
): StudioAssetRow[] {
  const sdk = knowledge?.contents?.sdk
  if (knowledge === undefined || sdk === undefined || part === '') return []
  return assets.filter(row => row.kind === 'project-template' && row.vendor === knowledge.vendor
    && row.localOnly !== true && row.conflict !== true && matchingSupports(row, sdk, part, knowledge.target?.['series']).length > 0)
}

export function studioVendorName(row: Pick<StudioAssetRow, 'vendor' | 'vendorDisplayName'>): string {
  return row.vendorDisplayName ?? row.vendor
}

export function studioAssetTitle(row: StudioAssetRow): string {
  const series = row.target?.['series']
  if (row.kind !== 'knowledge' || typeof series !== 'string' || series === '') return row.title
  const vendor = studioVendorName(row)
  const standard = `${vendor} ${series} 知识包`
  return row.title === `${series} 知识包` || row.title === `${vendor} ${series} MCU 知识库` ? standard : row.title
}

function isChip(row: StudioAssetRow): boolean {
  const category = row.category?.toLowerCase()
  const targetKind = row.target?.['kind']
  return row.kind === 'knowledge' && (category === undefined || category === 'mcu')
    && (targetKind === undefined || targetKind === 'mcu' || targetKind === 'mcu-series' || targetKind === 'mcu-device')
}

export function visibleStudioAssets(
  assets: readonly StudioAssetRow[],
  query: string,
  kind: 'all' | 'knowledge' | 'project-template',
  installedOnly: boolean,
): StudioAssetRow[] {
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean)
  return assets.filter(row => (row.kind === 'project-template' || isChip(row)) && (kind === 'all' || row.kind === kind)
    && (installedOnly ? row.installed === true : row.localOnly !== true)
    && terms.every(term => {
      const haystack = [row.title, studioAssetTitle(row), row.vendor, studioVendorName(row), row.category, row.assetId, row.target?.['series'], ...row.tags,
        ...(row.supports ?? []).flatMap(support => [support.series, support.part]),
        ...studioAssetParts(row)].join(' ').toLowerCase()
      return haystack.includes(term)
    }))
}

export function canCreateFromKnowledge(assets: readonly StudioAssetRow[], row: StudioAssetRow): boolean {
  return canUseKnowledgeForCreation(row) && studioAssetParts(row).some(part => templatesFor(assets, row, part).length > 0)
}

export function canUseKnowledgeForCreation(row: StudioAssetRow): boolean {
  return isChip(row) && row.localOnly !== true && row.conflict !== true && row.contents?.sdk !== undefined
}

function matchingSupports(
  template: StudioAssetRow, sdk: NonNullable<NonNullable<StudioAssetRow['contents']>['sdk']>, part: string, series: unknown,
): readonly StudioAssetSupport[] {
  return (template.supports ?? []).filter(support => support.part.toUpperCase() === part.toUpperCase()
    && (typeof series !== 'string' || support.series === series) && support.sdkVersion === sdk.version && (sdk.libraries?.includes(support.library) ?? true)
    && (sdk.toolchains?.includes(support.toolchain) ?? true))
}

function rowKey(row: StudioAssetRow): string {
  return `${row.assetId}@${row.version}`
}

function latestVersionOfFirstAsset(rows: readonly StudioAssetRow[]): StudioAssetRow | undefined {
  const assetId = rows[0]?.assetId
  return rows.filter(row => row.assetId === assetId)
    .sort((left, right) => right.version.localeCompare(left.version, undefined, { numeric: true }))[0]
}

export function creationBlocker(input: {
  readonly api: ProjectCreationApi | undefined
  readonly knowledge: StudioAssetRow | undefined
  readonly template: StudioAssetRow | undefined
  readonly support: StudioAssetSupport | undefined
  readonly projectPath: string
}): string | undefined {
  if (input.api === undefined) return '当前桌面未提供新建工程接口。'
  if (input.knowledge === undefined) return '请先选择可用芯片与知识包。'
  if (input.template === undefined) return '请先选择工程模板。'
  if (input.support === undefined) return '当前组合没有可用的库与工具链，请更换型号或模板。'
  if (input.projectPath === '') return '请先选择保存位置并填写工程名称。'
  return undefined
}

export function projectPathPreview(parent: string, name: string): string {
  if (parent === '' || name.trim() === '') return ''
  const separator = parent.includes('\\') ? '\\' : '/'
  return `${parent.replace(/[\\/]+$/u, '')}${separator}${name}`
}

export async function createFromForm(
  api: Pick<ProjectCreationApi, 'preview' | 'create' | 'cancelPreview'>,
  request: ProjectCreationRequest,
): Promise<ProjectCreationResult & { readonly retryProjectRules?: RetryProjectRules }> {
  const result = await api.preview(request)
  if (result.status !== 'ok') return result
  const { previewId } = result.preview
  let created = false
  try {
    const creation = await api.create(previewId)
    created = creation.status === 'ok'
    if (creation.status === 'ok' && creation.canRetryProjectRules === true) {
      return { ...creation, retryProjectRules: () => api.create(previewId) }
    }
    return creation
  } finally {
    if (!created) await api.cancelPreview(previewId).catch(() => undefined)
  }
}

type RetryProjectRules = () => Promise<ProjectCreationResult>

interface CreatedProjectView {
  readonly receipt: ProjectCreationReceipt
  readonly awaitingOpen?: true
  readonly openError?: string
  readonly retryProjectRules?: RetryProjectRules | undefined
}

/** 展示创建后新增的警告，打开失败时保留回执供重试。 */
export async function openCreatedProject(
  receipt: ProjectCreationReceipt,
  openProject: (receipt: ProjectCreationReceipt) => Promise<void>,
  warnings: readonly string[] = [],
): Promise<CreatedProjectView> {
  if (warnings.some(warning => !receipt.warnings.includes(warning))) {
    return { receipt: { ...receipt, warnings: [...new Set([...receipt.warnings, ...warnings])] }, awaitingOpen: true }
  }
  try {
    await openProject(receipt)
    return { receipt }
  } catch (cause) {
    return { receipt, openError: cause instanceof Error ? cause.message : String(cause) }
  }
}

export function ProjectCreationReceiptView({ receipt }: { receipt: ProjectCreationReceipt }) {
  return <section className={css.receipt} aria-label="创建回执">
    <h3>工程已创建</h3>
    <p>{receipt.projectRoot}</p>
    <p className={css.muted}>{receipt.template.templateId} {receipt.template.version} · {receipt.knowledge.skillId} {receipt.knowledge.version}</p>
    <p className={css.muted}>SDK {receipt.sdk.version} · {receipt.toolchain} · {receipt.files.length} 个文件</p>
    {receipt.knowledge.license === undefined ? null : <p className={css.muted}>许可：{receipt.knowledge.license}</p>}
    <h4>生成文件</h4>
    <ul>{receipt.files.map(file => <li key={file}>{file}</li>)}</ul>
    {receipt.warnings.length === 0 ? null : <>
      <h4>警告</h4>
      <ul>{receipt.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>
    </>}
  </section>
}

export function ProjectCreationDialog({ open, assets, prefill, api, pickDirectory, onClose, onCreated, onWarning }: ProjectCreationDialogProps) {
  const prefillKey = prefill === undefined ? '' : rowKey(prefill.knowledge)
  const [vendor, setVendor] = useState('')
  const [knowledgeId, setKnowledgeId] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [part, setPart] = useState('')
  const [library, setLibrary] = useState<StudioAssetSupport['library']>()
  const [toolchain, setToolchain] = useState<StudioAssetSupport['toolchain']>()
  const [parent, setParent] = useState('')
  const [name, setName] = useState('')
  const [buildAfterCreate, setBuildAfterCreate] = useState(true)
  const [initializeGit, setInitializeGit] = useState(true)
  const [created, setCreated] = useState<CreatedProjectView>()
  const receipt = created?.receipt
  const openError = created?.openError
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const dialogRef = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (!open) return
    const dialog = dialogRef.current
    if (dialog !== null && !dialog.open) dialog.showModal()
    return () => { if (dialog?.open) dialog.close() }
  }, [open])

  const chips = assets.filter(canUseKnowledgeForCreation)
  const vendors = new Map(chips.map(row => [row.vendor, studioVendorName(row)]))
  const preferredVendor = prefill?.knowledge.vendor
  const effectiveVendor = vendors.has(vendor) ? vendor
    : preferredVendor !== undefined && vendors.has(preferredVendor) ? preferredVendor : vendors.keys().next().value ?? ''
  const knowledgeRows = chips.filter(row => row.vendor === effectiveVendor)
  const knowledge = knowledgeRows.find(row => rowKey(row) === knowledgeId)
    ?? knowledgeRows.find(row => rowKey(row) === prefillKey) ?? latestVersionOfFirstAsset(knowledgeRows)
  const parts = [...new Set(studioAssetParts(knowledge))]
  const effectivePart = parts.includes(part) ? part
    : parts.find(value => templatesFor(assets, knowledge, value).length > 0) ?? parts[0] ?? ''
  const templateRows = templatesFor(assets, knowledge, effectivePart)
  const templateAssetIds = new Set(templateRows.map(row => row.assetId))
  const onlyTemplate = templateAssetIds.size === 1 ? latestVersionOfFirstAsset(templateRows) : undefined
  const template = templateRows.find(row => rowKey(row) === templateId)
    ?? (onlyTemplate?.templateKind === 'reference' ? undefined : onlyTemplate)
  const sdk = knowledge?.contents?.sdk
  const supports = sdk === undefined ? [] : (template === undefined ? templateRows : [template])
    .flatMap(row => matchingSupports(row, sdk, effectivePart, knowledge?.target?.['series']))
  const libraries = [...new Set(supports.map(support => support.library))]
  const preferredSupports = supports.filter(support => support.toolchain === 'MDK-ARM')
  const defaultSupports = preferredSupports.length > 0 ? preferredSupports : supports
  const defaultLibrary = defaultSupports.find(support => support.library === 'HAL')?.library ?? defaultSupports[0]?.library
  const effectiveLibrary = library !== undefined && libraries.includes(library) ? library
    : defaultLibrary
  const librarySupports = supports.filter(support => support.library === effectiveLibrary)
  const toolchains = [...new Set(librarySupports.map(support => support.toolchain))]
  const effectiveToolchain = toolchain !== undefined && toolchains.includes(toolchain) ? toolchain
    : toolchains.includes('MDK-ARM') ? 'MDK-ARM' : toolchains[0]
  const support = template === undefined ? undefined : librarySupports.find(row => row.toolchain === effectiveToolchain)
  const projectPath = projectPathPreview(parent, name)

  useEffect(() => {
    if (!open) return
    setBuildAfterCreate(true)
    setInitializeGit(true)
    setCreated(undefined)
    setError(undefined)
    setBusy(false)
    busyRef.current = false
    setVendor(preferredVendor ?? '')
    setKnowledgeId(prefill?.knowledge === undefined ? '' : rowKey(prefill.knowledge))
    setTemplateId('')
    setPart('')
    setLibrary(undefined)
    setToolchain(undefined)
    setParent('')
    setName('')
  }, [open, prefillKey])

  if (!open) return null

  const clearError = () => setError(undefined)

  const resetTemplate = () => {
    setTemplateId('')
    setLibrary(undefined)
    setToolchain(undefined)
    clearError()
  }

  const doCreate = async () => {
    if (busyRef.current) return
    const blocker = creationBlocker({ api, knowledge, template, support, projectPath })
    if (blocker !== undefined) { setError(blocker); return }
    if (api === undefined || knowledge === undefined || template === undefined || support === undefined) return
    busyRef.current = true
    setBusy(true)
    setError(undefined)
    try {
      const result = await createFromForm(api, {
        parentDirectory: parent, projectName: name,
        template: { templateId: template.assetId, version: template.version, contentFingerprint: template.contentFingerprint },
        knowledge: { skillId: knowledge.skillId ?? knowledge.assetId, version: knowledge.version, contentFingerprint: knowledge.contentFingerprint },
        part: support.part, package: support.packageName, series: support.series,
        library: support.library, toolchain: support.toolchain, buildAfterCreate, initializeGit,
      })
      if (result.status !== 'ok') { setError(result.message); return }
      const warnings = onWarning === undefined ? result.warnings : result.warnings.filter(warning => warning !== result.gitWarning)
      const view = await openCreatedProject(result.receipt, onCreated, warnings)
      setCreated({ ...view, retryProjectRules: result.retryProjectRules })
      if (result.gitWarning !== undefined) onWarning?.(result.gitWarning)
      if (view.awaitingOpen !== true && view.openError === undefined) onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const retryRules = async () => {
    if (created?.retryProjectRules === undefined || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(undefined)
    try {
      const result = await created.retryProjectRules()
      if (result.status !== 'ok') { setError(result.message); return }
      setCreated({
        ...created,
        receipt: { ...result.receipt, warnings: result.warnings },
        retryProjectRules: result.canRetryProjectRules === true ? created.retryProjectRules : undefined,
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const openProject = async () => {
    if (receipt === undefined || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(undefined)
    try {
      const view = await openCreatedProject(receipt, onCreated)
      setCreated({ ...view, retryProjectRules: created?.retryProjectRules })
      if (view.openError === undefined) onClose()
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return <dialog ref={dialogRef} className={css.dialog} aria-labelledby="project-creation-title"
    onCancel={event => {
      event.preventDefault()
      if (!busyRef.current) onClose()
    }}
    onClick={event => {
      if (event.target === dialogRef.current && !busyRef.current) onClose()
    }}>
      <header className={css.header}>
        <h2 id="project-creation-title">新建工程</h2>
        <button type="button" className={css.close} onClick={onClose} disabled={busy} aria-label="关闭">×</button>
      </header>
      {receipt === undefined ? <>
      <div className={css.sections}>
        <fieldset className={css.section}>
          <legend className={css.legend}>资源</legend>
          <div className={css.grid}>
            <label>厂商<select value={effectiveVendor} disabled={busy || vendors.size === 0} onChange={event => {
            setVendor(event.currentTarget.value)
            setKnowledgeId('')
            setPart('')
            resetTemplate()
          }}>
            {vendors.size === 0 && <option value="">暂无可用厂商</option>}
            {[...vendors].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>
          <label>芯片<select value={knowledge === undefined ? '' : rowKey(knowledge)} disabled={busy || knowledgeRows.length === 0}
            onChange={event => {
              setKnowledgeId(event.currentTarget.value)
              setPart('')
              resetTemplate()
            }}>
            {knowledgeRows.length === 0 && <option value="">暂无可用芯片</option>}
            {knowledgeRows.map(row => <option key={rowKey(row)} value={rowKey(row)}>
              {studioAssetTitle(row)} {row.version}{row.installed === true ? ' · 已安装' : ''}
            </option>)}
          </select></label>
          <label>具体型号<select value={effectivePart} disabled={busy || parts.length === 0} onChange={event => {
            setPart(event.currentTarget.value)
            resetTemplate()
          }}>
            {parts.length === 0 && <option value="">请先选择芯片</option>}
            {parts.map(value => <option key={value} value={value}>{value}</option>)}
          </select></label>
        </div>
        </fieldset>
        <fieldset className={css.section}>
          <legend className={css.legend}>配置</legend>
          <div className={css.grid}>
            <label>工程模板<select value={template === undefined ? '' : rowKey(template)} disabled={busy || templateRows.length === 0}
            onChange={event => { setTemplateId(event.currentTarget.value); clearError() }}>
            {template === undefined && <option value="" disabled>{templateRows.length > 0 ? '请选择工程模板'
              : effectivePart === '' ? '请先选择型号' : '当前型号没有可用的工程模板'}</option>}
            {templateRows.map(row => <option key={rowKey(row)} value={rowKey(row)}>
              {row.title} {row.version} · {row.templateKind === 'reference' ? '参考工程' : '基础工程'}
            </option>)}
          </select></label>
          <label>库类型<select value={effectiveLibrary ?? ''} disabled={busy || libraries.length === 0} onChange={event => {
            setLibrary(libraries.find(value => value === event.currentTarget.value))
            setToolchain(undefined)
            clearError()
          }}>
            {libraries.length === 0 && <option value="">暂无可用库</option>}
            {libraries.map(value => <option key={value} value={value}>{value}</option>)}
          </select></label>
          <label>工具链<select value={effectiveToolchain ?? ''} disabled={busy || toolchains.length === 0} onChange={event => {
            setToolchain(toolchains.find(value => value === event.currentTarget.value))
            clearError()
          }}>
            {toolchains.length === 0 && <option value="">暂无可用工具链</option>}
            {toolchains.map(value => <option key={value} value={value}>{value}</option>)}
          </select></label>
        </div>
        </fieldset>
        <fieldset className={css.section}>
          <legend className={css.legend}>位置</legend>
          <div className={css.grid}>
            <label>保存位置<div className={css.pathRow}><input value={parent} readOnly placeholder="选择保存位置" />
            <button type="button" className={css.button} disabled={busy || pickDirectory === undefined}
              onClick={() => { void pickDirectory?.().then(value => {
                if (value !== null) { setParent(value); clearError() }
              }).catch(cause => setError(cause instanceof Error ? cause.message : String(cause))) }}>选择</button></div></label>
            <label>工程名称<input value={name} disabled={busy} onChange={event => { setName(event.currentTarget.value); clearError() }} placeholder="例如 MyProject" /></label>
          </div>
        </fieldset>
      </div>
        <details className={css.details}>
          <summary className={css.detailsSummary}>
            <span className={css.detailsLabel}>资源摘要</span>
            <span className={css.detailsHint}>{[
              `SDK ${sdk?.version ?? '待匹配'}`,
              knowledge === undefined ? '' : studioVendorName(knowledge),
              knowledge?.license === undefined ? '' : '含许可条款',
            ].filter(Boolean).join(' · ')}</span>
          </summary>
          <dl className={css.summary}>
            {projectPath === '' ? null : <><dt>工程路径</dt><dd className={css.path}>{projectPath}</dd></>}
            <dt>SDK</dt><dd>{sdk?.version ?? '待匹配'}</dd>
            <dt>来源</dt><dd>{knowledge === undefined ? '—' : studioVendorName(knowledge)}</dd>
            <dt>分发</dt><dd>{knowledge?.distribution ?? '—'}</dd>
            <dt>许可</dt><dd>{knowledge?.license ?? '未声明'}</dd>
            <dt>器件 Pack</dt><dd>{knowledge?.contents?.devicePacks.map(pack => `${pack.id} ${pack.version}`).join('、') || '未随包提供'}</dd>
            <dt>模板前置</dt><dd>{support?.devicePack ?? '按工具链检查'}</dd>
            {!knowledge?.contents?.documents.length ? null : <>
              <dt>资料</dt><dd>{(knowledge?.contents?.documents ?? []).map(doc => `${doc.title}${doc.version === undefined ? '' : ` ${doc.version}`}`).join('、')}</dd>
            </>}
          </dl>
        </details>
        <div className={css.options}>
          <label><input type="checkbox" checked={initializeGit} disabled={busy}
            onChange={event => setInitializeGit(event.currentTarget.checked)} />初始化 Git 仓库</label>
          <label><input type="checkbox" checked={buildAfterCreate} disabled={busy}
            onChange={event => setBuildAfterCreate(event.currentTarget.checked)} />创建后让助手编译一次</label>
        </div>
        {error === undefined ? null : <p role="alert">{error}</p>}
        <footer className={css.footer}>
          <button type="button" className={css.button} disabled={busy} onClick={onClose}>取消</button>
          <button type="button" className={css.primary} disabled={busy} aria-label="创建工程" onClick={() => void doCreate()}>
            {busy ? '正在创建…' : '创建'}
          </button>
        </footer>
      </> : <>
        <ProjectCreationReceiptView receipt={receipt} />
        {openError === undefined ? null : <p role="alert">已创建但打开失败：{openError}</p>}
        {error === undefined ? null : <p role="alert">{error}</p>}
        <footer className={css.footer}>
          {created?.retryProjectRules === undefined ? null
            : <button type="button" className={css.button} disabled={busy} onClick={() => void retryRules()}>重试登记</button>}
          {created?.awaitingOpen === true || openError !== undefined
            ? <button type="button" className={css.primary} disabled={busy} onClick={() => void openProject()}>
              {openError === undefined ? '打开工程' : '重试打开'}
            </button>
            : <button type="button" className={css.primary} onClick={onClose}>完成</button>}
        </footer>
      </>}
  </dialog>
}
