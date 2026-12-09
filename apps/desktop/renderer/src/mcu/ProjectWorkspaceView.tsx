import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { PROJECT_DETAIL_TEXT_LIMIT, PROJECT_LIBRARY_TYPES, type KnowledgeHardwareTarget, type McuPartDetection, type ProjectMetadataPatch } from '../../../src/project-details'
import type { DesktopView } from '@mcustudio/desktop-protocol'
import type { BoardImportApi, BoardImportDraft } from '../../../src/board-import/preview-contract'
import type { ProjectInfo } from '../api'
import { openKnowledgePackages } from './KnowledgePackagesPage'
import { HardwareView } from './HardwareView'
import { BoardImportDialog } from './BoardImportDialog'
import { Badge, Button, Field, Select, StatusPage, TabBar, TextInput } from '../ui'
import {
  invalidateProjectData, projectDataSnapshot, refreshProjectData, saveProjectDetails, useProjectData,
} from './project-store'
import type { KnowledgeSkillsView } from '../../../src/knowledge-skills-contract'
import '../styles/mcu-theme.css'
import styles from './ProjectWorkspaceView.module.css'

const sourceLabels: Record<string, string> = {
  'project-config': '工程资料', 'keil-device': 'Keil 工程', 'iar-device': 'IAR 工程', 'embedded-skill': '构建回执',
  'legacy-config': '旧版工程配置',
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== '' ? error.message : fallback
}

function detectionText(detection: McuPartDetection | undefined): string | undefined {
  if (detection === undefined) return undefined
  if (detection.status === 'detected') {
    const detected = detection.detected
    return `工程识别到 ${detected.part}（${sourceLabels[detected.source] ?? detected.source} · ${detected.evidence}）。`
  }
  return detection.problem
}

function detectedPart(detection: McuPartDetection | undefined): string | undefined {
  return detection?.status === 'detected' ? detection.detected.part : undefined
}

function knowledgeLabel(pins: KnowledgeSkillsView['project'] | undefined): string {
  if (pins === undefined) return '正在读取知识包'
  if (pins.length === 0) return '未锁定知识包'
  if (pins.length === 1) return `知识包 ${pins[0]!.version}`
  return `知识包 ${pins[0]!.version} 等 ${pins.length} 个`
}

/** DSH workspace roots can differ in slash style; compare them the same way as session evidence. */
function sameProjectRoot(left: string, right: string): boolean {
  const normalize = (value: string): string => value.replaceAll('/', '\\').replace(/\\+$/u, '').toLowerCase()
  return normalize(left) === normalize(right)
}

/** Right-sidebar project panel. It follows the window project, not the selected session. */
export function ProjectPanelView({ sessionId }: { sessionId?: string }) {
  const state = useProjectData()
  const activeWorkspaceRef = useRef('')
  const [section, setSection] = useState<'engineering' | 'hardware'>('engineering')
  const [refreshToken, setRefreshToken] = useState(0)

  useLayoutEffect(() => {
    const controller = new AbortController()
    refreshProjectData(false, true)
    const refreshActiveProject = (): void => { refreshProjectData(true) }
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') refreshActiveProject()
    }
    window.addEventListener('focus', refreshActiveProject)
    document.addEventListener('visibilitychange', onVisibility)
    const offConfig = window.mcuDesktop?.mcu.onProjectConfigChanged?.(() => {
      invalidateProjectData()
      void refreshProjectData(true)
    })
    // Startup can restore the session before Main finishes switching the window
    // to its workspace. Follow the active session's workspace root so the project
    // panel reloads instead of keeping the pre-restore/default project.
    const host = (window as unknown as {
      localDshHost?: {
        getView?: () => Promise<DesktopView>
        onView?: (listener: (view: DesktopView) => void) => () => void
      }
    }).localDshHost
    const accept = (view: DesktopView): void => {
      if (controller.signal.aborted || sessionId === undefined) return
      const coding = view.snapshot?.coding
      if (coding === undefined || `${coding.workspaceId}:${coding.sessionId}` !== sessionId) return
      const workspaceKey = `${view.hostInstanceId ?? ''}\u0000${coding.workspaceRoot}`
      if (activeWorkspaceRef.current === workspaceKey) return
      activeWorkspaceRef.current = workspaceKey
      const current = projectDataSnapshot()
      if (current.phase === 'ready' && sameProjectRoot(current.data.overview.root, coding.workspaceRoot)) return
      invalidateProjectData()
      void refreshProjectData(true)
    }
    void host?.getView?.().then(accept).catch(() => undefined)
    const offView = host?.onView?.(accept)
    return () => {
      controller.abort()
      offConfig?.()
      offView?.()
      window.removeEventListener('focus', refreshActiveProject)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [sessionId])

  const overview = state.phase === 'ready' ? state.data.overview : undefined
  const hardware = overview?.details?.hardware
  const title = overview?.displayName || '当前工程'
  const knowledge = state.phase === 'ready' ? knowledgeLabel(state.data.knowledge.project) : knowledgeLabel(undefined)
  const chip = hardware?.part || detectedPart(overview?.mcuDetection)
  const subtitle = [chip, hardware?.packageName, knowledge].filter(Boolean).join(' · ')
  const refresh = (): void => {
    refreshProjectData(true)
    setRefreshToken(value => value + 1)
  }

  return (
    <section className={`${styles.workspace} mcu-panel`} aria-label="项目">
      <header className={styles.panelHeader}>
        <div className={styles.identity}>
          <strong className={styles.partNumber} title={title}>{title}</strong>
          <span className={styles.identityMeta} title={subtitle}>{subtitle}</span>
        </div>
        <Button className={styles.refresh} size="sm" onClick={refresh}>重新读取</Button>
      </header>
      <TabBar
        className={styles.sectionTabs}
        ariaLabel="项目视图"
        value={section}
        onChange={id => setSection(id as 'engineering' | 'hardware')}
        items={[{ id: 'engineering', label: '工程' }, { id: 'hardware', label: '硬件' }]}
      />
      <div className={styles.body}>
        {state.phase === 'loading' ? <StatusPage kind="loading" title="正在读取" description="正在读取当前工程…" />
          : state.phase === 'error' ? (
            <StatusPage kind="error" title="读取失败" description={state.message}
              action={{ label: '重新读取', onClick: refresh }} />
          ) : section === 'hardware' ? (
            <ProjectHardware
              key={state.data.overview.root} overview={state.data.overview} knowledge={state.data.knowledge}
              sessionId={sessionId} refreshToken={refreshToken}
            />
          ) : (
            <div className={styles.engineeringBody}>
              <ProjectOverview
                key={state.data.overview.root}
                overview={state.data.overview}
                knowledge={state.data.knowledge}
                sessionId={sessionId}
              />
            </div>
          )}
      </div>
    </section>
  )
}

interface ProjectEditor {
  readonly opener: HTMLButtonElement
  readonly revision: string | null
}

export function ProjectHardware({ overview, knowledge, sessionId, refreshToken }: {
  overview: ProjectInfo
  knowledge: KnowledgeSkillsView
  sessionId: string | undefined
  refreshToken: number
}) {
  const api = typeof window === 'undefined' ? undefined : window.mcuDesktop?.mcu.boardImport
  const binding = overview.details?.boardBinding
  const [boardOpener, openBoard] = useState<HTMLButtonElement>()
  return <div className={styles.hardwareBody}>
    {api === undefined ? null : <section className={`${styles.sectionHeader} ${styles.boardHeader}`} aria-label="板卡资料">
      <span>{binding === undefined ? '板卡资料' : `${binding.name} · ${binding.revision} · ${binding.componentRef}`}</span>
      <Button size="sm" disabled={overview.detailsRevision === undefined} onClick={event => openBoard(event.currentTarget)}>
        {binding === undefined ? '关联板卡' : '重新导入'}
      </Button>
    </section>}
    <HardwareView projectRoot={overview.root} revision={overview.detailsRevision} sessionId={sessionId} refreshToken={refreshToken} />
    {boardOpener === undefined || api === undefined ? null : <ProjectBoardDialogs
      api={api} opener={boardOpener} overview={overview} knowledge={knowledge} sessionId={sessionId}
      onSaved={() => refreshProjectData(true)}
      onDismiss={() => openBoard(undefined)}
    />}
  </div>
}

export function ProjectBoardDialogs({ api, opener, overview, knowledge, sessionId, initialDraft, onSaved, onDismiss }: {
  api: BoardImportApi
  opener: HTMLButtonElement
  overview: ProjectInfo
  knowledge: KnowledgeSkillsView
  sessionId: string | undefined
  initialDraft?: BoardImportDraft
  onSaved(): void
  onDismiss(): void
}) {
  const [editor, setEditor] = useState<ProjectEditor>()
  return <>
    <BoardImportDialog api={api} opener={opener} overview={overview} initialDraft={initialDraft ?? null}
      onSaved={onSaved} onDismiss={onDismiss}
      onKnowledge={opener => {
        if (overview.detailsRevision !== undefined) setEditor({ opener, revision: overview.detailsRevision })
      }}
    />
    {editor === undefined ? null : <ProjectKnowledgeDialog
      editor={editor} overview={overview} pins={knowledge.project} installed={knowledge.installed}
      onDismiss={() => setEditor(undefined)}
      onLibrary={() => openKnowledgePackages(overview.details?.hardware?.part
        ? { part: overview.details.hardware.part, ...(sessionId === undefined ? {} : { sessionId }) }
        : undefined)}
    />}
  </>
}

function ProjectOverview({ overview, knowledge, sessionId }: {
  overview: ProjectInfo
  knowledge: KnowledgeSkillsView
  sessionId: string | undefined
}) {
  const [editor, setEditor] = useState<ProjectEditor>()
  const [infoEditor, setInfoEditor] = useState<ProjectEditor>()
  const [hookBusy, setHookBusy] = useState(false)
  const [hookError, setHookError] = useState('')
  const [clearingKnowledge, setClearingKnowledge] = useState(false)
  const [knowledgeError, setKnowledgeError] = useState('')
  const hook = overview.projectHook
  const toggleHook = async (): Promise<void> => {
    const api = window.mcuDesktop?.mcu
    if (hook?.revision === undefined || api?.setProjectHookEnabled === undefined) return
    setHookBusy(true)
    setHookError('')
    try {
      await api.setProjectHookEnabled({ projectRoot: overview.root, revision: hook.revision, enabled: hook.state !== 'enabled' })
      refreshProjectData(true)
    } catch (error) {
      setHookError(errorMessage(error, '无法更新工程检查器'))
    } finally {
      setHookBusy(false)
    }
  }
  const hardware = overview.details?.hardware
  const detection = overview.mcuDetection
  const part = hardware?.part || detectedPart(detection)
  const entries = overview.buildEntries ?? []
  const toolchains = [...new Set(entries.map(entry => entry.toolchain))]
  const metadata = overview.metadata
  const mcuPins = knowledge.project.filter(pin => pin.skillId.startsWith('kb-mcu-'))
  const missingPins = knowledge.project.filter(pin => !knowledge.installed.some(entry =>
    entry.skillId === pin.skillId && entry.version === pin.version
    && entry.contentFingerprint === pin.contentFingerprint && entry.problem === undefined))
  const revision = overview.detailsRevision
  const showLibrary = () => openKnowledgePackages(part ? { part, ...(sessionId === undefined ? {} : { sessionId }) } : undefined)
  const clearMissingKnowledge = async (): Promise<void> => {
    const api = window.mcuDesktop?.mcu
    if (api === undefined || missingPins.length === 0) return
    setClearingKnowledge(true)
    setKnowledgeError('')
    try {
      for (const pin of missingPins) await api.knowledgeSkills.unpin({ projectRoot: overview.root, skillId: pin.skillId })
      invalidateProjectData()
      await refreshProjectData(true)
    } catch (error) {
      setKnowledgeError(errorMessage(error, '清除失效知识包锁定失败。'))
    } finally {
      setClearingKnowledge(false)
    }
  }
  const openEditor = (opener: HTMLButtonElement): void => {
    if (revision !== undefined) setEditor({ opener, revision })
  }

  return <>
    <section className={styles.section} aria-label="工程信息">
      <div className={styles.sectionHeader}>
        <h2>工程信息</h2>
        <Button size="sm" disabled={revision === undefined} onClick={event => {
          if (revision !== undefined) setInfoEditor({ opener: event.currentTarget, revision })
        }}>编辑工程信息</Button>
      </div>
      <dl className={styles.facts}>
        <div><dt>位置</dt><dd className={styles.path} title={overview.root}>{overview.root}</dd></div>
        <div><dt>工具链</dt><dd>{metadata?.toolchain || toolchains.join(' / ') || '未识别'}</dd></div>
        {entries.length === 0 ? null : <div><dt>工程文件</dt><dd className={styles.data}>
          {entries.map(entry => <div key={entry.path}>{entry.path}</div>)}
        </dd></div>}
        {metadata?.library === undefined ? null : <div><dt>库类型</dt><dd>{metadata.library}</dd></div>}
        {metadata?.sdkVersion === undefined ? null : <div><dt>SDK 版本</dt><dd>{metadata.sdkVersion}</dd></div>}
        {metadata?.driverCopy === undefined ? null : <div><dt>驱动文件</dt>
          <dd className={styles.prose}>{metadata.driverCopy === 'all' ? '全量复制' : '按需复制'}</dd>
        </div>}
      </dl>
    </section>
    {infoEditor === undefined ? null : <ProjectInfoDialog editor={infoEditor} overview={overview} toolchains={toolchains}
      onDismiss={() => setInfoEditor(undefined)} />}
    {hook === undefined ? null : (
      <section className={styles.section} aria-label="工程检查器">
        <div className={styles.sectionHeader}>
          <h2>工程检查器</h2>
          {hook.revision === undefined ? null : <Button size="sm" disabled={hookBusy} onClick={() => void toggleHook()}>
            {hook.state === 'enabled' ? '停用检查器' : '启用检查器'}
          </Button>}
        </div>
        <p className={styles.note}>{hook.state === 'enabled' ? '写入文件后自动检查' : hook.state === 'disabled' ? '未启用' : '配置或脚本不可用'}</p>
        {hookError ? <p role="alert" className={styles.error}>{hookError}</p> : null}
      </section>
    )}
    <section className={styles.section} aria-label="硬件目标">
      <h2>硬件目标</h2>
      <dl className={styles.facts}>
        <div><dt>MCU 料号</dt><dd className={styles.data}>{part || '未识别'}</dd></div>
        <div><dt>封装</dt><dd className={styles.data}>{hardware?.packageName || '待确认'}</dd></div>
      </dl>
      {detection === undefined ? null : <p className={styles.note}>{detectionText(detection)}</p>}
      {detection?.status === 'conflict' ? <ul className={styles.evidence}>
        {detection.candidates.map(value => <li key={value.part}>{value.part} · {value.evidence}</li>)}
      </ul> : null}
    </section>
    <section className={styles.section} aria-label="知识包">
      <div className={styles.sectionHeader}>
        <h2>知识包</h2>
        {mcuPins.length === 0
          ? <Button size="sm" disabled={revision === undefined} onClick={event => openEditor(event.currentTarget)}>关联知识包</Button>
          : <Button size="sm" disabled={revision === undefined} onClick={event => openEditor(event.currentTarget)}>更换关联</Button>}
      </div>
      {knowledge.project.length === 0
        ? <p className={styles.note}>尚未关联知识包</p>
        : <ul className={styles.knowledgeList}>
          {knowledge.project.map(pin => {
            const installed = knowledge.installed.find(entry => entry.skillId === pin.skillId && entry.version === pin.version
              && entry.contentFingerprint === pin.contentFingerprint)
            const state = installed === undefined ? 'missing' : installed.problem === undefined ? 'ok' : 'invalid'
            return <li key={pin.skillId} className={styles.knowledgeItem}>
              <div className={styles.knowledgeHead}>
                <span className={styles.knowledgeTitle} title={installed?.title ?? pin.skillId}>{installed?.title ?? pin.skillId}</span>
                <Badge className={styles.knowledgeVersion}>v{pin.version}</Badge>
              </div>
              <div className={styles.knowledgeMeta}>
                <span className={styles.knowledgeStatus} data-state={state}>
                  {state === 'ok' ? '可用' : state === 'missing' ? '未安装' : '校验失败'}
                </span>
                <Button variant="ghost" size="sm" className={styles.knowledgeLink} onClick={showLibrary}>查看知识包</Button>
              </div>
            </li>
          })}
        </ul>}
      {missingPins.length === 0 ? null : <div className={styles.knowledgeFooter}>
        <span className={styles.note}>已卸载版本仍保留在工程锁中；工作区仍可打开，但这些知识包不会参与本轮。</span>
        <Button variant="ghost" size="sm" className={styles.knowledgeLink} disabled={clearingKnowledge}
          onClick={() => void clearMissingKnowledge()}>{clearingKnowledge ? '正在清除…' : '清除失效锁定'}</Button>
      </div>}
      {knowledge.project.length === 0 ? <div className={styles.knowledgeFooter}>
        <Button variant="ghost" size="sm" className={styles.knowledgeLink} onClick={showLibrary}>打开知识库</Button>
      </div> : null}
      {knowledge.lockProblem === undefined ? null : <p className={styles.error} role="alert">{knowledge.lockProblem}</p>}
      {knowledge.recoveryProblem === undefined ? null : <p className={styles.error} role="alert">{knowledge.recoveryProblem}</p>}
      {knowledgeError === '' ? null : <p className={styles.error} role="alert">{knowledgeError}</p>}
    </section>
    {editor === undefined ? null : <ProjectKnowledgeDialog
      editor={editor}
      overview={overview}
      pins={mcuPins}
      installed={knowledge.installed}
      onLibrary={() => { setEditor(undefined); showLibrary() }}
      onDismiss={() => setEditor(undefined)}
    />}
  </>
}

function ProjectInfoDialog({ editor, overview, toolchains, onDismiss }: {
  editor: ProjectEditor
  overview: ProjectInfo
  toolchains: readonly string[]
  onDismiss(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const saving = useRef(false)
  const title = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const fields = useId()
  const [initial] = useState(() => overview.metadata ?? {})
  const initialToolchain = initial.toolchain ?? (toolchains.length === 1 ? toolchains[0] : undefined)

  useLayoutEffect(() => {
    const element = dialog.current
    if (element === null) return
    element.showModal()
    return () => {
      element.close()
      if (editor.opener.isConnected) editor.opener.focus({ preventScroll: true })
    }
  }, [editor.opener])

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (saving.current) return
    const form = new FormData(event.currentTarget)
    const toolchain = form.get('toolchain')
    const library = form.get('library')
    const sdkVersion = String(form.get('sdkVersion') ?? '').trim()
    const driverCopy = form.get('driverCopy')
    if (initial.sdkVersion !== undefined && sdkVersion === '') {
      setError('请填写 SDK 版本。')
      return
    }
    const patch: ProjectMetadataPatch = {
      ...(typeof toolchain === 'string' && toolchains.includes(toolchain) && toolchain !== initial.toolchain ? { toolchain } : {}),
      ...(typeof library === 'string' && library !== '' && library !== initial.library ? { library } : {}),
      ...(sdkVersion === '' || sdkVersion === initial.sdkVersion ? {} : { sdkVersion }),
      ...((driverCopy === 'all' || driverCopy === 'need') && driverCopy !== initial.driverCopy ? { driverCopy } : {}),
    }
    if (Object.keys(patch).length === 0) { onDismiss(); return }
    saving.current = true
    setBusy(true)
    setError(undefined)
    try {
      await saveProjectDetails({ projectRoot: overview.root, patch: { project: patch }, detailsRevision: editor.revision })
      if (dialog.current !== null) onDismiss()
    } catch (cause) {
      if (dialog.current !== null) setError(errorMessage(cause, '保存工程信息失败。'))
    } finally {
      saving.current = false
      if (dialog.current !== null) setBusy(false)
    }
  }

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={title} onCancel={event => {
    event.preventDefault()
    if (!saving.current) onDismiss()
  }}>
    <h2 id={title}>编辑工程信息</h2>
    <form onSubmit={event => { void submit(event) }}>
      <fieldset disabled={busy}>
        <div className={styles.formGrid}>
          <Field label="工具链" htmlFor={`${fields}-toolchain`}>
            <Select id={`${fields}-toolchain`} name="toolchain" defaultValue={initialToolchain ?? ''} disabled={toolchains.length === 0}>
              <option value="" disabled>{toolchains.length === 0 ? '未检测到工程文件' : '选择工具链'}</option>
              {initialToolchain !== undefined && !toolchains.includes(initialToolchain)
                ? <option value={initialToolchain} disabled>{initialToolchain}</option> : null}
              {toolchains.map(value => <option value={value} key={value}>{value}</option>)}
            </Select>
          </Field>
          <Field label="库类型" htmlFor={`${fields}-library`}>
            <Select id={`${fields}-library`} name="library" defaultValue={initial.library ?? ''}>
              <option value="" disabled>选择库类型</option>
              {initial.library !== undefined && !PROJECT_LIBRARY_TYPES.some(value => value === initial.library)
                ? <option value={initial.library} disabled>{initial.library}</option> : null}
              {PROJECT_LIBRARY_TYPES.map(value => <option value={value} key={value}>{value}</option>)}
            </Select>
          </Field>
          <Field label="SDK 版本" htmlFor={`${fields}-sdk`}>
            <TextInput id={`${fields}-sdk`} name="sdkVersion" defaultValue={initial.sdkVersion ?? ''} maxLength={PROJECT_DETAIL_TEXT_LIMIT} required={initial.sdkVersion !== undefined} />
          </Field>
          <Field label="驱动文件" htmlFor={`${fields}-driver`}>
            <Select id={`${fields}-driver`} name="driverCopy" defaultValue={initial.driverCopy ?? ''}>
              <option value="" disabled>选择复制方式</option>
              <option value="all">全量复制</option>
              <option value="need">按需复制</option>
            </Select>
          </Field>
        </div>
        <p className={styles.note}>保存会更新 <code>mcustudio.json</code> 中的工程信息。更换实际工程文件、SDK 或驱动需要单独操作。</p>
      </fieldset>
      {error === undefined ? null : <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.actions}>
        <Button type="submit" variant="primary" disabled={busy}>{busy ? '正在保存…' : '保存'}</Button>
        <Button disabled={busy} onClick={onDismiss}>取消</Button>
      </div>
    </form>
  </dialog>
}

function candidateKey(target: KnowledgeHardwareTarget): string {
  return JSON.stringify([target.skillId, target.version, target.contentFingerprint, target.part, target.packageName])
}

function ProjectKnowledgeDialog({ editor, overview, pins, installed, onLibrary, onDismiss }: {
  editor: ProjectEditor
  overview: ProjectInfo
  pins: KnowledgeSkillsView['project']
  installed: KnowledgeSkillsView['installed']
  onLibrary(): void
  onDismiss(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const saving = useRef(false)
  const title = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const candidates = (overview.hardwareTargets ?? []).filter(value => value.skillId.startsWith('kb-mcu-'))
  const hardware = overview.details?.hardware
  const detection = overview.mcuDetection
  const identifiedPart = hardware?.part || detectedPart(detection)
  const matching = identifiedPart === undefined ? [] : candidates.filter(value =>
    value.part.toLowerCase() === identifiedPart.toLowerCase() && (!hardware?.packageName || value.packageName === hardware.packageName))
  const current = matching.find(value => pins.some(pin => pin.skillId === value.skillId && pin.version === value.version
    && pin.contentFingerprint === value.contentFingerprint))
  const unambiguous = new Set(matching.map(value => JSON.stringify([value.skillId, value.part, value.packageName]))).size === 1
  const inferred = current ?? (unambiguous ? matching.slice().sort((left, right) => right.version.localeCompare(left.version, 'en', { numeric: true }))[0] : undefined)
  const [choice, setChoice] = useState(() => inferred === undefined ? '' : candidateKey(inferred))
  const selected = candidates.find(value => candidateKey(value) === choice)
  const conflict = detection?.status === 'conflict'

  useLayoutEffect(() => {
    const element = dialog.current
    if (element === null) return
    element.showModal()
    return () => {
      element.close()
      if (editor.opener.isConnected) editor.opener.focus({ preventScroll: true })
    }
  }, [editor.opener])

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (saving.current || selected === undefined) return
    saving.current = true
    setBusy(true)
    setError(undefined)
    try {
      const api = window.mcuDesktop?.mcu
      if (api === undefined) throw new Error('工程关联接口不可用。')
      await api.associateProjectKnowledge({ projectRoot: overview.root, target: selected, detailsRevision: editor.revision })
      invalidateProjectData()
      void refreshProjectData(true)
      if (dialog.current !== null) onDismiss()
    } catch (cause) {
      if (dialog.current !== null) setError(errorMessage(cause, '关联知识包失败。'))
    } finally {
      saving.current = false
      if (dialog.current !== null) setBusy(false)
    }
  }

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={title} onCancel={event => {
    event.preventDefault()
    if (!saving.current) onDismiss()
  }}>
    <h2 id={title}>{pins.length === 0 ? '关联知识包' : '更换知识包关联'}</h2>
    <form onSubmit={event => { void submit(event) }}>
      <fieldset disabled={busy}>
        {candidates.length === 0 ? <p className={styles.note}>先在知识库安装支持当前芯片的知识包。</p> : <>
          <div className={styles.formGrid}>
            <label>知识包、料号与封装
              <select required value={choice} onChange={event => { setChoice(event.currentTarget.value); setError(undefined) }}>
                <option value="">选择已安装的知识包与完整料号</option>
                {candidates.map(value => {
                  const key = candidateKey(value)
                  const entry = installed.find(item => item.skillId === value.skillId && item.version === value.version)
                  return <option value={key} key={key}>
                    {value.part} · {value.packageName} · {entry?.title ?? value.skillId} {value.version}
                  </option>
                })}
              </select>
            </label>
          </div>
          <p className={styles.note}>确认后将料号、封装和知识包版本保存到 <code>mcustudio.json</code>。</p>
        </>}
        {conflict ? <p className={styles.note}>{detectionText(detection)}</p> : null}
      </fieldset>
      {error === undefined ? null : <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.actions}>
        {candidates.length === 0 ? <Button variant="primary" onClick={onLibrary}>打开知识库</Button>
          : <Button type="submit" variant="primary" disabled={busy || selected === undefined}>{busy ? '正在关联…' : '确认关联'}</Button>}
        <Button disabled={busy} onClick={onDismiss}>取消</Button>
      </div>
    </form>
  </dialog>
}
