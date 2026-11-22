import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import {
  PROJECT_DETAIL_LONG_TEXT_LIMIT, PROJECT_DETAIL_TEXT_LIMIT,
  type DeclarationDraft, type HardwareDraft, type ProjectDetails, type ProjectDetailsPatch,
} from '../../../src/project-details'
import { dshSessionId } from '../adapters/desktop-client/session-id'
import type { McuDesktopApi, ProjectInfo } from '../api'
import { KnowledgeBrowser } from './KnowledgeBrowser'
import { ProjectKnowledgeCard } from './ProjectKnowledgeCard'
import styles from './ProjectWorkspaceView.module.css'
import { ProjectBuildHistory, type OpenBuildDetails } from '../adapters/desktop-client/build-dock'

interface ProjectHostView {
  hostInstanceId?: string
  snapshot?: { coding?: { workspaceId: string; sessionId?: string; workspaceRoot: string } }
}

interface LocalProjectHost {
  getView(): Promise<ProjectHostView | undefined>
  onView?(listener: (view: ProjectHostView) => void): () => void
}

interface ActiveProject {
  root: string
  hostInstanceId: string | undefined
}

type WorkspaceState =
  | { phase: 'loading' | 'inactive' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; overview: ProjectInfo; save: (patch: ProjectDetailsPatch) => Promise<ProjectDetails>; signal: AbortSignal }

const emptyHardware: HardwareDraft = { part: '', packageName: '', board: '', note: '', wire: false, target: false }
const emptyDeclaration: DeclarationDraft = { sdk: '', hal: '', pack: '', macros: '', note: '' }

function sameRoot(left: string, right: string): boolean {
  return left === right || (/^(?:[a-z]:[\\/]|\\\\)/iu.test(left)
    && left.replaceAll('/', '\\').toLowerCase() === right.replaceAll('/', '\\').toLowerCase())
}

function activeProject(view: ProjectHostView | undefined, sessionId: string): ActiveProject | undefined {
  const coding = view?.snapshot?.coding
  if (coding?.sessionId === undefined || dshSessionId(coding.workspaceId, coding.sessionId) !== sessionId) return undefined
  return { root: coding.workspaceRoot, hostInstanceId: view?.hostInstanceId }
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

export function ProjectWorkspaceView({ sessionId, openDetails }: { sessionId: string; openDetails: OpenBuildDetails }) {
  return (
    <section className={styles.workspace} aria-label="工程" data-project-workspace="">
      <div className={styles.content}>
        <ProjectSession key={sessionId} sessionId={sessionId} openDetails={openDetails} />
      </div>
    </section>
  )
}

function ProjectSession({ sessionId, openDetails }: { sessionId: string; openDetails: OpenBuildDetails }) {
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
          async save(patch) {
            const latest = activeProject(await host.getView(), sessionId)
            if (signal.aborted || !sameProject(latest, result.project)) throw new Error('当前会话已切换，请重新读取工程。')
            return api.saveProjectDetails({ projectRoot: overview.root, patch })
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

  if (state.phase === 'ready') return <ProjectOverview workspace={state} refresh={refresh} sessionId={sessionId} openDetails={openDetails} />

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

function ProjectOverview({ workspace, refresh, sessionId, openDetails }: {
  workspace: Extract<WorkspaceState, { phase: 'ready' }>
  refresh: () => void
  sessionId: string
  openDetails: OpenBuildDetails
}) {
  const { overview } = workspace
  const [details, setDetails] = useState(overview.details)
  const [editor, setEditor] = useState<DetailsEditor>()
  const [notice, setNotice] = useState<string>()
  const [showKnowledge, setShowKnowledge] = useState(false)
  const [showBuildHistory, setShowBuildHistory] = useState(false)
  const knowledgePanel = useRef<HTMLDivElement>(null)
  const browseButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const hardware = details?.hardware ?? emptyHardware
  const declaration = details?.declaration ?? emptyDeclaration
  const configs = overview.configs ?? []
  const canEdit = overview.configError === undefined

  useLayoutEffect(() => {
    if (showKnowledge) knowledgePanel.current?.focus()
    else if (restoreFocus.current) browseButton.current?.focus()
    restoreFocus.current = showKnowledge
  }, [showKnowledge])

  if (showKnowledge) return (
    <div ref={knowledgePanel} tabIndex={-1}>
      <KnowledgeBrowser onBack={() => setShowKnowledge(false)} />
    </div>
  )

  return (
    <>
      <header className={styles.header}>
        <h1>{overview.displayName || '工程'}</h1>
        <div className={styles.actions}>
          <button ref={browseButton} type="button" onClick={() => setShowKnowledge(true)}>浏览知识库</button>
          <button type="button" onClick={refresh}>重新读取</button>
        </div>
      </header>
      {notice === undefined ? null : <p role="status">{notice}</p>}
      <details className={styles.card} onToggle={event => setShowBuildHistory(event.currentTarget.open)}>
        <summary>构建历史</summary>
        {showBuildHistory ? <ProjectBuildHistory sessionId={sessionId} openDetails={openDetails} /> : null}
      </details>
      <section className={styles.card}>
        <h2>工程位置</h2>
        <dl className={styles.fields}>
          <dt>工程根</dt><dd><code>{overview.root}</code></dd>
        </dl>
        {overview.configError === undefined ? null : <p className={styles.error} role="alert">{overview.configError}</p>}
      </section>
      <section className={styles.card}>
        <h2>构建配置</h2>
        {configs.length === 0 ? <p>{overview.configError === undefined ? '发起构建时识别入口。' : '构建配置不可用。'}</p> : (
          <ul className={styles.configs}>
            {configs.map(config => (
              <li key={config.id}>
                <h3>{config.displayName}{config.default ? ' · 默认' : ''}</h3>
                <dl className={styles.fields}>
                  <dt>修订</dt><dd>{config.revision}</dd>
                  <dt>原生入口</dt><dd><code>{config.entryPath}</code> · {config.entryType}</dd>
                  <dt>目标</dt><dd>{config.target}</dd>
                  <dt>工具链</dt><dd>{config.toolchain}</dd>
                  <dt>工作目录</dt><dd><code>{config.workdir}</code></dd>
                </dl>
              </li>
            ))}
          </ul>
        )}
        {overview.tool === undefined && overview.toolError === undefined ? null : (
          <dl className={styles.fields}>
            <dt>本机工具</dt>
            <dd>{overview.tool === undefined ? overview.toolError : <>{overview.tool.version}<small><code>{overview.tool.path}</code></small></>}</dd>
          </dl>
        )}
        {overview.externalRoots === undefined ? null : (
          <dl className={styles.fields}>
            <dt>外部监测根</dt>
            <dd>{overview.externalRoots.length === 0 ? '未登记' : overview.externalRoots.map(root => (
              <div key={root}><code>{root}</code></div>
            ))}</dd>
          </dl>
        )}
      </section>
      <section className={styles.card}>
        <div className={styles.cardHeader}>
          <h2>硬件目标</h2>
          <button type="button" disabled={!canEdit} onClick={event => setEditor({ opener: event.currentTarget, draft: { hardware } })}>核对目标信息</button>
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
          <button type="button" disabled={!canEdit} onClick={event => setEditor({ opener: event.currentTarget, draft: { declaration } })}>登记声明</button>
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
      <ProjectKnowledgeCard key={hardware.part} projectRoot={overview.root} />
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
