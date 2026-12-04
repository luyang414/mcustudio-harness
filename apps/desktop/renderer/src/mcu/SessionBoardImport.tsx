import { useEffect, useRef, useState } from 'react'
import type { CodingActionContext, CodingBoardImportView } from '@agent-desktop/desktop-protocol'
import type { BoardImportApi, BoardImportDraft } from '../../../src/board-import/preview-contract'
import { bindDesktopView } from '../adapters/desktop-client/binding'
import { dshSessionId } from '../adapters/desktop-client/session-id'
import type { LocalDshBridge } from '../adapters/desktop-client/transport'
import { Button } from '../ui'
import { ProjectBoardDialogs } from './ProjectWorkspaceView'
import { invalidateProjectData, projectDataSnapshot, refreshProjectData, useProjectData } from './project-store'
import styles from './ProjectWorkspaceView.module.css'

interface ActivePreview {
  readonly context: CodingActionContext
  readonly preview: CodingBoardImportView
}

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
          || view.snapshot?.session.status !== 'ready' || dshSessionId(coding.workspaceId, coding.sessionId) !== sessionId) {
          setActive(undefined)
          return
        }
        setActive(previous => previous?.context.hostInstanceId === hostInstanceId && previous.preview.id === preview.id ? previous : {
          context: { hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId }, preview,
        })
      },
      reportError: () => setActive(undefined),
    })
    return binding.dispose
  }, [api, host, sessionId])

  if (active === undefined || api === undefined || dshSessionId(active.context.workspaceId, active.context.sessionId) !== sessionId) return null
  return <SessionBoardPreview key={JSON.stringify([active.context.hostInstanceId, active.preview.id])} active={active} api={api} sessionId={sessionId} />
}

function SessionBoardPreview({ api, active, sessionId }: { api: BoardImportApi; active: ActivePreview; sessionId: string }) {
  const [open, setOpen] = useState<{ opener: HTMLButtonElement; draft: BoardImportDraft }>()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string>()
  const mounted = useRef(false)
  const state = useProjectData()
  const { preview, context } = active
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
  return <div className={styles.sessionBoardPreview}>
    {preview.status === 'error' ? <span role="status">{preview.fileName} · {preview.message}</span> : <>
      <span role="status" title={preview.fileName}>{preview.fileName} · {preview.componentCount} 个器件 · {preview.netCount} 个网络</span>
      <Button size="sm" variant="ghost" disabled={busy || open !== undefined} onClick={event => void openPreview(event.currentTarget)}>关联板卡</Button>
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
