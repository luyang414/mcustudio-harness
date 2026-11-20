/**
 * 构建记录页：工程构建的唯一交互入口。
 *
 * 页面只显示 Host 记录：编号、配置、结论、证据与日志。可用 HEX 由记录决定，
 * 页面不自己判断；「取消」只对等待项有效，「停止」只对运行项有效，「重新核对」
 * 只在释放未知时出现。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BuildRecordView, BuildSummaryView } from '@agent-desktop/desktop-protocol'
import type { BuildConfigInfo } from '../api'
import { describeConfirmReceipt } from './confirm-receipt'

function requestId(): string {
  return `req-${crypto.randomUUID()}`
}

/**
 * 迟到的查询只能写回它自己的记录。
 * 用户已切到别的记录时，旧响应必须丢弃，否则页面会跳回上一条。
 */
export function shouldApplyLoadedRecord(currentOperationId: string | undefined, loadedOperationId: string): boolean {
  return currentOperationId === loadedOperationId
}

export function BuildPage({ operationId, onBack }: {
  operationId?: string | undefined
  onBack?: () => void
} = {}) {
  const [config, setConfig] = useState<BuildConfigInfo | undefined>(undefined)
  const [records, setRecords] = useState<readonly BuildSummaryView[]>([])
  const [selected, setSelected] = useState<BuildRecordView | undefined>(undefined)
  const [log, setLog] = useState<readonly { seq: number; text: string; createdAt: string }[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const pollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const selectedId = useRef<string | undefined>(undefined)
  // 「查看详情」通过查询参数指定要打开的记录；构建结论仍以操作库为准。
  const requestedOperationId = useRef(
    operationId ?? (onBack !== undefined || typeof window === 'undefined'
      ? undefined : new URLSearchParams(window.location.search).get('operationId') ?? undefined),
  ).current

  const loadList = useCallback(async () => {
    try {
      const listed = await window.mcuDesktop.mcu.listOperations({ limit: 20 })
      setRecords(listed.records)
      return listed.records
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '读取构建记录失败')
      return []
    }
  }, [])

  const loadRecord = useCallback(async (operationId: string, afterLogSeq?: number, selection = false) => {
    if (selection) {
      // 选择在等待结果之前生效：迟到的旧查询回来时必须能被识别并丢弃。
      selectedId.current = operationId
      setLog([])
    }
    try {
      const result = await window.mcuDesktop.mcu.getOperation({
        operationId,
        ...(afterLogSeq === undefined ? {} : { afterLogSeq, limit: 200 }),
      })
      // 用户已经切到别的记录：这份结果不再写入页面状态。
      if (!shouldApplyLoadedRecord(selectedId.current, operationId)) return undefined
      setSelected(result.view)
      if (afterLogSeq === undefined) setLog(result.view.logs)
      else setLog(previous => [...previous, ...result.view.logs])
      return result.view
    } catch (loadError) {
      if (selectedId.current === operationId) {
        setError(loadError instanceof Error ? loadError.message : '读取操作记录失败')
      }
      return undefined
    }
  }, [])

  const schedulePoll = useCallback((view: BuildRecordView) => {
    if (!shouldApplyLoadedRecord(selectedId.current, view.operationId)) return
    if (pollTimer.current !== undefined) clearTimeout(pollTimer.current)
    if (!['waiting', 'awaiting_confirmation', 'running', 'stopping'].includes(view.lifecycle)) return
    pollTimer.current = setTimeout(() => {
      void loadRecord(view.operationId).then(next => {
        if (next !== undefined) schedulePoll(next)
      })
      void loadList()
    }, 1_000)
  }, [loadList, loadRecord])

  /** 配置修订可能在确认/提交期间变化；刷新按钮与确认回执都会重新读取。 */
  const loadConfig = useCallback(async (): Promise<void> => {
    try {
      setConfig(await window.mcuDesktop.mcu.configInfo())
    } catch {
      setConfig({ available: false, reason: '配置信息不可用' })
    }
  }, [])

  useEffect(() => {
    let disposed = false
    void (async () => {
      await loadConfig()
      if (disposed) return
      const listed = await loadList()
      if (disposed) return
      // 指定编号必须直接按 ID 查询；列表是最近窗口，未命中时不能退回最新记录。
      if (requestedOperationId !== undefined) {
        const view = await loadRecord(requestedOperationId, undefined, true)
        if (view !== undefined) {
          setError(undefined)
          schedulePoll(view)
        }
        return
      }
      const first = listed[0]
      if (first !== undefined) {
        const view = await loadRecord(first.operationId, undefined, true)
        if (view !== undefined) schedulePoll(view)
      }
    })()
    return () => {
      disposed = true
      selectedId.current = undefined
      if (pollTimer.current !== undefined) clearTimeout(pollTimer.current)
    }
  }, [loadList, loadRecord, schedulePoll])

  const submit = useCallback(async () => {
    if (config === undefined || config.available !== true || config.configId === undefined || config.revision === undefined) return
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const receipt = await window.mcuDesktop.mcu.submitBuild({
        configId: config.configId,
        revision: config.revision,
        requestId: requestId(),
      })
      await loadList()
      const view = await loadRecord(receipt.operationId, undefined, true)
      if (view !== undefined) schedulePoll(view)
      setNotice(`已提交 ${receipt.operationId}`)
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '提交构建失败')
    } finally {
      setBusy(false)
    }
  }, [config, loadList, loadRecord, schedulePoll])

  const act = useCallback(async (action: 'cancel' | 'stop') => {
    if (selected === undefined) return
    setBusy(true)
    setError(undefined)
    try {
      const result = await window.mcuDesktop.mcu.buildAction({ operationId: selected.operationId, action })
      setNotice(action === 'cancel' ? `取消结果：${result.lifecycle}` : `停止请求已登记：${result.lifecycle}`)
      const view = await loadRecord(selected.operationId)
      if (view !== undefined) schedulePoll(view)
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : '操作失败')
    } finally {
      setBusy(false)
    }
  }, [loadRecord, schedulePoll, selected])

  /** 确认的是页面上展示过的那份计划摘要；计划变了就退回待确认。 */
  const confirmDispatch = useCallback(async () => {
    if (selected === undefined || selected.pendingPlan === undefined) return
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const receipt = await window.mcuDesktop.mcu.confirmOperation({
        operationId: selected.operationId,
        planDigest: selected.pendingPlan.planDigest,
      })
      // 回执不一定是“已派发”：配置失效等分支会返回 ended + blocked。
      const outcome = describeConfirmReceipt(receipt)
      if (outcome.kind === 'error') setError(outcome.text)
      else setNotice(outcome.text)
      // 工程配置可能刚被确认入口重新登记为新修订，页面同步刷新编号/修订。
      void loadConfig()
      const view = await loadRecord(selected.operationId)
      if (view !== undefined) schedulePoll(view)
    } catch (confirmError) {
      setError(confirmError instanceof Error ? confirmError.message : '确认派发失败')
      // 计划或输入已变化时，刷新以显示新的待确认事实。
      const view = await loadRecord(selected.operationId)
      if (view !== undefined) schedulePoll(view)
    } finally {
      setBusy(false)
    }
  }, [loadRecord, schedulePoll, selected])

  const recheck = useCallback(async () => {    if (selected === undefined) return
    setBusy(true)
    setError(undefined)
    try {
      const result = await window.mcuDesktop.mcu.confirmRelease({ operationId: selected.operationId })
      setNotice(`释放已核实：${result.evidence}`)
      await loadRecord(selected.operationId)
      await loadList()
    } catch (recheckError) {
      setError(recheckError instanceof Error ? recheckError.message : '重新核对失败')
    } finally {
      setBusy(false)
    }
  }, [loadList, loadRecord, selected])

  const loadMore = useCallback(async () => {
    if (selected === undefined || !selected.hasMoreLogs) return
    await loadRecord(selected.operationId, selected.nextAfterLogSeq)
  }, [loadRecord, selected])

  const RecordsLayout = onBack === undefined ? 'main' : 'div'
  return (
    <div className="app" data-build-records="">
      <header className="topbar">
        {onBack === undefined ? null : <button type="button" onClick={onBack}>返回</button>}
        <div className="brand">{onBack === undefined ? '构建记录 · McuStudio Harness' : '构建记录'}</div>
        <span className="muted">
          {config === undefined ? '读取配置…'
            : config.available === true ? `配置：${config.displayName ?? config.configId} @${config.revision ?? '?'}`
              : `配置不可用：${config.reason ?? '未知原因'}`}
        </span>
        <span className="spacer" />
        <button type="button" disabled={busy || config?.available !== true} onClick={() => void submit()}>
          提交构建
        </button>
        <button type="button" disabled={busy} onClick={() => { void loadConfig(); void loadList(); if (selected !== undefined) void loadRecord(selected.operationId) }}>
          刷新
        </button>
      </header>
      {error === undefined ? null : <div className="banner error">{error}</div>}
      {notice === undefined ? null : <div className="banner">{notice}</div>}
      <RecordsLayout className="layout">
        <div className="column">
          <section className="panel">
            <header className="panel-head"><h2>记录</h2><span className="muted">{records.length} 条</span></header>
            {records.length === 0 ? <p className="muted">还没有构建记录。</p> : (
              <ul>
                {records.map(record => (
                  <li key={record.operationId}>
                    <button
                      type="button"
                      className={record.operationId === selected?.operationId ? 'active' : undefined}
                      onClick={() => void loadRecord(record.operationId, undefined, true).then(view => { if (view !== undefined) schedulePoll(view) })}
                    >
                      <code>{record.shortId}</code>
                      {' '}
                      {record.configLabel}
                      {' · '}
                      {record.lifecycleLabel}
                      {record.outcomeLabel === undefined ? '' : ` · ${record.outcomeLabel}`}
                      {record.hexAvailable ? ' · 可用 HEX' : ''}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <div className="column">
          {selected === undefined ? <section className="panel"><p className="muted">选择一条记录查看详情。</p></section> : (
            <section className="panel" data-build-record-id={selected.operationId}>
              <header className="panel-head">
                <h2>{selected.shortId}</h2>
                <span className="muted">{selected.lifecycleLabel}{selected.outcomeLabel === undefined ? '' : ` · ${selected.outcomeLabel}`}</span>
              </header>
              <div className="stack">
                <div className="row">
                  <code>{selected.operationId}</code>
                </div>
                <div className="row">
                  <span className="muted">配置 {selected.configLabel}</span>
                  <span className="muted">会话 {selected.sessionId}</span>
                  <span className="muted">修订 {selected.recordRevision}</span>
                </div>
                {selected.failureLabel === undefined ? null : <p className="error">{selected.failureLabel}{selected.failureCode === null ? '' : `（${selected.failureCode}）`}</p>}
                {selected.reason === undefined ? null : <p className="muted">原因：{selected.reason}</p>}
                {selected.awaitingReason === undefined ? null : <p className="muted">待确认：{selected.awaitingReason}</p>}
                {selected.notices.map(text => <p key={text} className="error">{text}</p>)}
                {selected.hexAvailable ? (
                  <div>
                    <h3>本次产物</h3>
                    <ul>
                      {selected.artifacts.map(artifact => (
                        <li key={artifact.artifactId}><code>{artifact.sha256}</code> · {artifact.size} B</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {selected.pendingPlan === undefined ? null : (
                  <div>
                    <h3>待确认的执行计划</h3>
                    <p className="muted">命令：<code>{selected.pendingPlan.executable} {selected.pendingPlan.argv.join(' ')}</code></p>
                    <p className="muted">工作目录：<code>{selected.pendingPlan.cwd}</code></p>
                    <p className="muted">写入范围：{selected.pendingPlan.writeScopes.join('；')}</p>
                    <p className="muted">输出范围：<code>{selected.pendingPlan.outputScope}</code></p>
                    <p className="muted">
                      输入文件 {selected.pendingPlan.inputFileCount} 个；证据缺口：
                      {selected.pendingPlan.evidenceGaps.length === 0 ? '无' : selected.pendingPlan.evidenceGaps.join('；')}
                    </p>
                    <p className="muted">
                      确认档 {selected.pendingPlan.requiredConfirmation} · 计划摘要 <code>{selected.pendingPlan.planDigest.slice(0, 16)}…</code>
                    </p>
                    <p className={selected.pendingPlan.isolation?.level === 'acl-partial' ? 'error' : 'muted'}>
                      隔离：{selected.pendingPlan.isolation === undefined
                        ? '尚未建立写入限制'
                        : selected.pendingPlan.isolation.level === 'acl'
                          ? 'Windows ACL 强制（受限令牌 + 能力 SID）'
                          : `Windows ACL 部分生效（DACL-only）：${selected.pendingPlan.isolation.reasons.join('；') || '未设置完整性标签'}`}
                    </p>
                  </div>
                )}
                {selected.evidence.length === 0 ? null : (
                  <div>
                    <h3>证据</h3>
                    <ul>
                      {selected.evidence.map(ref => (
                        <li key={ref.evidenceId}><code>{ref.source}</code> · {ref.kind}{ref.locator === undefined ? '' : ` · ${ref.locator}`}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="row">
                  <button type="button" disabled={busy || !selected.canConfirm} onClick={() => void confirmDispatch()}>确认并派发</button>
                  <button type="button" disabled={busy || !selected.canCancel} onClick={() => void act('cancel')}>取消等待</button>
                  <button type="button" disabled={busy || !selected.canStop} onClick={() => void act('stop')}>停止运行</button>
                  <button type="button" disabled={busy || !selected.canRecheckRelease} onClick={() => void recheck()}>重新核对释放</button>
                  <button type="button" disabled={busy || !selected.hasMoreLogs} onClick={() => void loadMore()}>续读日志</button>
                </div>
                <p className={selected.isolation?.level === 'acl-partial' ? 'error' : 'muted'}>
                  隔离：{selected.isolation === undefined
                    ? '无执行记录'
                    : selected.isolation.level === 'acl'
                      ? 'Windows ACL 强制（受限令牌 + 能力 SID）'
                      : `Windows ACL 部分生效（DACL-only）：${selected.isolation.reasons.join('；') || '未设置完整性标签'}`}
                </p>
                <p className="muted">释放状态：{selected.release.state}{selected.release.evidence === undefined ? '' : ` · ${selected.release.evidence}`}</p>
                <pre className="log">{log.map(line => line.text).join('')}</pre>
              </div>
            </section>
          )}
        </div>
      </RecordsLayout>
    </div>
  )
}
