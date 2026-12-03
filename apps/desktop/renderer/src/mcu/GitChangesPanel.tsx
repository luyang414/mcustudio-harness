/** Compact local Git status and revision-bound restore preview. No repository-wide operations. */
import { useEffect, useState } from 'react'
import { changeGroups, loadChanges, revertPreview, revertReceiptMessage, scanMessage, type ChangeFile, type ChangesBridge, type ChangesView, type RevertReceipt } from './git-changes.ts'
import css from './GitChangesPanel.module.css'
import { Button } from '../ui'

function bridge(): ChangesBridge | undefined {
  const host = (window as unknown as { localDshHost?: Partial<ChangesBridge> }).localDshHost
  return host?.getView !== undefined && host.codingChanges !== undefined && host.revertChanges !== undefined ? host as ChangesBridge : undefined
}

const GIT_STATES = { available: 'Git 可用', 'not-repository': '当前目录不是 Git 仓库', unavailable: 'Git 不可用', failed: 'Git 读取失败' }

function changeText(file: ChangeFile): string {
  if ((file.origin ?? 'file-tool') === 'file-tool') {
    const note = file.preexisting === true ? '（轮次开始前已有改动）' : ''
    return `${file.path} — ${file.revertible ? '可撤回' : `不能自动撤回：${file.reason ?? '无可信快照'}`}${note}`
  }
  return file.reason === undefined || file.reason === '' ? file.path : `${file.path} — ${file.reason}`
}

export function GitChangesPanel({ sessionId, onChanged }: { sessionId: string; onChanged: () => void }) {
  const [expanded, setExpanded] = useState(false)
  const [view, setView] = useState<ChangesView>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const [preview, setPreview] = useState(false)
  const [result, setResult] = useState<RevertReceipt>()

  const refresh = async (): Promise<void> => {
    const host = bridge()
    if (host === undefined) return
    setBusy(true); setFailure(undefined); setPreview(false)
    try { setView(await loadChanges(host, sessionId)) }
    catch (error) { setView(undefined); setFailure(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  useEffect(() => {
    setView(undefined); setPreview(false); setResult(undefined); setFailure(undefined)
    if (expanded) void refresh()
  }, [sessionId, expanded])

  if (bridge() === undefined) return null
  const groups = view === undefined ? [] : changeGroups(view.revert)
  const scanNotice = view === undefined ? undefined : scanMessage(view.revert.scan)
  const canRevert = view?.revert.files.some(file => (file.origin ?? 'file-tool') === 'file-tool' && file.revertible) ?? false
  const emptyMessage = scanNotice !== undefined
    ? undefined
    : view !== undefined && view.git.state !== 'available'
      ? 'Git 状态不可用或当前目录不是 Git 仓库；无法据此确认全部改动或可撤回项。'
      : '当前会话没有可撤回的文件工具改动。'
  const revert = async (): Promise<void> => {
    const host = bridge()
    if (host === undefined || view === undefined) return
    setBusy(true); setFailure(undefined); setResult(undefined)
    try {
      const next = await revertPreview(host, sessionId, view.revert)
      setResult(next)
      if ('outcome' in next) {
        if (next.outcome !== 'cancelled') { setView(undefined); setPreview(false) }
      } else { onChanged(); await refresh() }
    } catch (error) { setFailure(error instanceof Error ? error.message : String(error)); setPreview(false) }
    finally { setBusy(false) }
  }
  return (
    <section className={css.panel} aria-label="Git 改动">
      <button type="button" className={css.heading} aria-expanded={expanded} onClick={() => { setExpanded(!expanded) }}>
        <span>{expanded ? '▾' : '▸'} Git 改动</span><span>{view === undefined ? '' : GIT_STATES[view.git.state]}</span>
      </button>
      {expanded ? <div className={css.body}>
        <div className={css.actions}>
          <Button size="sm" disabled={busy} onClick={() => { void refresh() }}>刷新改动</Button>
          <Button size="sm" disabled={busy || !view?.revert.allowed || !canRevert} onClick={() => { setPreview(!preview); setResult(undefined) }}>预览本轮撤回</Button>
          {busy ? <span role="status">读取或处理改动中…</span> : null}
        </div>
        {failure === undefined ? null : <p role="alert">{failure}</p>}
        {view === undefined ? null : <>
          <p>{GIT_STATES[view.git.state]}{view.git.message ? `：${view.git.message}` : ''}</p>
          {scanNotice === undefined ? null : <p role="alert">{scanNotice}</p>}
          {view.git.truncated ? <p role="alert">结果已截断，未展示完整改动；空白不能证明没有改动。</p> : null}
          {view.git.state === 'available' ? <>
            <details><summary>状态（暂存区 / 工作区）</summary><pre>{view.git.status || (view.git.truncated ? '当前片段无状态记录。' : '没有 Git 状态改动。')}</pre></details>
            <details><summary>暂存 Diff</summary><pre>{view.git.stagedDiff || (view.git.truncated ? '当前片段无暂存 Diff。' : '没有暂存 Diff。')}</pre></details>
            <details><summary>未暂存 Diff</summary><pre>{view.git.diff || (view.git.truncated ? '当前片段无未暂存 Diff。' : '没有未暂存 Diff。')}</pre></details>
            <details><summary>未跟踪文件（{view.git.untracked.length}）</summary>{view.git.untracked.length ? <ul>{view.git.untracked.map(path => <li key={path}>{path}</li>)}</ul> : <p>{view.git.truncated ? '当前片段无未跟踪记录。' : '没有未跟踪文件。'}</p>}</details>
          </> : null}
          {groups.length === 0 ? (emptyMessage === undefined ? null : <p>{emptyMessage}</p>) : <div aria-label="改动分组">
            {groups.map(group => <section key={group.origin}>
              <p><strong>{group.title}</strong></p>
              <ul>{group.files.map(file => <li key={file.path}>{changeText(file)}</li>)}</ul>
            </section>)}
          </div>}
          {!view.revert.allowed && view.revert.files.length > 0 ? <p>{`无法自动撤回：${view.revert.reason ?? '当前会话权限或状态不允许。'}`}</p> : null}
          {preview ? <div className={css.preview}>
            <strong>本轮撤回范围预览</strong>
            <p>只恢复下列具有可信快照的文件工具改动。命令、外部工具及轮次开始前已有的改动不能自动撤回；暂存区保持原状。</p>
            {groups.map(group => <section key={group.origin}>
              <p><strong>{group.title}</strong></p>
              <ul>{group.files.map(file => <li key={file.path}>{changeText(file)}</li>)}</ul>
            </section>)}
            <Button size="sm" disabled={busy} onClick={() => { void revert() }}>确认撤回上述可撤回文件…</Button>
            <Button size="sm" disabled={busy} onClick={() => { setPreview(false) }}>取消</Button>
          </div> : null}
        </>}
        {result === undefined ? null : 'outcome' in result ? <p role="status">{revertReceiptMessage(result)}</p> : <div role="status">
          <p>{result.code ? `撤回返回：${result.code}` : '撤回处理结果'}</p>
          <p>已恢复：{result.reverted.length ? result.reverted.join('、') : '无'}</p>
          <p>冲突或未能恢复：{result.conflicts.length ? result.conflicts.join('、') : '无'}</p>
        </div>}
      </div> : null}
    </section>
  )
}
