/** Session-level entry for the local turn reviews. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CodingActionContext, CodingTurnChangesEntry, CodingTurnChangesList, DesktopView } from '@mcustudio/desktop-protocol'
import { turnChangesContext } from '../adapters/desktop-client/turn-changes-fetch'
import css from './ChangesReviewPage.module.css'
import { GitChangesPanel } from './GitChangesPanel'
import { EmptyState, IconButton } from '../ui'

interface LocalHost {
  getView?: () => Promise<DesktopView>
  onView?: (listener: (view: DesktopView) => void) => () => void
  codingTurnChangesList?: (context: CodingActionContext) => Promise<CodingTurnChangesList | undefined>
}

interface TabActions {
  openResource(address: string, options?: { params?: { index?: number } }): void
}

interface Props {
  sessionId: string
  useTabInfo: () => { tab: { actions: TabActions } }
}

function reviewAddress(sessionId: string, entry: CodingTurnChangesEntry): string {
  return `dsh-resource://changes-review/session/${encodeURIComponent(sessionId)}/${entry.seq}/${entry.summary.turn}`
}

function RefreshIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M13 7a5 5 0 1 0-1.2 4.2M13 3v4h-4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function FolderIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.5 4.5h4l1.1 1.4h5.9v5.6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V4.5Z" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
    </svg>
  )
}

export function ChangesReviewPage({ sessionId, useTabInfo }: Props) {
  const { tab } = useTabInfo()
  const [list, setList] = useState<CodingTurnChangesList>()
  const [workspaceRoot, setWorkspaceRoot] = useState<string>()
  const [error, setError] = useState<string>()
  const observedCursor = useRef<string>()
  const observedContext = useRef<string>()
  const loadRevision = useRef(0)

  const load = useCallback(async () => {
    const host = (window as unknown as { localDshHost?: LocalHost }).localDshHost
    if (host === undefined) return
    const revision = ++loadRevision.current
    setError(undefined)
    try {
      const view = await host.getView?.()
      const scope = turnChangesContext(view, sessionId)
      if (revision !== loadRevision.current) return
      const result = scope === undefined ? undefined : await host.codingTurnChangesList?.(scope)
      const current = result === undefined ? undefined : turnChangesContext(await host.getView?.(), sessionId)
      if (revision !== loadRevision.current) return
      const active = result !== undefined && scope !== undefined && current?.hostInstanceId === scope.hostInstanceId
        && current.workspaceId === scope.workspaceId
      setList(active ? result : undefined)
      setWorkspaceRoot(active ? view?.snapshot?.coding?.workspaceRoot : undefined)
    } catch (failure) {
      if (revision === loadRevision.current) {
        setList(undefined)
        setWorkspaceRoot(undefined)
        setError(failure instanceof Error ? failure.message : String(failure))
      }
    }
  }, [sessionId])

  useEffect(() => {
    setList(undefined)
    setWorkspaceRoot(undefined)
    observedCursor.current = undefined
    observedContext.current = undefined
    void load()
    return () => { loadRevision.current++ }
  }, [load])
  useEffect(() => {
    const host = (window as unknown as { localDshHost?: LocalHost }).localDshHost
    if (host?.onView === undefined) return
    return host.onView(view => {
      const coding = view.snapshot?.coding
      const cursor = coding?.journal?.cursor
      const scope = turnChangesContext(view, sessionId)
      const context = scope === undefined ? undefined : JSON.stringify([scope.hostInstanceId, scope.workspaceId, scope.sessionId])
      if (context !== observedContext.current) {
        observedContext.current = context
        loadRevision.current++
        observedCursor.current = undefined
        setList(undefined)
        setWorkspaceRoot(undefined)
        setError(undefined)
      }
      if (context === undefined || coding?.activeTurnId !== undefined || cursor === undefined) return
      const revision = JSON.stringify([context, cursor])
      if (revision === observedCursor.current) return
      observedCursor.current = revision
      void load()
    })
  }, [load, sessionId])

  return (
    <div className={css.page} data-mcu-changes-review>
      <div className={css.workspaceRow}>
        <span className={css.workspaceIcon}><FolderIcon /></span>
        <span className={css.workspacePath} title={workspaceRoot}>{workspaceRoot ?? '当前工程'}</span>
        <span className={css.workspaceMeta}>项目目录</span>
      </div>

      <section className={css.section} aria-label="会话改动">
        <div className={css.sectionHeader}>
          <span className={css.sectionTitle}>本会话的改动<span className={css.sectionCount}> · {list?.entries.length ?? 0}</span></span>
          <IconButton aria-label="刷新改动" title="刷新改动" onClick={() => { void load() }}>
            <RefreshIcon />
          </IconButton>
        </div>
        {error === undefined ? null : <p className={css.error} role="alert">{error}</p>}
        {error === undefined && <SessionChanges list={list}
          open={entry => tab.actions.openResource(reviewAddress(sessionId, entry), { params: { index: 0 } })} />}
      </section>

      <GitChangesPanel key={sessionId} sessionId={sessionId} onChanged={() => { void load() }} />
    </div>
  )
}

export function SessionChanges({ list, open }: {
  list: CodingTurnChangesList | undefined
  open: (entry: CodingTurnChangesEntry) => void
}) {
  if (list === undefined) return <p className={css.workspaceMeta} role="status">暂时无法读取会话改动。</p>
  const { entries, hasUnavailable, truncated } = list
  if (entries.length === 0) return (
    <EmptyState
      title={hasUnavailable ? '本会话的历史快照不可用' : '本会话还没有已记录的改动'}
      description={hasUnavailable ? '可在原对话的改动卡查看原因。' : '完成一轮文件修改后，这里会显示可审查的轮次。'}
    />
  )
  return (
    <>
      {hasUnavailable && <p className={css.workspaceMeta}>部分历史快照不可用，可在原对话的改动卡查看原因。</p>}
      {truncated && <p className={css.workspaceMeta}>列表只显示最近的部分轮次，更早的快照可从原对话打开。</p>}
      <ul className={css.list}>
        {entries.map(entry => (
          <li key={entry.seq}>
            <button type="button" className={css.entryButton} onClick={() => open(entry)}>
              <span className={css.entryHead}>
                <span className={css.entryTitle}>第 {entry.summary.turn} 轮改动</span>
                <span className={css.counts}>{entry.summary.total} 个文件 · +{entry.summary.added} −{entry.summary.deleted}</span>
              </span>
              <span className={css.files}>{entry.summary.files.slice(0, 5).map(file => file.display).join(' · ')}{entry.summary.total > 5 ? ' …' : ''}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}
