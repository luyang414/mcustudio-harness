import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { CodingView } from '@agent-desktop/desktop-protocol'
import {
  PROJECT_DETAIL_TEXT_LIMIT,
  type HardwareDraft, type KnowledgeHardwareTarget, type McuPartDetection, type ProjectDetailsPatch, type ProjectDetailsSaveResult,
} from '../../../src/project-details'
import { dshSessionId } from '../adapters/desktop-client/session-id'
import type { McuDesktopApi, ProjectInfo } from '../api'
import { ProjectKnowledgeSkillsCard } from './ProjectKnowledgeSkillsCard'
import { ProjectGeneratorCard } from './ProjectGeneratorCard'
import styles from './ProjectWorkspaceView.module.css'

interface ProjectHostView {
  hostInstanceId?: string
  snapshot?: { coding?: Pick<CodingView, 'workspaceId' | 'workspaceRoot'> & Partial<Pick<CodingView,
    'sessionId' | 'agentPreset' | 'permissionMode' | 'planMode'>> }
}

interface LocalProjectHost {
  getView(): Promise<ProjectHostView | undefined>
  onView?(listener: (view: ProjectHostView) => void): () => void
}

interface ActiveProject {
  root: string
  hostInstanceId: string | undefined
  workspaceId: string
  sessionId: string
}

type WorkspaceState =
  | { phase: 'loading' | 'inactive' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; overview: ProjectInfo; save: (patch: ProjectDetailsPatch, revision: string | null | undefined) => Promise<ProjectDetailsSaveResult>;
    signal: AbortSignal }

const emptyHardware: HardwareDraft = { part: '', packageName: '' }
const sourceLabels: Record<string, string> = {
  'project-config': '工程资料', 'keil-device': 'Keil 工程', 'iar-device': 'IAR 工程', 'embedded-skill': '构建回执',
}

function detectionText(detection: McuPartDetection | undefined): string | undefined {
  if (detection === undefined) return undefined
  if (detection.status === 'detected') {
    const detected = detection.detected
    return `工程识别到 ${detected.part}（${sourceLabels[detected.source] ?? detected.source} · ${detected.evidence}）。`
  }
  return detection.problem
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

function sameRoot(left: string, right: string): boolean {
  return left === right || (/^(?:[a-z]:[\\/]|\\\\)/iu.test(left)
    && left.replaceAll('/', '\\').toLowerCase() === right.replaceAll('/', '\\').toLowerCase())
}

function activeProject(view: ProjectHostView | undefined, sessionId: string): ActiveProject | undefined {
  const coding = view?.snapshot?.coding
  if (coding?.sessionId === undefined || dshSessionId(coding.workspaceId, coding.sessionId) !== sessionId) return undefined
  return { root: coding.workspaceRoot, hostInstanceId: view?.hostInstanceId,
    workspaceId: coding.workspaceId, sessionId: coding.sessionId }
}

function sameProject(current: ActiveProject | undefined, previous: ActiveProject): boolean {
  return current !== undefined && current.hostInstanceId === previous.hostInstanceId && sameRoot(previous.root, current.root)
}

export async function readProjectWorkspace(
  getView: LocalProjectHost['getView'],
  readOverview: McuDesktopApi['mcu']['projectInfo'],
  sessionId: string,
  signal: AbortSignal,
): Promise<{ overview: ProjectInfo; project: ActiveProject } | undefined> {
  const project = activeProject(await getView(), sessionId)
  if (signal.aborted || project === undefined) return undefined
  const overview = await readOverview()
  if (signal.aborted || !sameRoot(project.root, overview.root)) return undefined
  const latest = activeProject(await getView(), sessionId)
  if (signal.aborted || !sameProject(latest, project)) return undefined
  return { overview, project }
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== '' ? error.message : fallback
}

export function ProjectWorkspaceView({ sessionId }: { sessionId: string }) {
  return (
    <section className={styles.workspace} aria-label="工程" data-project-workspace="">
      <div className={styles.content}>
        <ProjectSession key={sessionId} sessionId={sessionId} />
      </div>
    </section>
  )
}

function ProjectSession({ sessionId }: { sessionId: string }) {
  const [state, setState] = useState<WorkspaceState>({ phase: 'loading' })

  const [revision, setRevision] = useState(0)
  const refresh = (): void => setRevision(current => current + 1)

  useLayoutEffect(() => {
    const host = (window as Window & { localDshHost?: LocalProjectHost }).localDshHost
    const api = window.mcuDesktop?.mcu
    if (host === undefined || api === undefined) {
      setState({ phase: 'error', message: '当前桌面版本未提供工程接口。' })
      return
    }

    let request: AbortController | undefined
    let project: ActiveProject | undefined

    async function load(host: LocalProjectHost, api: McuDesktopApi['mcu']): Promise<void> {
      request?.abort()
      const controller = new AbortController()
      const { signal } = controller
      request = controller
      setState({ phase: 'loading' })
      try {
        const result = await readProjectWorkspace(() => host.getView(), () => api.projectInfo(), sessionId, signal)
        if (signal.aborted) return
        if (result === undefined) {
          project = undefined
          setState({ phase: 'inactive' })
          return
        }
        project = result.project
        const { overview } = result
        setState({
          phase: 'ready', overview, signal,
          async save(patch, detailsRevision) {
            const latest = activeProject(await host.getView(), sessionId)
            if (signal.aborted || !sameProject(latest, result.project)) throw new Error('当前会话已切换，请重新读取工程。')
            return api.saveProjectDetails({
              projectRoot: overview.root, patch,
              ...(detailsRevision === undefined ? {} : { detailsRevision }),
            })
          },
        })
      } catch (error) {
        if (!signal.aborted) setState({ phase: 'error', message: errorMessage(error, '读取工程失败。') })
      }
    }

    const unsubscribe = host.onView?.(view => {
      const next = activeProject(view, sessionId)
      if (project !== undefined && sameProject(next, project)) return
      project = next
      if (next !== undefined) {
        void load(host, api)
      } else if (request !== undefined) {
        request.abort()
        request = undefined
        setState({ phase: 'inactive' })
      }
    })
    void load(host, api)
    return () => {
      request?.abort()
      unsubscribe?.()
    }
  }, [sessionId, revision])

  if (state.phase === 'ready') return <ProjectOverview workspace={state} refresh={refresh} />

  return (
    <>
      <header className={styles.header}>
        <h1>工程</h1>
        <button type="button" disabled={state.phase === 'loading'} onClick={refresh}>重新读取</button>
      </header>
      {state.phase === 'error' ? <p className={styles.error} role="alert">{state.message}</p> : (
        <p role="status">{state.phase === 'loading' ? '正在读取工程…' : '当前会话的工程尚未就绪。'}</p>
      )}
    </>
  )
}

interface DetailsEditor {
  opener: HTMLButtonElement
  draft: ProjectDetailsPatch
  revision: string | null | undefined
}

function ProjectOverview({ workspace, refresh }: {
  workspace: Extract<WorkspaceState, { phase: 'ready' }>
  refresh: () => void
}) {
  const { overview } = workspace
  const [details, setDetails] = useState<ProjectDetailsSaveResult>({
    ...overview.details,
    ...(overview.detailsRevision === undefined ? {} : { detailsRevision: overview.detailsRevision }),
  })
  const [editor, setEditor] = useState<DetailsEditor>()
  const [notice, setNotice] = useState<string>()
  const hardware = details.hardware ?? emptyHardware
  const detection = detectionText(overview.mcuDetection)

  return (
    <>
      <header className={styles.header}>
        <h1>{overview.displayName || '工程'}</h1>
        <div className={styles.actions}>
          <button type="button" onClick={refresh}>重新读取</button>
        </div>
      </header>
      {notice === undefined ? null : <p role="status">{notice}</p>}
      <section className={styles.card}>
        <h2>工程位置</h2>
        <dl className={styles.fields}>
          <dt>工程根</dt><dd><code>{overview.root}</code></dd>
        </dl>
      </section>
      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <h2>硬件目标</h2>
          <button type="button" onClick={event => setEditor({
            opener: event.currentTarget, draft: { hardware }, revision: details.detailsRevision,
          })}>核对料号与封装</button>
        </div>
        <dl className={styles.fields}>
          <dt>完整料号</dt><dd>{hardware.part || '尚未提供'}</dd>
          <dt>封装</dt><dd>{hardware.packageName || '待确认'}</dd>
        </dl>
        {hardware.part !== '' || detection === undefined ? null : <p className={styles.note}>{detection}</p>}
      </section>
      <ProjectGeneratorCard projectRoot={overview.root} />
      <ProjectKnowledgeSkillsCard key={overview.root} projectRoot={overview.root} />
      {editor === undefined ? null : (
        <ProjectDetailsDialog editor={editor} signal={workspace.signal} save={workspace.save}
          targets={overview.hardwareTargets ?? []} detection={overview.mcuDetection}
          onDismiss={() => setEditor(undefined)}
          onSaved={saved => {
            setDetails(saved)
            setEditor(undefined)
            setNotice('料号与封装已保存。')
          }} />
      )}
    </>
  )
}

function candidateKey(candidate: KnowledgeHardwareTarget): string {
  return `${candidate.part}\u001f${candidate.packageName}`
}

function ProjectDetailsDialog({ editor, signal, save, targets, detection, onDismiss, onSaved }: {
  editor: DetailsEditor
  signal: AbortSignal
  save: Extract<WorkspaceState, { phase: 'ready' }>['save']
  targets: readonly KnowledgeHardwareTarget[]
  detection?: McuPartDetection | undefined
  onDismiss: () => void
  onSaved: (details: ProjectDetailsSaveResult) => void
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
      if (!signal.aborted && dialog.current !== null) onSaved(result)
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
          <button type="submit" aria-disabled={busy}>{busy ? '正在保存…' : '保存到工程'}</button>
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
