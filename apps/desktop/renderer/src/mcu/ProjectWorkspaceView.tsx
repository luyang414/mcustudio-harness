import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { CodingKnowledgeAction, CodingKnowledgeResult, CodingView } from '@agent-desktop/desktop-protocol'
import {
  PROJECT_DETAIL_LONG_TEXT_LIMIT, PROJECT_DETAIL_TEXT_LIMIT,
  type DeclarationDraft, type HardwareDraft, type ProjectDetails, type ProjectDetailsPatch,
} from '../../../src/project-details'
import { dshSessionId } from '../adapters/desktop-client/session-id'
import type { McuDesktopApi, ProjectInfo } from '../api'
import { ProjectKnowledgeSkillsCard } from './ProjectKnowledgeSkillsCard'
import { KnowledgeEvidenceView } from './KnowledgeEvidenceView'
import styles from './ProjectWorkspaceView.module.css'

interface ProjectHostView {
  hostInstanceId?: string
  snapshot?: { coding?: Pick<CodingView, 'workspaceId' | 'workspaceRoot'> & Partial<Pick<CodingView,
    'sessionId' | 'agentPreset' | 'permissionMode' | 'planMode' | 'messages'>> }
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
  | { phase: 'ready'; overview: ProjectInfo; save: (patch: ProjectDetailsPatch) => Promise<ProjectDetails>;
    knowledge: (action: CodingKnowledgeAction) => Promise<CodingKnowledgeResult>; signal: AbortSignal }

const emptyHardware: HardwareDraft = { part: '', packageName: '', board: '', note: '', wire: false, target: false }
const emptyDeclaration: DeclarationDraft = { sdk: '', hal: '', pack: '', macros: '', note: '' }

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
  const [coding, setCoding] = useState<NonNullable<ProjectHostView['snapshot']>['coding']>()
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
        const result = await readProjectWorkspace(async () => {
          const view = await host.getView()
          if (!signal.aborted) setCoding(activeProject(view, sessionId) === undefined ? undefined : view?.snapshot?.coding)
          return view
        }, () => api.projectInfo(), sessionId, signal)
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
          async save(patch) {
            const latest = activeProject(await host.getView(), sessionId)
            if (signal.aborted || !sameProject(latest, result.project)) throw new Error('当前会话已切换，请重新读取工程。')
            return api.saveProjectDetails({ projectRoot: overview.root, patch })
          },
          async knowledge(action) {
            const latest = activeProject(await host.getView(), sessionId)
            if (signal.aborted || latest?.hostInstanceId === undefined || !sameProject(latest, result.project)) {
              throw new Error('当前会话已切换，请重新读取工程。')
            }
            const response = await api.knowledge({ ...action, context: {
              hostInstanceId: latest.hostInstanceId, workspaceId: latest.workspaceId, sessionId: latest.sessionId,
            } })
            if (signal.aborted) throw new Error('当前会话已切换，请重新读取工程。')
            return response
          },
        })
      } catch (error) {
        if (!signal.aborted) setState({ phase: 'error', message: errorMessage(error, '读取工程失败。') })
      }
    }

    const unsubscribe = host.onView?.(view => {
      const next = activeProject(view, sessionId)
      setCoding(next === undefined ? undefined : view.snapshot?.coding)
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

  if (state.phase === 'ready') return <ProjectOverview workspace={state} refresh={refresh} coding={coding} />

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
}

function ProjectOverview({ workspace, refresh, coding }: {
  workspace: Extract<WorkspaceState, { phase: 'ready' }>
  refresh: () => void
  coding: NonNullable<ProjectHostView['snapshot']>['coding']
}) {
  const { overview } = workspace
  const [details, setDetails] = useState(overview.details)
  const [editor, setEditor] = useState<DetailsEditor>()
  const [notice, setNotice] = useState<string>()
  const hardware = details?.hardware ?? emptyHardware
  const declaration = details?.declaration ?? emptyDeclaration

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
          <button type="button" onClick={event => setEditor({ opener: event.currentTarget, draft: { hardware } })}>核对目标信息</button>
        </div>
        <dl className={styles.fields}>
          <dt>完整料号</dt><dd>{hardware.part || '尚未提供'}</dd>
          <dt>封装</dt><dd>{hardware.packageName || '待确认'}</dd>
          <dt>板卡版本</dt><dd>{hardware.board || '尚未提供'}</dd>
          <dt>UART 接线</dt><dd>{hardware.wire ? '用户已登记核对' : '尚未核对'}</dd>
          <dt>硬件适用范围</dt><dd>{hardware.target ? '用户已登记确认' : '尚未确认'}</dd>
          {hardware.note === '' ? null : <><dt>更正依据</dt><dd>{hardware.note}</dd></>}
        </dl>
      </section>
      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <h2>SDK / Pack 声明</h2>
          <button type="button" onClick={event => setEditor({ opener: event.currentTarget, draft: { declaration } })}>登记声明</button>
        </div>
        <dl className={styles.fields}>
          <dt>SDK 发布版</dt><dd>{declaration.sdk || '尚未提供'}</dd>
          <dt>HAL 组件版</dt><dd>{declaration.hal || '尚未提供'}</dd>
          <dt>工程声明 Pack</dt><dd>{declaration.pack || '尚未提供'}</dd>
          <dt>构建宏</dt><dd>{declaration.macros || '尚未登记'}</dd>
          {declaration.note === '' ? null : <><dt>声明依据</dt><dd>{declaration.note}</dd></>}
        </dl>
        <p className={styles.note}>实际使用的 SDK、Pack 与宏以构建输入和日志为准。</p>
      </section>
      <ProjectKnowledgeSkillsCard key={overview.root} projectRoot={overview.root}
        preview={coding?.agentPreset === 'mcu' && coding.permissionMode !== undefined && coding.permissionMode !== 'read-only'
          && coding.planMode !== true ? workspace.knowledge : undefined} />
      <SessionKnowledgeEvidence messages={coding?.messages} run={workspace.knowledge} />
      {editor === undefined ? null : (
        <ProjectDetailsDialog editor={editor} signal={workspace.signal} save={workspace.save}
          onDismiss={() => setEditor(undefined)}
          onSaved={saved => {
            setDetails(saved)
            setEditor(undefined)
            setNotice(editor.draft.hardware === undefined ? 'SDK / Pack 声明已保存。' : '硬件目标信息已保存。')
          }} />
      )}
    </>
  )
}

function SessionKnowledgeEvidence({ messages, run }: {
  messages: CodingView['messages'] | undefined
  run: Extract<WorkspaceState, { phase: 'ready' }>['knowledge']
}) {
  const queries = (messages ?? []).flatMap(message => message.blocks.flatMap(block =>
    block.type === 'tool-call' && block.name === 'knowledge_query' && block.knowledgeEvidence !== undefined
      ? [{ id: `${message.id}:${block.id}`, evidence: block.knowledgeEvidence, request: block.args }] : []))
  if (queries.length === 0) return null
  return (
    <section className={styles.card}>
      <h2>当前会话的知识查询证据</h2>
      {queries.slice(-10).reverse().map(({ id, request, evidence }) => (
        <details key={id}>
          <summary>{evidence.pin.skillId}@{evidence.pin.version} · {request.slice(0, 120)}</summary>
          <KnowledgeEvidenceView evidence={evidence} read={(evidenceRef, offset) =>
            run({ kind: 'source', binding: 'session', pin: evidence.pin, evidenceRef,
              ...(offset === undefined ? {} : { offset }) })} />
        </details>
      ))}
    </section>
  )
}

function ProjectDetailsDialog({ editor, signal, save, onDismiss, onSaved }: {
  editor: DetailsEditor
  signal: AbortSignal
  save: (patch: ProjectDetailsPatch) => Promise<ProjectDetails>
  onDismiss: () => void
  onSaved: (details: ProjectDetails) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const titleId = useId()
  const { hardware, declaration } = editor.draft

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
    const patch: ProjectDetailsPatch = hardware === undefined
      ? { declaration: { sdk: field('sdk'), hal: field('hal'), pack: field('pack'), macros: field('macros'), note: field('note') } }
      : { hardware: {
          part: field('part'), packageName: field('packageName'), board: field('board'), note: field('note'),
          wire: data.has('wire'), target: data.has('target'),
        } }
    saving.current = true
    setBusy(true)
    setError(undefined)
    try {
      const result = await save(patch)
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
      <h2 id={titleId}>{hardware === undefined ? '登记 SDK / Pack 声明' : '核对硬件目标与 UART 接线'}</h2>
      <p className={styles.note}>保存到 <code>mcustudio.json</code>。</p>
      <form onSubmit={event => { void submit(event) }}>
        <fieldset disabled={busy}>
          <div className={styles.formGrid}>
            {hardware === undefined ? (
              <>
                <DetailField label="SDK 发布版" name="sdk" value={declaration?.sdk ?? ''} />
                <DetailField label="HAL 组件版" name="hal" value={declaration?.hal ?? ''} />
                <DetailField label="工程声明 Pack" name="pack" value={declaration?.pack ?? ''} />
                <DetailField label="构建宏" name="macros" value={declaration?.macros ?? ''} long />
                <DetailField label="声明依据" name="note" value={declaration?.note ?? ''} long />
              </>
            ) : (
              <>
                <DetailField label="完整料号" name="part" value={hardware.part} />
                <DetailField label="封装" name="packageName" value={hardware.packageName} />
                <DetailField label="板卡版本" name="board" value={hardware.board} />
                <DetailField label="更正依据" name="note" value={hardware.note} long />
              </>
            )}
          </div>
          {hardware === undefined ? null : (
            <div className={styles.checks}>
              <label><input name="target" type="checkbox" defaultChecked={hardware.target} /> 已确认硬件适用范围</label>
              <label><input name="wire" type="checkbox" defaultChecked={hardware.wire} /> 已核对 UART 接线、共地与电平</label>
            </div>
          )}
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

function DetailField({ label, name, value, long = false }: { label: string; name: string; value: string; long?: boolean }) {
  return (
    <label>
      {label}
      <input name={name} defaultValue={value} maxLength={long ? PROJECT_DETAIL_LONG_TEXT_LIMIT : PROJECT_DETAIL_TEXT_LIMIT} />
    </label>
  )
}
