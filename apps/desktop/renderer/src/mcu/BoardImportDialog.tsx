import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { BoardImportApi, BoardImportDraft, BoardImportReview } from '../../../src/board-import/preview-contract'
import type { BoardMcuConnections } from '../../../src/board-import/mcu-connections'
import type { ProjectBuildTarget } from '../../../src/project-details'
import type { ProjectInfo } from '../api'
import { Button } from '../ui'
import styles from './ProjectWorkspaceView.module.css'

function label(target: ProjectBuildTarget): string {
  return [target.toolchain, target.path, target.selector, target.part].filter(Boolean).join(' · ')
}

function targetKey(target: ProjectBuildTarget): string {
  return JSON.stringify([target.toolchain, target.path, target.selector])
}

function preferredTarget(draft: BoardImportDraft, overview: ProjectInfo): ProjectBuildTarget | null {
  const targets = draft.review.targets
  if (targets.length === 1) return targets[0]!
  const configuredToolchain = overview.metadata?.toolchain
  const eligible = configuredToolchain === undefined ? targets : targets.filter(item => item.toolchain === configuredToolchain)
  const part = overview.details?.hardware?.part?.toLowerCase()
  const matching = eligible.filter(item => item.part !== undefined && item.part.toLowerCase() === part)
  const preferred = matching.length > 0 ? matching : eligible
  return preferred.length === 1 ? preferred[0]! : null
}

export function BoardImportChanges({ review, expanded = true }: { review: BoardImportReview; expanded?: boolean }) {
  const { difference } = review
  return <>
    {review.previousSnapshotUnavailable ? <p className={styles.note}>现有板卡快照不可读取，无法比较接线变化。</p> : null}
    {difference === undefined ? null : <details open={expanded} className={styles.boardDetails}>
      <summary>重新导入 · {difference.pins.length} 个物理脚连接有变化</summary>
      <p className={styles.note}>{[difference.before, difference.after]
        .map(item => [item.componentRef, item.exportedPart, item.part, item.packageName, `${item.netCount} 个网络`]
          .filter(Boolean).join(' · ')).join(' → ')}</p>
      {difference.pins.length === 0 ? null : <table className={styles.boardPins}>
        <thead><tr><th>物理脚</th><th>当前绑定</th><th>新网表</th></tr></thead>
        <tbody>{difference.pins.map(row => <tr key={row.physicalPin}>
          <th scope="row">{row.physicalPin}</th>
          {[row.before, row.after].map((value, index) => <td key={index}>{value === null ? '连接未知' : <>
            {value.netName}
            {value.peers.map(peer => <span key={JSON.stringify(peer)}>{peer.ref}.{peer.pin}</span>)}
          </>}</td>)}
        </tr>)}</tbody>
      </table>}
    </details>}
  </>
}

export function BoardConnectionsPreview({ connections }: { connections: BoardMcuConnections }) {
  if (connections.status !== 'ready') return null
  return <details open className={styles.boardDetails}>
    <summary>{connections.component.ref} 接线预览</summary>
    {connections.knowledge.status === 'unavailable' ? <p className={styles.note}>当前没有可核对的知识包引脚映射。</p> : null}
    <table className={styles.boardPins}>
      <thead><tr><th>物理脚</th><th>网络与对端</th><th>芯片引脚与复用</th></tr></thead>
      <tbody>{connections.pins.map(row => <tr key={row.physicalPin}>
        <th scope="row">{row.physicalPin}</th>
        <td>{row.connection === null ? '连接未知' : <>
          {row.connection.netName}
          {row.connection.peers.map(peer => <span key={peer.line}>{peer.ref}.{peer.pin}</span>)}
        </>}</td>
        <td>{row.mapping === null ? '未知' : <>{row.mapping.pad}{row.mapping.functions.map((fn, index) =>
          <span key={index}>{fn.signal}</span>)}</>}</td>
      </tr>)}</tbody>
    </table>
  </details>
}

export function BoardImportDialog({ api, opener, overview, initialDraft = null, onKnowledge, onSaved, onDismiss }: {
  api: BoardImportApi
  opener: HTMLButtonElement
  overview: ProjectInfo
  initialDraft?: BoardImportDraft | null
  onKnowledge(opener: HTMLButtonElement): void
  onSaved(): void
  onDismiss(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const selected = useRef<BoardImportDraft | null>(initialDraft)
  const running = useRef(false)
  const titleId = useId()
  const [draft, setDraft] = useState<BoardImportDraft | null>(initialDraft)
  const [review, setReview] = useState<BoardImportReview | undefined>(initialDraft?.review)
  const [name, setName] = useState('')
  const [revision, setRevision] = useState('')
  const [ref, setRef] = useState(initialDraft?.suggestedComponentRef ?? '')
  const [target, setTarget] = useState<ProjectBuildTarget | null>(() => initialDraft === null ? null : preferredTarget(initialDraft, overview))
  const [scopeConfirmed, setScopeConfirmed] = useState(false)
  const [saved, setSaved] = useState<BoardImportReview['saved']>()
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  const root = overview.root
  const detailsRevision = overview.detailsRevision

  useLayoutEffect(() => {
    const element = dialog.current
    if (element === null) return
    element.showModal()
    return () => {
      element.close()
      queueMicrotask(() => {
        if (element.open) return
        const item = selected.current
        selected.current = null
        if (item !== null) void api.discard({ projectRoot: item.projectRoot, id: item.id }).catch(() => undefined)
        if (opener.isConnected) opener.focus({ preventScroll: true })
      })
    }
  }, [api, opener])

  useEffect(() => {
    if (draft === null || detailsRevision === undefined) return
    let active = true
    setChecking(true)
    const timer = window.setTimeout(() => {
      void api.review({
        projectRoot: root, detailsRevision, id: draft.id, boardName: name, boardRevision: revision,
        componentRef: ref, target, scopeConfirmed, confirm: false,
      }).then(value => {
        if (active) {
          setReview(value)
          setError('')
        }
      }).catch((cause: unknown) => {
        if (active) {
          setReview(undefined)
          setError(cause instanceof Error ? cause.message : '无法读取板卡预览。')
        }
      }).finally(() => {
        if (active) setChecking(false)
      })
    }, 180)
    return () => { active = false; window.clearTimeout(timer) }
  }, [api, draft, root, detailsRevision, name, revision, ref, target, scopeConfirmed])

  async function choose(kind: 'netlist' | 'report' | 'remove-report'): Promise<void> {
    if (detailsRevision === undefined || running.current) return
    const ctx = { projectRoot: root, detailsRevision }
    const previous = selected.current
    if (kind !== 'netlist' && previous === null) return
    running.current = true
    setBusy(true)
    setError('')
    try {
      const next = await (kind === 'netlist' ? api.pick(ctx)
        : api.setReport({ ...ctx, id: previous!.id, remove: kind === 'remove-report' }))
      if (next === null) return
      if (dialog.current === null) {
        void api.discard({ projectRoot: next.projectRoot, id: next.id }).catch(() => undefined)
        return
      }
      selected.current = next
      setSaved(undefined)
      setDraft(next)
      setReview(next.review)
      setScopeConfirmed(false)
      if (kind === 'netlist') {
        setRef(next.suggestedComponentRef ?? '')
        setTarget(preferredTarget(next, overview))
      }
    } catch (cause) {
      if (dialog.current !== null) setError(cause instanceof Error ? cause.message : '读取文件失败。')
    } finally {
      running.current = false
      if (dialog.current !== null) setBusy(false)
    }
  }

  async function confirm(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (draft === null || detailsRevision === undefined || running.current || checking || review?.previewToken === undefined) return
    running.current = true
    setBusy(true)
    setError('')
    try {
      const value = await api.review({
        projectRoot: root, detailsRevision, id: draft.id, boardName: name, boardRevision: revision,
        componentRef: ref, target, scopeConfirmed, confirm: true, previewToken: review.previewToken,
      })
      if (dialog.current !== null) {
        if (value.saved === undefined) throw new Error('未收到板卡保存回执。')
        selected.current = null
        setDraft(null)
        setReview(undefined)
        setSaved(value.saved)
        onSaved()
      }
    } catch (cause) {
      if (dialog.current !== null) setError(cause instanceof Error ? cause.message : '无法保存板卡。')
    } finally {
      running.current = false
      if (dialog.current !== null) setBusy(false)
    }
  }

  const hardware = overview.details?.hardware
  const targets = review?.targets ?? draft?.review.targets ?? []
  const connections = review?.connections
  const reportScope = draft?.report?.scope
  const canConfirmScope = draft !== null && (draft.report === null || reportScope === 'project')

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} onCancel={event => {
    event.preventDefault()
    if (!running.current) onDismiss()
  }}>
    <h2 id={titleId}>关联板卡 · Altium Protel2</h2>
    <form onSubmit={event => void confirm(event)}>
      <fieldset disabled={busy}>
        <div className={styles.actions}>
          <Button onClick={() => void choose('netlist')} disabled={detailsRevision === undefined}>{draft === null ? '选择网表' : '更换网表'}</Button>
          {draft === null || reportScope === 'document' ? null : <Button onClick={() => void choose('report')}>选择导出报告</Button>}
          {draft?.report && reportScope !== 'document' ? <Button variant="ghost" onClick={() => void choose('remove-report')}>移除报告</Button> : null}
        </div>
        {draft === null ? saved === undefined
          ? <p className={styles.note}>在 Altium 原理图编辑器选择 <b>Design → Netlist For Project → Protel2</b>，然后选取导出的 .NET 文件。</p>
          : <p role="status" className={styles.note}>已保存 {saved.name} · {saved.revision}（{saved.componentRef}）。返回原会话说「继续」，或在这个工程开新会话。</p>
          : <>
            <p className={styles.note}>{draft.fileName} · {draft.components.length} 个器件 · {draft.netCount} 个网络</p>
            {draft.report === null ? null : <p className={styles.note}>{draft.report.fileName}
              {reportScope === 'document' ? ' · 报告显示为单页导出，请重导整工程。'
                : reportScope === 'unknown' ? ' · 报告无法证明这份网表来自整工程。' : ' · 报告记录了整工程导出，请核对是否为同一次。'}
            </p>}
            {canConfirmScope ? <label className={styles.boardScope}>
              <input type="checkbox" checked={scopeConfirmed} onChange={event => setScopeConfirmed(event.currentTarget.checked)} />
              {draft.report === null ? '我确认这份网表由 Netlist For Project 导出'
                : '我确认这份网表和报告来自同一次整工程导出'}
            </label> : null}
            <div className={styles.formGrid}>
              <label>板卡名称<input required maxLength={256} value={name} onChange={event => setName(event.currentTarget.value)} /></label>
              <label>板卡版本<input required maxLength={256} value={revision} onChange={event => setRevision(event.currentTarget.value)} /></label>
              <label>构建目标
                <select required value={target === null ? '' : targetKey(target)} onChange={event => {
                  const key = event.currentTarget.value
                  setTarget(targets.find(item => targetKey(item) === key) ?? null)
                }}>
                  <option value="">{targets.length === 0 ? '未识别到支持的构建目标' : '选择工程入口及构建目标'}</option>
                  {targets.map(item => <option key={targetKey(item)} value={targetKey(item)}>{label(item)}</option>)}
                </select>
              </label>
              <label>板上 MCU 位号
                <select required value={ref} onChange={event => setRef(event.currentTarget.value)}>
                  <option value="">按原理图或实物核对位号</option>
                  {draft.components.map(item => <option key={item.ref} value={item.ref}>
                    {[item.ref, item.partType, item.footprint].filter(Boolean).join(' · ')}
                  </option>)}
                </select>
              </label>
            </div>
            <p className={styles.note}>
              工程 MCU {hardware?.part || '待确认'}{hardware?.packageName ? ` · ${hardware.packageName}` : ''}
              <Button variant="ghost" size="sm" disabled={detailsRevision === undefined} onClick={event => onKnowledge(event.currentTarget)}>
                {hardware?.part && hardware.packageName ? '核对 MCU 与知识包' : '确认 MCU 与封装'}
              </Button>
            </p>
            {review?.targetProblem || review?.componentProblem
              ? <p className={styles.error} role="alert">{[review.targetProblem, review.componentProblem].filter(Boolean).join(' ')}</p> : null}
            {review === undefined ? null : <BoardImportChanges review={review} />}
            {connections === null || connections === undefined ? null : <BoardConnectionsPreview connections={connections} />}
          </>}
      </fieldset>
      {error === '' ? null : <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.actions}>
        <Button type="submit" variant="primary" disabled={draft === null || busy || checking || review?.previewToken === undefined}>确认并保存</Button>
        <Button disabled={busy} onClick={onDismiss}>{saved ? '关闭' : '取消'}</Button>
      </div>
    </form>
  </dialog>
}
