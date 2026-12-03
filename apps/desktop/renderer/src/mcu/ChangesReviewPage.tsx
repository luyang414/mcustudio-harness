/** Session-level entry for the local turn reviews. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CodingTurnChangesEntry, DesktopView } from '@agent-desktop/desktop-protocol'
import css from './ChangesReviewPage.module.css'
import { GitChangesPanel } from './GitChangesPanel'
import { EmptyState, IconButton } from '../ui'

interface LocalHost {
  getView?: () => Promise<DesktopView>
  onView?: (listener: (view: DesktopView) => void) => () => void
  codingTurnChangesList?: () => Promise<readonly CodingTurnChangesEntry[]>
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
  const [entries, setEntries] = useState<readonly CodingTurnChangesEntry[]>([])
  const [workspaceRoot, setWorkspaceRoot] = useState<string>()
  const [error, setError] = useState<string>()
  const observedCursor = useRef<number>()

  const load = useCallback(async () => {
    const host = (window as unknown as { localDshHost?: LocalHost }).localDshHost
    if (host === undefined) return
    setError(undefined)
    try {
      const [nextEntries, view] = await Promise.all([
        host.codingTurnChangesList?.() ?? Promise.resolve([]),
        host.getView?.() ?? Promise.resolve(undefined),
      ])
      setEntries(nextEntries)
      setWorkspaceRoot(view?.snapshot?.coding?.workspaceRoot)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }, [])

  useEffect(() => { void load() }, [load, sessionId])
  useEffect(() => {
    const host = (window as unknown as { localDshHost?: LocalHost }).localDshHost
    if (host?.onView === undefined) return
    return host.onView(view => {
      const coding = view.snapshot?.coding
      const cursor = coding?.journal?.cursor
      if (coding?.activeTurnId !== undefined || cursor === undefined || cursor === observedCursor.current) return
      observedCursor.current = cursor
      void load()
    })
  }, [load])

  return (
    <div className={css.page} data-mcu-changes-review>
      <div className={css.workspaceRow}>
        <span className={css.workspaceIcon}><FolderIcon /></span>
        <span className={css.workspacePath} title={workspaceRoot}>{workspaceRoot ?? '当前工程'}</span>
        <span className={css.workspaceMeta}>项目目录</span>
      </div>

      <section className={css.section} aria-label="会话改动">
        <div className={css.sectionHeader}>
          <span className={css.sectionTitle}>本会话的改动<span className={css.sectionCount}> · {entries.length}</span></span>
          <IconButton aria-label="刷新改动" title="刷新改动" onClick={() => { void load() }}>
            <RefreshIcon />
          </IconButton>
        </div>
        {error === undefined ? null : <p className={css.error} role="alert">{error}</p>}
        {entries.length === 0 ? (
          <EmptyState
            title="本会话还没有已记录的改动"
            description="完成一轮文件修改后，这里会显示可审查的轮次。每轮改动包含文件清单、增删行数和逐文件 Diff。"
          />
        ) : (
          <ul className={css.list}>
            {entries.map(entry => (
              <li key={`${entry.seq}:${entry.summary.turn}`}>
                <button type="button" className={css.entryButton}
                  onClick={() => { tab.actions.openResource(reviewAddress(sessionId, entry), { params: { index: 0 } }) }}>
                  <span className={css.entryHead}>
                    <span className={css.entryTitle}>第 {entry.summary.turn} 轮改动</span>
                    <span className={css.counts}>{entry.summary.total} 个文件 · +{entry.summary.added} −{entry.summary.deleted}</span>
                  </span>
                  <span className={css.files}>{entry.summary.files.slice(0, 5).map(file => file.display).join(' · ')}{entry.summary.total > 5 ? ' …' : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <GitChangesPanel key={sessionId} sessionId={sessionId} onChanged={() => { void load() }} />
    </div>
  )
}
