import { useEffect, useId, useRef, useState } from 'react'
import type { CodingActionContext, CodingBoardBindingProposal, CodingBoardImportView } from '@mcustudio/desktop-protocol'
import type { BoardImportApi, BoardImportDraft, BoardImportReview } from '../../../src/board-import/preview-contract'
import { bindDesktopView } from '../adapters/desktop-client/binding'
import { dshSessionId } from '../adapters/desktop-client/session-id'
import type { LocalDshBridge } from '../adapters/desktop-client/transport'
import { Button, Checkbox, Disclosure } from '../ui'
import { BoardImportChanges } from './BoardImportDialog'
import { ProjectBoardDialogs } from './ProjectWorkspaceView'
import { invalidateProjectData, projectDataSnapshot, refreshProjectData, useProjectData } from './project-store'
import styles from './ProjectWorkspaceView.module.css'

interface ActivePreview {
  readonly context: CodingActionContext
  readonly preview: CodingBoardImportView
  readonly canSave: boolean
}

const bindingProposal = (view: CodingBoardImportView) => view.status === 'ready' ? view.bindingProposal : undefined

export function SessionBoardImport({ sessionId }: { sessionId: string }) {
  const [active, setActive] = useState<ActivePreview>()
  const desktop = typeof window === 'undefined' ? undefined : window.mcuDesktop
  const host = typeof window === 'undefined' ? undefined
    : (window as Window & { localDshHost?: Pick<LocalDshBridge, 'getView' | 'onView'> }).localDshHost
  const api = desktop?.mcu.boardImport
  useEffect(() => {
    if (host === undefined || api === undefined) return
    const binding = bindDesktopView(host, {
      accept(view) {
        const coding = view.snapshot?.coding
        const hostInstanceId = view.hostInstanceId
        const preview = coding?.boardImport
        if (coding === undefined || hostInstanceId === undefined || preview === undefined
          || preview.status === 'ready' && preview.savedBinding !== undefined
          || view.snapshot?.session.status !== 'ready' || dshSessionId(coding.workspaceId, coding.sessionId) !== sessionId) {
          setActive(undefined)
          return
        }
        const canSave = coding.permissionMode !== 'read-only' && !coding.planMode
        setActive(previous => {
          if (previous?.context.hostInstanceId === hostInstanceId && previous.preview.id === preview.id
            && bindingProposal(previous.preview)?.id === bindingProposal(preview)?.id) {
            return previous.canSave === canSave ? previous : { ...previous, canSave }
          }
          return { context: { hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId }, preview, canSave }
        })
      },
      reportError: () => setActive(undefined),
    })
    return binding.dispose
  }, [api, host, sessionId])

  if (active === undefined || api === undefined || dshSessionId(active.context.workspaceId, active.context.sessionId) !== sessionId) return null
  return <SessionBoardPreview key={JSON.stringify([active.context.hostInstanceId, active.preview.id, bindingProposal(active.preview)?.id])}
    active={active} api={api} sessionId={sessionId} />
}

function SessionBoardPreview({ api, active, sessionId }: { api: BoardImportApi; active: ActivePreview; sessionId: string }) {
  const [open, setOpen] = useState<{ opener: HTMLButtonElement; draft: BoardImportDraft }>()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [error, setError] = useState<string>()
  const mounted = useRef(false)
  const state = useProjectData()
  const { preview, context } = active
  const proposal = bindingProposal(preview)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  async function openPreview(opener: HTMLButtonElement) {
    setBusy(true)
    setError(undefined)
    try {
      await refreshProjectData(true)
      if (!mounted.current) return
      const project = projectDataSnapshot()
      if (project.phase !== 'ready' || project.data.overview.detailsRevision === undefined) throw new Error('无法读取当前工程资料。')
      const { root, detailsRevision } = project.data.overview
      const draft = await api.sessionDraft({ projectRoot: root, detailsRevision, id: preview.id, context })
      if (!mounted.current) {
        void api.discard({ projectRoot: root, id: draft.id }).catch(() => undefined)
        return
      }
      setOpen({ opener, draft })
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : '无法打开网表预览。')
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  if (saved && open === undefined) return null
  if (proposal !== undefined && !dismissed) {
    return <SessionBoardConfirmation api={api} active={active} proposal={proposal} onDismiss={() => setDismissed(true)}
      onSaved={() => setSaved(true)} />
  }
  return <div className={styles.sessionBoardPreview}>
    {preview.status === 'error' ? <span role="status">{preview.fileName} · {preview.message}</span> : <>
      <span className={styles.sessionBoardPreviewInfo} role="status">
        <code title={preview.fileName}>{preview.fileName}</code>
        <span>{preview.componentCount} 个器件 · {preview.netCount} 个网络</span>
      </span>
      <Button size="sm" variant="ghost" disabled={busy || open !== undefined || !active.canSave}
        onClick={event => void openPreview(event.currentTarget)}>关联板卡</Button>
    </>}
    {error === undefined ? null : <span role="alert">{error}</span>}
    {open !== undefined && state.phase === 'ready' && state.data.overview.root === open.draft.projectRoot
      ? <ProjectBoardDialogs api={api} opener={open.opener} sessionId={sessionId} overview={state.data.overview}
        knowledge={state.data.knowledge} initialDraft={open.draft} onDismiss={() => setOpen(undefined)} onSaved={() => {
          setSaved(true)
          invalidateProjectData()
          void refreshProjectData(true)
        }} /> : null}
  </div>
}

function SessionBoardConfirmation({ active, api, proposal, onDismiss, onSaved }: {
  active: ActivePreview
  api: BoardImportApi
  proposal: CodingBoardBindingProposal
  onDismiss(): void
  onSaved(): void
}) {
  const [draft, setDraft] = useState<BoardImportDraft>()
  const [review, setReview] = useState<BoardImportReview>()
  const [scopeConfirmed, setScopeConfirmed] = useState(false)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<string>()
  const titleId = useId()
  const lifetime = useRef<AbortController | null>(null)
  const { hostInstanceId, workspaceId, sessionId } = active.context
  const { id: previewId, fileName } = active.preview
  const { id: proposalId, detailsRevision, componentRef, target, boardName, boardRevision } = proposal

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    let opened: BoardImportDraft | undefined
    const discard = (item: BoardImportDraft) => void api.discard({ projectRoot: item.projectRoot, id: item.id }).catch(() => undefined)
    async function prepare() {
      try {
        const project = await window.mcuDesktop?.mcu.projectInfo()
        if (controller.signal.aborted) return
        if (project === undefined) throw new Error('无法读取当前工程资料。')
        const projectRoot = project.root
        const item = await api.sessionDraft({
          projectRoot, detailsRevision, id: previewId, proposalId, context: { hostInstanceId, workspaceId, sessionId },
        })
        if (controller.signal.aborted) {
          discard(item)
          return
        }
        opened = item
        setDraft(item)
        setReview(item.review)
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '无法核对板卡确认卡。')
      } finally {
        if (!controller.signal.aborted) setBusy(false)
      }
    }
    void prepare()
    return () => {
      controller.abort()
      if (opened !== undefined) discard(opened)
    }
  }, [api, hostInstanceId, workspaceId, sessionId, previewId, proposalId, detailsRevision])

  async function checkOrSave(checked: boolean, confirm: boolean) {
    const signal = lifetime.current?.signal
    const previewToken = review?.previewToken
    if (signal === undefined || signal.aborted || draft === undefined || busy || !active.canSave
      || confirm && (!checked || previewToken === undefined)) return
    setBusy(true)
    setError(undefined)
    setScopeConfirmed(checked)
    try {
      const value = await api.review({
        projectRoot: draft.projectRoot, detailsRevision, id: draft.id, componentRef, target,
        boardName, boardRevision, scopeConfirmed: checked,
        ...(confirm && previewToken !== undefined ? { confirm: true, previewToken } : { confirm: false }),
      })
      if (signal.aborted) return
      if (confirm && value.saved === undefined) throw new Error('未收到板卡保存回执。')
      setReview(value)
      if (value.saved !== undefined) {
        onSaved()
        invalidateProjectData()
        void refreshProjectData(true)
      }
    } catch (cause) {
      if (!signal.aborted) {
        setScopeConfirmed(false)
        setError(cause instanceof Error ? cause.message : '无法核对或保存板卡。')
      }
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  if (review?.saved !== undefined) {
    const { name, revision, componentRef: ref } = review.saved
    return <div className={styles.sessionBoardPreview} role="status">
      <span className={styles.sessionBoardSaved}>已保存板卡</span> <code>{name} {revision}（{ref}）</code>
    </div>
  }

  const component = review?.connections?.status === 'ready' ? review.connections.component : undefined
  const selected = review?.selectedTarget
  const problem = [review?.targetProblem, review?.componentProblem].filter(Boolean).join(' ')
  return <section className={styles.sessionBoardConfirmation} aria-labelledby={titleId}>
    <header className={styles.sessionBoardHeader}>
      <h2 id={titleId}>确认板卡关联</h2>
      <div className={styles.sessionBoardIdentity}><code>{boardName}</code><code>{boardRevision}</code></div>
    </header>
    <dl className={styles.sessionBoardFacts}>
      <div><dt>网表</dt><dd><code>{fileName}</code></dd></div>
      {review?.hardware ? <div>
        <dt>工程 MCU</dt>
        <dd><code>{review.hardware.part}</code><span>{review.hardware.packageName}</span></dd>
      </div> : null}
      {component ? <div>
        <dt>网表位号</dt>
        <dd><code>{component.ref}</code>{component.partType && <code>{component.partType}</code>}</dd>
      </div> : null}
      {selected ? <div>
        <dt>构建目标</dt>
        <dd><code>{selected.selector ?? selected.path.split('/').at(-1)}</code><span>{selected.toolchain}</span></dd>
      </div> : null}
    </dl>
    {review === undefined && busy ? <span role="status">正在核对板卡资料…</span> : null}
    {review?.scope === 'document' ? <p role="alert">报告显示这是单页导出，请在 Altium 重新导出整工程网表。</p> : null}
    {problem === '' ? null : <p role="alert">{problem}</p>}
    {component?.footprint || selected ? <Disclosure summary="网表与构建详情">
      <dl className={styles.sessionBoardDetails}>
        {component?.footprint ? <><dt>网表封装</dt><dd><code>{component.footprint}</code></dd></> : null}
        {selected ? <><dt>构建文件</dt><dd><code>{selected.path}</code></dd></> : null}
        {selected?.part ? <><dt>工具链器件</dt><dd><code>{selected.part}</code></dd></> : null}
      </dl>
    </Disclosure> : null}
    {review ? <BoardImportChanges review={review} expanded={false} /> : null}
    {error === undefined ? null : <p role="alert">{error}</p>}
    {!active.canSave ? <p role="status">当前会话为只读或处于计划模式。</p> : null}
    <footer className={styles.sessionBoardFooter}>
      {draft && review && review.scope !== 'document' && problem === '' ? <Checkbox
        label="确认由 Netlist For Project 导出"
        checked={scopeConfirmed} disabled={busy || !active.canSave}
        onChange={event => void checkOrSave(event.currentTarget.checked, false)} /> : null}
      <div className={styles.sessionBoardActions}>
        <Button size="sm" variant="ghost" disabled={busy && draft !== undefined} onClick={onDismiss}>取消</Button>
        <Button size="sm" variant="primary" disabled={!active.canSave || busy || !scopeConfirmed || !review?.previewToken}
          onClick={() => void checkOrSave(scopeConfirmed, true)}>确认并保存</Button>
      </div>
    </footer>
  </section>
}
