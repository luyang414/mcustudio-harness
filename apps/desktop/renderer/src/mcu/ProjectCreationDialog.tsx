import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  ProjectCreationApi,
  ProjectCreationPreview,
  ProjectCreationReceipt,
  ProjectCreationRequest,
  ProjectCreationResult,
  StudioAssetRow,
} from '../../../src/project-creation-ui'
import css from './ProjectCreationDialog.module.css'

export interface CreationPrefill {
  readonly template?: StudioAssetRow
  readonly knowledge?: StudioAssetRow
}

export interface ProjectCreationDialogProps {
  readonly open: boolean
  readonly assets: readonly StudioAssetRow[]
  readonly prefill?: CreationPrefill | undefined
  readonly api?: ProjectCreationApi | undefined
  readonly pickDirectory?: (() => Promise<string | null>) | undefined
  readonly onClose: () => void
  readonly onCreated: (receipt: ProjectCreationReceipt) => Promise<void>
}

export function studioAssetParts(row: StudioAssetRow | undefined): string[] {
  if (row === undefined) return []
  const target = row.target
  if (target !== undefined && Array.isArray(target['parts'])) return target['parts'].filter((value): value is string => typeof value === 'string')
  return row.supports?.map(support => support.part) ?? []
}

export function templatesFor(
  assets: readonly StudioAssetRow[],
  knowledge: StudioAssetRow | undefined,
  part: string,
): StudioAssetRow[] {
  return assets.filter(row => row.kind === 'project-template' && (knowledge === undefined || row.vendor === knowledge.vendor)
    && (part === '' || (row.supports ?? []).some(support => support.part.toUpperCase() === part.toUpperCase())))
}

export function knowledgeForTemplate(
  assets: readonly StudioAssetRow[],
  template: StudioAssetRow | undefined,
  part: string,
): StudioAssetRow[] {
  return assets.filter(row => row.kind === 'knowledge' && (template === undefined || row.vendor === template.vendor)
    && (part === '' || studioAssetParts(row).some(value => value.toUpperCase() === part.toUpperCase())))
}

export function visibleStudioAssets(
  assets: readonly StudioAssetRow[],
  query: string,
  kind: 'all' | 'knowledge' | 'project-template',
  installedOnly: boolean,
): StudioAssetRow[] {
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean)
  return assets.filter(row => (kind === 'all' || row.kind === kind)
    && (!installedOnly || row.installed === true)
    && terms.every(term => {
      const haystack = [row.title, row.vendor, row.category, row.assetId, ...row.tags,
        ...(row.supports ?? []).flatMap(support => [support.series, support.part]),
        ...studioAssetParts(row)].join(' ').toLowerCase()
      return haystack.includes(term)
    }))
}

export function creationPrefill(row: StudioAssetRow): CreationPrefill {
  return row.kind === 'project-template' ? { template: row } : { knowledge: row }
}

function defaultSupport(template: StudioAssetRow | undefined) {
  return template?.supports?.[0]
}

export function projectCreationFailureMessage(result: ProjectCreationResult): string {
  if (result.status === 'ok') return ''
  return result.message
}

/** 打开失败保留同一回执，调用方只重试打开，不重新生成。 */
export async function openCreatedProject(
  receipt: ProjectCreationReceipt,
  openProject: (receipt: ProjectCreationReceipt) => Promise<void>,
): Promise<{ readonly receipt: ProjectCreationReceipt; readonly openError?: string }> {
  try {
    await openProject(receipt)
    return { receipt }
  } catch (cause) {
    return { receipt, openError: cause instanceof Error ? cause.message : String(cause) }
  }
}

export function creationCanSubmit(busy: boolean, preview: ProjectCreationPreview | undefined): boolean {
  return !busy && preview !== undefined
}

export async function loadProjectCreationReceipt(
  api: Pick<ProjectCreationApi, 'readReceipt'> | undefined,
  projectRoot: string,
): Promise<ProjectCreationReceipt | null> {
  if (api === undefined) return null
  try {
    return await api.readReceipt(projectRoot)
  } catch {
    return null
  }
}

export function ProjectCreationReceiptView({ receipt }: { receipt: ProjectCreationReceipt }) {
  return <section className={css.receipt} aria-label="创建回执">
    <h3>工程已创建</h3>
    <p>{receipt.projectRoot}</p>
    <p className={css.muted}>{receipt.template.templateId} {receipt.template.version} · {receipt.knowledge.skillId} {receipt.knowledge.version}</p>
    <p className={css.muted}>SDK {receipt.sdk.version} · {receipt.toolchain} · {receipt.files.length} 个文件</p>
    {receipt.knowledge.license === undefined ? null : <p className={css.muted}>许可：{receipt.knowledge.license}</p>}
    <ul>{receipt.files.map(file => <li key={file}>{file}</li>)}</ul>
    {receipt.warnings.length === 0 ? null : <ul>{receipt.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>}
  </section>
}

export function ProjectCreationDialog({ open, assets, prefill, api, pickDirectory, onClose, onCreated }: ProjectCreationDialogProps) {
  const prefillKey = [prefill?.template?.assetId, prefill?.template?.version, prefill?.knowledge?.assetId, prefill?.knowledge?.version].join('|')
  const [vendor, setVendor] = useState('')
  const [knowledgeId, setKnowledgeId] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [part, setPart] = useState('')
  const [library, setLibrary] = useState<'HAL' | 'LL'>('HAL')
  const [toolchain, setToolchain] = useState<ProjectCreationRequest['toolchain']>('MDK-ARM')
  const [parent, setParent] = useState('')
  const [name, setName] = useState('')
  const [preview, setPreview] = useState<ProjectCreationPreview>()
  const [receipt, setReceipt] = useState<ProjectCreationReceipt>()
  const [error, setError] = useState<string>()
  const [openError, setOpenError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  const vendors = useMemo(() => [...new Set(assets.map(row => row.vendor))], [assets])
  const knowledgeRows = useMemo(() => assets.filter(row => row.kind === 'knowledge' && (vendor === '' || row.vendor === vendor)), [assets, vendor])
  const knowledge = knowledgeRows.find(row => `${row.assetId}@${row.version}` === knowledgeId) ?? knowledgeRows[0]
  const parts = useMemo(() => [...new Set(studioAssetParts(knowledge))], [knowledge])
  const effectivePart = parts.includes(part) ? part : parts[0] ?? ''
  const templateRows = useMemo(() => templatesFor(assets, knowledge, effectivePart), [assets, knowledge, effectivePart])
  const template = templateRows.find(row => `${row.assetId}@${row.version}` === templateId) ?? templateRows[0]
  const support = defaultSupport(template)
  const effectiveLibrary = support?.library ?? library
  const effectiveToolchain = support?.toolchain ?? toolchain

  useEffect(() => {
    if (!open) return
    setPreview(undefined)
    setReceipt(undefined)
    setError(undefined)
    setOpenError(undefined)
    setBusy(false)
    busyRef.current = false
    const preferredVendor = prefill?.knowledge?.vendor ?? prefill?.template?.vendor ?? vendors[0] ?? ''
    setVendor(preferredVendor)
    const preferredKnowledge = prefill?.knowledge
    const preferredTemplate = prefill?.template
    setKnowledgeId(preferredKnowledge === undefined ? '' : `${preferredKnowledge.assetId}@${preferredKnowledge.version}`)
    setTemplateId(preferredTemplate === undefined ? '' : `${preferredTemplate.assetId}@${preferredTemplate.version}`)
    setPart(preferredKnowledge === undefined ? '' : studioAssetParts(preferredKnowledge)[0] ?? '')
    setLibrary(preferredTemplate?.supports?.[0]?.library ?? 'HAL')
    setToolchain(preferredTemplate?.supports?.[0]?.toolchain ?? 'MDK-ARM')
    setParent('')
    setName('')
  }, [open, prefillKey])

  if (!open) return null

  const selectVendor = (next: string) => {
    setVendor(next)
    setKnowledgeId('')
    setTemplateId('')
    setPart('')
    setPreview(undefined)
    setReceipt(undefined)
  }

  const selectKnowledge = (next: StudioAssetRow | undefined) => {
    setKnowledgeId(next === undefined ? '' : `${next.assetId}@${next.version}`)
    setPart(studioAssetParts(next)[0] ?? '')
    setTemplateId('')
    setPreview(undefined)
    setReceipt(undefined)
  }

  const selectTemplate = (next: StudioAssetRow | undefined) => {
    setTemplateId(next === undefined ? '' : `${next.assetId}@${next.version}`)
    const value = defaultSupport(next)
    if (value !== undefined) {
      setLibrary(value.library)
      setToolchain(value.toolchain)
    }
    setPreview(undefined)
    setReceipt(undefined)
  }

  const selectPart = (next: string) => {
    setPart(next)
    setTemplateId('')
    setPreview(undefined)
    setReceipt(undefined)
  }

  const close = () => {
    if (preview !== undefined && api !== undefined) void api.cancelPreview(preview.previewId).catch(() => undefined)
    onClose()
  }

  const doPreview = async () => {
    if (api === undefined) { setError('工程创建接口不可用。'); return }
    if (knowledge === undefined || template === undefined || support === undefined || parent === '' || name === '') {
      setError('请先补齐知识包、模板、型号、父目录和工程名称。')
      return
    }
    setBusy(true)
    setError(undefined)
    setOpenError(undefined)
    setReceipt(undefined)
    try {
      const result = await api.preview({
        parentDirectory: parent, projectName: name,
        template: { templateId: template.assetId, version: template.version, contentFingerprint: template.contentFingerprint },
        knowledge: { skillId: knowledge.skillId ?? knowledge.assetId, version: knowledge.version, contentFingerprint: knowledge.contentFingerprint },
        part: effectivePart, package: support.packageName, series: support.series,
        library: effectiveLibrary, toolchain: effectiveToolchain,
      })
      if (result.status === 'ok') setPreview(result.preview)
      else setError(result.message)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }

  const doCreate = async () => {
    if (api === undefined || preview === undefined || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(undefined)
    setOpenError(undefined)
    try {
      const result = await api.create(preview.previewId)
      if (result.status !== 'ok') { setPreview(undefined); setError(projectCreationFailureMessage(result)); return }
      setPreview(undefined)
      setReceipt(result.receipt)
      const opened = await openCreatedProject(result.receipt, onCreated)
      setOpenError(opened.openError)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const retryOpen = async () => {
    if (receipt === undefined || busyRef.current) return
    setBusy(true)
    setOpenError(undefined)
    try {
      const opened = await openCreatedProject(receipt, onCreated)
      setOpenError(opened.openError)
    } finally { setBusy(false) }
  }

  return <div className={css.backdrop} role="presentation">
    <section className={css.dialog} role="dialog" aria-modal="true" aria-labelledby="project-creation-title">
      <header className={css.header}>
        <h2 id="project-creation-title">新建工程</h2>
        <button type="button" className={css.close} onClick={close} aria-label="关闭">×</button>
      </header>
      {receipt === undefined ? <>
        <div className={css.grid}>
          <label>厂商<select value={vendor} onChange={event => selectVendor(event.currentTarget.value)}>
            {vendors.map(value => <option key={value} value={value}>{value}</option>)}
          </select></label>
          <label>器件知识<select value={knowledgeId || (knowledge === undefined ? '' : `${knowledge.assetId}@${knowledge.version}`)}
            onChange={event => selectKnowledge(knowledgeRows.find(row => `${row.assetId}@${row.version}` === event.currentTarget.value))}>
            {knowledgeRows.map(row => <option key={`${row.assetId}@${row.version}`} value={`${row.assetId}@${row.version}`}>
              {row.title} {row.version}{row.installed === true ? ' · 已安装' : ''}
            </option>)}
          </select></label>
          <label>具体型号<select value={effectivePart} onChange={event => selectPart(event.currentTarget.value)}>
            {parts.map(value => <option key={value} value={value}>{value}</option>)}
          </select></label>
          <label>工程模板<select value={templateId || (template === undefined ? '' : `${template.assetId}@${template.version}`)}
            onChange={event => selectTemplate(templateRows.find(row => `${row.assetId}@${row.version}` === event.currentTarget.value))}>
            {templateRows.map(row => <option key={`${row.assetId}@${row.version}`} value={`${row.assetId}@${row.version}`}>
              {row.title} {row.version} · {row.templateKind === 'reference' ? '参考工程' : '基础工程'}
            </option>)}
          </select></label>
          <label>库类型<input value={effectiveLibrary} readOnly /></label>
          <label>工具链<input value={effectiveToolchain} readOnly /></label>
          <label>父目录<div className={css.pathRow}><input value={parent} readOnly placeholder="选择父目录" />
            <button type="button" className={css.button} disabled={busy || pickDirectory === undefined}
              onClick={() => { void pickDirectory?.().then(value => { if (value !== null) { setParent(value); setPreview(undefined) } }) }}>选择</button></div></label>
          <label>工程名称<input value={name} onChange={event => { setName(event.currentTarget.value); setPreview(undefined) }} placeholder="例如 PY32F072E-Demo" /></label>
        </div>
        <div className={css.resources}>
          <p>SDK {preview?.sdk.version ?? knowledge?.contents?.sdk?.version ?? '待匹配'} · 来源 {knowledge?.vendor ?? '—'}</p>
          <p className={css.muted}>分发 {knowledge?.distribution ?? '—'} · 许可 {knowledge?.license ?? '未声明'}</p>
          <p className={css.muted}>器件 Pack {preview?.knowledge.contents?.devicePacks.map(pack => `${pack.id} ${pack.version}`).join('、')
            || knowledge?.contents?.devicePacks.map(pack => `${pack.id} ${pack.version}`).join('、') || '未随包提供'} · 模板前置 {support?.devicePack ?? '按工具链检查'}</p>
          {knowledge?.contents?.documents.length === 0 ? null : <p className={css.muted}>资料：{(knowledge?.contents?.documents ?? []).map(doc => `${doc.title}${doc.version === undefined ? '' : ` ${doc.version}`}`).join('、')}</p>}
          {preview === undefined ? null : <>
            <p>{preview.projectRoot}</p>
            <p className={css.muted}>{preview.fileCount} 个文件 · {preview.planHash.slice(0, 18)}… · 有效期至 {new Date(preview.expiresAt).toLocaleTimeString()}</p>
            <ul>{preview.files.map(file => <li key={file}>{file}</li>)}</ul>
          </>}
        </div>
        {error === undefined ? null : <p role="alert">{error}</p>}
        <footer className={css.footer}>
          <button type="button" className={css.button} disabled={busy} onClick={close}>取消</button>
          <button type="button" className={css.button} disabled={busy || preview !== undefined} onClick={() => void doPreview()} aria-label="预览工程">
            {busy ? '正在准备…' : '预览'}
          </button>
          <button type="button" className={css.primary} disabled={busy || preview === undefined} onClick={() => void doCreate()}>
            {busy ? '正在创建…' : '创建'}
          </button>
        </footer>
      </> : <>
        <ProjectCreationReceiptView receipt={receipt} />
        {openError === undefined ? null : <p role="alert">已创建但打开失败：{openError}</p>}
        <footer className={css.footer}>
          {openError === undefined ? <button type="button" className={css.primary} onClick={close}>完成</button>
            : <button type="button" className={css.primary} disabled={busy} onClick={() => void retryOpen()}>重试打开</button>}
        </footer>
      </>}
    </section>
  </div>
}
