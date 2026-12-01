import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import {
  PROJECT_DETAIL_TEXT_LIMIT,
  type HardwareDraft, type KnowledgeHardwareTarget, type McuPartDetection, type ProjectDetailsPatch, type ProjectDetailsSaveResult,
} from '../../../src/project-details'
import type { DesktopView } from '@agent-desktop/desktop-protocol'
import type { ProjectInfo } from '../api'
import { ProjectKnowledgeSkillsCard } from './ProjectKnowledgeSkillsCard'
import { ProjectGeneratorCard } from './ProjectGeneratorCard'
import { ProjectCreationReceiptPanel } from './ProjectCreationReceiptPanel'
import { HardwareView } from './HardwareView'
import {
  invalidateProjectData, projectDataSnapshot, refreshProjectData, saveProjectDetails, updateProjectKnowledge, useProjectData,
} from './project-store'
import type { KnowledgeSkillsView } from '../../../src/knowledge-skills-contract'
import '../styles/mcu-theme.css'
import styles from './ProjectWorkspaceView.module.css'

const emptyHardware: HardwareDraft = { part: '', packageName: '' }
const sourceLabels: Record<string, string> = {
  'project-config': '工程资料', 'keil-device': 'Keil 工程', 'iar-device': 'IAR 工程', 'embedded-skill': '构建回执',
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

function hardwareCandidates(targets: readonly KnowledgeHardwareTarget[]): readonly KnowledgeHardwareTarget[] {
  const seen = new Set<string>()
  return targets.filter(target => {
    const key = `${target.part}\u0000${target.packageName}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** DSH workspace roots can differ in slash style; compare them the same way as session evidence. */
function sameProjectRoot(left: string, right: string): boolean {
  const normalize = (value: string): string => value.replaceAll('/', '\\').replace(/\\+$/u, '').toLowerCase()
  return normalize(left) === normalize(right)
}

/** Right-sidebar project panel. It follows the window project, not the selected session. */
export function ProjectPanelView({ sessionId }: { sessionId?: string }) {
  const state = useProjectData()
  const signalRef = useRef<AbortController>()
  const activeWorkspaceRef = useRef('')
  const [section, setSection] = useState<'engineering' | 'hardware'>('engineering')
  const [refreshToken, setRefreshToken] = useState(0)

  useLayoutEffect(() => {
    const controller = new AbortController()
    signalRef.current = controller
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
  const part = hardware?.part || detectedPart(overview?.mcuDetection) || overview?.displayName || '当前工程'
  const packageName = hardware?.packageName || '封装待确认'
  const knowledge = state.phase === 'ready' ? knowledgeLabel(state.data.knowledge.project) : knowledgeLabel(undefined)
  const refresh = (): void => {
    refreshProjectData(true)
    setRefreshToken(value => value + 1)
  }

  return (
    <section className={`${styles.workspace} mcu-panel`} aria-label="项目">
      <header className={styles.panelHeader}>
        <div className={styles.identity}>
          <strong className={styles.partNumber} title={part}>{part}</strong>
          <span className={styles.identityMeta} title={`${packageName} · ${knowledge}`}>{packageName} · {knowledge}</span>
        </div>
        <button type="button" className={styles.refresh} onClick={refresh}>重新读取</button>
      </header>
      <nav className={styles.sectionTabs} aria-label="项目视图">
        <button type="button" data-active={section === 'engineering'} aria-pressed={section === 'engineering'}
          onClick={() => setSection('engineering')}>工程</button>
        <button type="button" data-active={section === 'hardware'} aria-pressed={section === 'hardware'}
          onClick={() => setSection('hardware')}>硬件</button>
      </nav>
      <div className={styles.body}>
        {state.phase === 'loading' ? <p className={styles.status} role="status">正在读取当前工程…</p>
          : state.phase === 'error' ? (
            <div className={styles.state} role="alert">
              <p className={styles.error}>{state.message}</p>
              <button type="button" onClick={refresh}>重新读取</button>
            </div>
          ) : section === 'hardware' ? (
            <div className={styles.hardwareBody}>
              <HardwareView key={state.data.overview.root} projectRoot={state.data.overview.root}
                revision={state.data.overview.detailsRevision} sessionId={sessionId} refreshToken={refreshToken} />
            </div>
          ) : (
            <div className={styles.engineeringBody}>
              <ProjectOverview
                overview={state.data.overview}
                knowledge={state.data.knowledge}
                save={(patch, revision) => saveProjectDetails({
                  projectRoot: state.data.overview.root,
                  patch,
                  ...(revision === undefined ? {} : { detailsRevision: revision }),
                })}
                signal={signalRef.current?.signal ?? new AbortController().signal}
                onKnowledgeChange={next => updateProjectKnowledge(state.data.overview.root, next)}
              />
            </div>
          )}
      </div>
    </section>
  )
}

interface DetailsEditor {
  opener: HTMLButtonElement
  draft: ProjectDetailsPatch
  revision: string | null | undefined
}

function ProjectOverview({ overview, knowledge, save, signal, onKnowledgeChange }: {
  overview: ProjectInfo
  knowledge?: KnowledgeSkillsView | undefined
  save: (patch: ProjectDetailsPatch, revision: string | null | undefined) => Promise<ProjectDetailsSaveResult>
  signal: AbortSignal
  onKnowledgeChange?: ((view: KnowledgeSkillsView) => void) | undefined
}) {
  const [details, setDetails] = useState<ProjectDetailsSaveResult>({
    ...overview.details,
    ...(overview.detailsRevision === undefined ? {} : { detailsRevision: overview.detailsRevision }),
  })
  const [editor, setEditor] = useState<DetailsEditor>()
  const [notice, setNotice] = useState<string>()

  useEffect(() => {
    if (editor !== undefined) return
    setDetails({
      ...overview.details,
      ...(overview.detailsRevision === undefined ? {} : { detailsRevision: overview.detailsRevision }),
    })
  }, [editor, overview.details, overview.detailsRevision])
  const hardware = details.hardware ?? emptyHardware
  const detection = detectionText(overview.mcuDetection)

  async function pinKnowledge(candidate: KnowledgeHardwareTarget): Promise<void> {
    if (knowledge?.project.some(pin => pin.skillId === candidate.skillId && pin.version === candidate.version
      && pin.contentFingerprint === candidate.contentFingerprint)) return
    const api = window.mcuDesktop?.mcu?.knowledgeSkills
    if (api === undefined) throw new Error('当前桌面版本未提供知识库锁定接口。')
    const view = await api.pin({
      projectRoot: overview.root,
      skillId: candidate.skillId,
      version: candidate.version,
      contentFingerprint: candidate.contentFingerprint,
    })
    onKnowledgeChange?.(view)
  }

  return (
    <>
      <section className={styles.section} aria-label="硬件目标">
        <div className={styles.sectionHeader}>
          <h2>硬件目标</h2>
          <button type="button" onClick={event => setEditor({
            opener: event.currentTarget, draft: { hardware }, revision: details.detailsRevision,
          })}>核对料号与封装</button>
        </div>
        <dl className={styles.facts}>
          <div><dt>完整料号</dt><dd className={styles.data}>{hardware.part || '尚未提供'}</dd></div>
          <div><dt>封装</dt><dd className={styles.data}>{hardware.packageName || '待确认'}</dd></div>
        </dl>
        {hardware.part !== '' || detection === undefined ? null : <p className={styles.note}>{detection}</p>}
        {notice === undefined ? null : <p className={styles.note} role="status">{notice}</p>}
      </section>
      <section className={styles.section} aria-label="工程位置">
        <h2>工程位置</h2>
        <code className={styles.path} title={overview.root}>{overview.root}</code>
      </section>
      <ProjectGeneratorCard projectRoot={overview.root} knowledge={knowledge} />
      <ProjectKnowledgeSkillsCard key={overview.root} projectRoot={overview.root} view={knowledge} onViewChange={onKnowledgeChange} />
      <ProjectCreationReceiptPanel projectRoot={overview.root} />
      {editor === undefined ? null : (
        <ProjectDetailsDialog editor={editor} signal={signal} save={save}
          targets={overview.hardwareTargets ?? []} detection={overview.mcuDetection}
          pinSkill={pinKnowledge}
          onDismiss={() => setEditor(undefined)}
          onSaved={(saved, message) => {
            setDetails(saved)
            setEditor(undefined)
            setNotice(message ?? '料号与封装已保存。')
          }} />
      )}
    </>
  )
}

function candidateKey(candidate: KnowledgeHardwareTarget): string {
  return `${candidate.part}\u001f${candidate.packageName}`
}

function ProjectDetailsDialog({ editor, signal, save, targets, detection, pinSkill, onDismiss, onSaved }: {
  editor: DetailsEditor
  signal: AbortSignal
  save: (patch: ProjectDetailsPatch, revision: string | null | undefined) => Promise<ProjectDetailsSaveResult>
  targets: readonly KnowledgeHardwareTarget[]
  detection?: McuPartDetection | undefined
  pinSkill?: ((candidate: KnowledgeHardwareTarget) => Promise<void>) | undefined
  onDismiss: () => void
  onSaved: (details: ProjectDetailsSaveResult, message?: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const titleId = useId()
  const { hardware } = editor.draft
  const candidates = hardwareCandidates(targets)
  const current = candidates.find(candidate => candidate.part === hardware.part && candidate.packageName === hardware.packageName)
  const exact = detection?.status === 'detected'
    ? candidates.filter(candidate => candidate.part.toLowerCase() === detection.detected.part.toLowerCase())
    : []
  const useSelect = candidates.length > 0 && (hardware.part === '' || current !== undefined)
  const [choice, setChoice] = useState(() => current !== undefined
    ? candidateKey(current)
    : exact.length === 1 ? candidateKey(exact[0]!) : '')
  const selected = candidates.find(candidate => candidateKey(candidate) === choice)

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
    if (saving.current || signal.aborted) return
    const data = new FormData(event.currentTarget)
    const field = (name: string): string => String(data.get(name) ?? '')
    const [part, packageName] = useSelect
      ? [selected?.part ?? '', selected?.packageName ?? '']
      : [field('part'), field('packageName')]
    if (part === '' || packageName === '') {
      setError('请选择完整料号并确认封装。')
      return
    }
    const patch: ProjectDetailsPatch = { hardware: { part, packageName } }
    saving.current = true
    setBusy(true)
    setError(undefined)
    try {
      const result = await save(patch, editor.revision)
      let message: string | undefined
      if (useSelect && selected !== undefined && pinSkill !== undefined) {
        try {
          await pinSkill(selected)
          message = '料号与封装已保存，知识包已自动锁定。'
        } catch (cause) {
          message = `料号与封装已保存，但知识包自动锁定失败：${errorMessage(cause, '未知错误')}`
        }
      }
      if (!signal.aborted && dialog.current !== null) onSaved(result, message)
    } catch (cause) {
      if (!signal.aborted) setError(errorMessage(cause, '保存工程资料失败。'))
    } finally {
      saving.current = false
      if (!signal.aborted && dialog.current !== null) setBusy(false)
    }
  }

  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} onCancel={event => {
      event.preventDefault()
      if (!saving.current) onDismiss()
    }}>
      <h2 id={titleId}>核对 MCU 料号与封装</h2>
      <p className={styles.note}>保存到 <code>mcustudio.json</code>。</p>
      <form onSubmit={event => { void submit(event) }}>
        <fieldset disabled={busy}>
          <div className={styles.formGrid}>
            {useSelect ? (
              <label>
                完整料号
                <select name="part" required value={choice} onChange={event => setChoice(event.currentTarget.value)}>
                  <option value="">请选择完整料号</option>
                  {candidates.map(candidate => (
                    <option key={`${candidate.skillId}\u0000${candidate.version}\u0000${candidateKey(candidate)}`} value={candidateKey(candidate)}>
                      {candidate.part} · {candidate.packageName}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <>
                <DetailField label="完整料号" name="part" value={hardware.part} />
                <DetailField label="封装" name="packageName" value={hardware.packageName} />
              </>
            )}
          </div>
          {useSelect ? (
            <p className={styles.note}>
              {selected === undefined ? '选择料号后从知识包自动带出封装。' : `封装：${selected.packageName}（来自 ${selected.skillId}@${selected.version}）`}
            </p>
          ) : null}
          {detection === undefined ? null : <p className={styles.note}>{detectionText(detection)}</p>}
          <p className={styles.note}>选错料号会导致引脚图、时钟和查询结果错误；封装必须与知识包一致。</p>
          <div className={styles.checks}>
            <label><input name="confirm" type="checkbox" required /> 我已核对芯片丝印与封装</label>
          </div>
        </fieldset>
        {error === undefined ? null : <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.actions}>
          <button type="submit" className={styles.primaryButton} aria-disabled={busy}>{busy ? '正在保存…' : '保存到工程'}</button>
          <button type="button" disabled={busy} onClick={onDismiss}>取消</button>
        </div>
      </form>
    </dialog>
  )
}

function DetailField({ label, name, value }: { label: string; name: string; value: string }) {
  return (
    <label>
      {label}
      <input name={name} defaultValue={value} maxLength={PROJECT_DETAIL_TEXT_LIMIT} />
    </label>
  )
}
