/**
 * 会话内构建入口、结果卡与详情/确认面板。
 *
 * 挂在 DSH 的 conversation.input.dock：按钮沿用页面构建的配置/提交流程，
 * 提交后在当前会话打开详情面板（1440 右侧、1024 主区）完成确认；关闭恢复
 * 来源焦点与会话滚动位置。会话、构建面板和任务主页都按同一个 operationId
 * 读取，不各自生成结论。
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'

interface BuildSummary {
  operationId: string
  shortId: string
  sessionId: string
  lifecycle: string
  lifecycleLabel: string
  outcomeLabel?: string
  configLabel: string
  hexAvailable: boolean
}

interface BuildView {
  operationId: string
  shortId: string
  lifecycle: string
  outcome?: string
  failureLabel?: string
  failureCode?: string | null
  reason?: string
  notices: string[]
  hexAvailable: boolean
  configLabel: string
  artifacts: Array<{ sha256: string; size: number; label?: string }>
  logs: Array<{ seq: number; text: string; createdAt: string }>
  canConfirm?: boolean
  pendingPlan?: {
    planDigest: string
    executable: string
    argv: string[]
    cwd: string
    writeScopes: string[]
    outputScope: string
    requiredConfirmation: string
    inputFileCount: number
    evidenceGaps: string[]
    isolation?: { level: string; reasons: string[] }
  }
  isolation?: { level: string; reasons: string[] }
}

interface BuildConfigInfo {
  available: boolean
  configId?: string
  revision?: number
  displayName?: string
  reason?: string
}

interface LocalBuildHost {
  getView(): Promise<{ snapshot?: { coding?: { workspaceId?: string; sessionId?: string } } } | undefined>
  configInfo(): Promise<BuildConfigInfo>
  listOperations(input: { limit: number }): Promise<{ records: BuildSummary[] }>
  getOperation(input: { operationId: string }): Promise<{ view: BuildView }>
  confirmOperation(input: { operationId: string; planDigest: string }): Promise<unknown>
  submitBuild(input: { configId: string; revision: number; requestId: string }): Promise<{ operationId: string }>
  openBuildWindow(operationId?: string): Promise<boolean>
  openOverviewWindow(): Promise<boolean>
}

const LIFECYCLE_LABELS: Record<string, string> = {
  waiting: '等待派发',
  awaiting_confirmation: '待确认',
  running: '运行中',
  stopping: '停止中',
  ended: '已结束',
  cancelled: '已取消',
  stopped: '已停止',
  result_unknown: '结果未知',
}

const OUTCOME_LABELS: Record<string, string> = {
  blocked: '被阻塞',
  succeeded: '构建成功',
  failed: '构建失败',
  partial_success: '部分完成',
  unverified: '产物未确认',
  unknown: '结果未知',
  not_evaluated: '未执行',
}

function host(): LocalBuildHost | undefined {
  return (globalThis as { localDshHost?: LocalBuildHost }).localDshHost
}

function sessionKey(coding: { workspaceId?: string; sessionId?: string } | undefined): string | undefined {
  return coding?.workspaceId === undefined || coding?.sessionId === undefined
    ? undefined
    : `${coding.workspaceId}:${coding.sessionId}`
}

function shortHash(value: string): string {
  return value.length > 12 ? `${value.slice(0, 12)}…` : value
}

const dockStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  margin: '0 0 8px',
  padding: '8px 10px',
  border: '1px solid var(--dsw-alias-stroke-base, rgba(0, 0, 0, 0.14))',
  borderRadius: 10,
  background: 'var(--dsw-alias-bg-layer-1, rgba(255, 255, 255, 0.72))',
  color: 'var(--dsw-alias-label-primary, inherit)',
  fontSize: 12,
  lineHeight: 1.5,
  minWidth: 0,
}

const buttonStyle: CSSProperties = {
  border: '1px solid var(--dsw-alias-stroke-base, rgba(0, 0, 0, 0.2))',
  borderRadius: 7,
  background: 'var(--dsw-alias-bg-layer-2, transparent)',
  color: 'inherit',
  padding: '3px 10px',
  cursor: 'pointer',
  font: 'inherit',
}

const rowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }

export function BuildDock({ sessionId }: { sessionId: string }): React.JSX.Element | null {
  const [active, setActive] = useState(false)
  const [config, setConfig] = useState<BuildConfigInfo>()
  const [view, setView] = useState<BuildView>()
  const [detail, setDetail] = useState<BuildView>()
  const [detailOpen, setDetailOpen] = useState(false)
  const [detailBusy, setDetailBusy] = useState(false)
  const [narrow, setNarrow] = useState(typeof window !== 'undefined' && window.innerWidth <= 1100)
  const detailRestore = useRef<{ element: HTMLElement | null; scroller: HTMLElement | null; scrollTop: number }>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const liveView = useRef<BuildView>()

  const openBuildDetail = useCallback(async (operationId: string): Promise<void> => {
    const api = host()
    if (api === undefined) return
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const scroller = document.querySelector<HTMLElement>('[data-conversation-scroll]')
    detailRestore.current = { element: active, scroller, scrollTop: scroller?.scrollTop ?? window.scrollY }
    setDetailBusy(true)
    setError(undefined)
    try {
      const result = await api.getOperation({ operationId })
      setDetail(result.view)
      setDetailOpen(true)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '读取构建详情失败')
    } finally {
      setDetailBusy(false)
    }
  }, [])

  const closeDetail = useCallback((): void => {
    const restore = detailRestore.current
    detailRestore.current = undefined
    setDetailOpen(false)
    setDetail(undefined)
    requestAnimationFrame(() => {
      if (restore?.scroller !== null && restore?.scroller !== undefined) restore.scroller.scrollTop = restore.scrollTop
      else window.scrollTo({ top: restore?.scrollTop ?? window.scrollY })
      restore?.element?.focus({ preventScroll: true })
    })
  }, [])

  const refreshDetail = useCallback(async (): Promise<void> => {
    const api = host()
    if (api === undefined || detail === undefined) return
    try {
      const result = await api.getOperation({ operationId: detail.operationId })
      setDetail(result.view)
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : '刷新构建详情失败')
    }
  }, [detail])

  const load = useCallback(async (): Promise<void> => {
    const api = host()
    if (api === undefined) return
    try {
      const desktop = await api.getView()
      const coding = desktop?.snapshot?.coding
      if (sessionKey(coding) !== sessionId) {
        setActive(false)
        liveView.current = undefined
        setView(undefined)
        return
      }
      // 先让入口出现；配置/记录读取失败时在卡片位置显示原因，而不是整块消失。
      setActive(true)
      const info = await api.configInfo()
      const listed = await api.listOperations({ limit: 20 })
      const summary = listed.records.find(record => record.sessionId === coding?.sessionId)
      const full = summary === undefined ? undefined : (await api.getOperation({ operationId: summary.operationId })).view
      liveView.current = full
      setConfig(info)
      setView(full)
      setError(undefined)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '构建记录不可用')
    }
  }, [sessionId])

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async (): Promise<void> => {
      await load()
      if (stopped) return
      const transient = liveView.current !== undefined
        && ['waiting', 'awaiting_confirmation', 'running', 'stopping'].includes(liveView.current.lifecycle)
      timer = setTimeout(() => { void tick() }, transient ? 1_000 : 3_000)
    }
    void tick()
    return () => {
      stopped = true
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [load])

  useEffect(() => {
    if (!detailOpen) return
    const onResize = (): void => setNarrow(window.innerWidth <= 1100)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [detailOpen])

  useEffect(() => {
    if (!detailOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closeDetail()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [closeDetail, detailOpen])

  useEffect(() => {
    if (!detailOpen || detail === undefined) return
    const transient = ['waiting', 'awaiting_confirmation', 'running', 'stopping'].includes(detail.lifecycle)
    if (!transient) return
    const timer = setTimeout(() => { void refreshDetail() }, 1_000)
    return () => clearTimeout(timer)
  }, [detail, detailOpen, refreshDetail])

  const confirmDetail = useCallback(async (): Promise<void> => {
    const api = host()
    if (api === undefined || detail?.pendingPlan === undefined) return
    setDetailBusy(true)
    setError(undefined)
    try {
      await api.confirmOperation({ operationId: detail.operationId, planDigest: detail.pendingPlan.planDigest })
      const result = await api.getOperation({ operationId: detail.operationId })
      setDetail(result.view)
      await load()
    } catch (confirmError) {
      setError(confirmError instanceof Error ? confirmError.message : '确认派发失败')
    } finally {
      setDetailBusy(false)
    }
  }, [detail, load])

  const submit = useCallback(async (): Promise<void> => {
    const api = host()
    if (api === undefined || config?.available !== true || config.configId === undefined || config.revision === undefined) return
    setBusy(true)
    setError(undefined)
    try {
      const desktop = await api.getView()
      if (sessionKey(desktop?.snapshot?.coding) !== sessionId) throw new Error('当前会话已切换，构建未提交')
      const receipt = await api.submitBuild({
        configId: config.configId,
        revision: config.revision,
        requestId: `req-${crypto.randomUUID()}`,
      })
      // 确认与详情在当前会话的右侧/主区面板完成，不再另开窗口。
      await openBuildDetail(receipt.operationId)
      await load()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '提交构建失败')
    } finally {
      setBusy(false)
    }
  }, [config, load, openBuildDetail, sessionId])

  const openDetail = useCallback((): void => {
    if (view === undefined) return
    void openBuildDetail(view.operationId)
  }, [openBuildDetail, view])

  if (!active) return null

  const status = view === undefined ? undefined : LIFECYCLE_LABELS[view.lifecycle] ?? view.lifecycle
  const outcome = view?.outcome === undefined ? undefined : OUTCOME_LABELS[view.outcome] ?? view.outcome
  const canBuild = config?.available === true && !busy
  const summary = view === undefined ? undefined : view.hexAvailable
    ? `可用 HEX · ${shortHash(view.artifacts[0]?.sha256 ?? '')} · ${view.artifacts[0]?.size ?? 0} B`
    : [outcome, view.failureLabel, view.notices[0] ?? view.reason].filter(Boolean).join(' · ')

  const detailStatus = detail === undefined ? undefined : LIFECYCLE_LABELS[detail.lifecycle] ?? detail.lifecycle
  const detailOutcome = detail?.outcome === undefined ? undefined : OUTCOME_LABELS[detail.outcome] ?? detail.outcome

  return (
    <>
      <div data-local-build-dock="" style={dockStyle}>
        <div style={rowStyle}>
          <button
            type="button" aria-label="构建" style={buttonStyle}
            disabled={!canBuild} onClick={() => { void submit() }}
          >
            {busy ? '提交中…' : '构建'}
          </button>
          <button type="button" aria-label="工程概览" style={buttonStyle} onClick={() => { void host()?.openOverviewWindow() }}>
            工程概览
          </button>
          <span className="muted" style={{ opacity: 0.72 }}>
            {config === undefined ? '读取构建配置…'
              : config.available === true ? `${config.displayName ?? config.configId ?? '构建配置'} @${config.revision ?? '?'}`
                : `构建不可用：${config.reason ?? '未知原因'}`}
          </span>
          {error === undefined ? null : <span style={{ color: 'var(--dsw-alias-state-error-primary, #c62828)' }}>{error}</span>}
        </div>
        {view === undefined ? null : (
          <div data-build-card="" data-operation-id={view.operationId} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={rowStyle}>
              <strong>{view.shortId}</strong>
              <span style={{ opacity: 0.8 }}>{view.configLabel} · 页面构建</span>
              <span data-build-status="">{status}{outcome === undefined ? '' : ` · ${outcome}`}</span>
            </div>
            {summary === undefined || summary === '' ? null : (
              <div data-build-summary="" style={{ opacity: 0.9, wordBreak: 'break-all' }}>{summary}</div>
            )}
            <div style={rowStyle}>
              <button type="button" style={buttonStyle} onClick={openDetail}>查看详情</button>
              <code style={{ opacity: 0.62, fontSize: 11 }}>{view.operationId}</code>
            </div>
          </div>
        )}
      </div>
      {detailOpen && detail !== undefined && typeof document !== 'undefined' ? createPortal(
        <div
          data-build-detail-backdrop=""
          style={{ position: 'fixed', inset: 0, zIndex: 1200, display: 'flex', justifyContent: 'flex-end', background: 'rgba(18, 26, 32, 0.32)' }}
          onMouseDown={event => { if (event.target === event.currentTarget) closeDetail() }}
        >
          <aside
            data-build-detail-panel=""
            data-operation-id={detail.operationId}
            role="dialog"
            aria-modal="true"
            aria-label={`构建详情 ${detail.shortId}`}
            style={{
              display: 'flex',
              flexDirection: 'column',
              width: narrow ? '100%' : 'min(520px, 44vw)',
              height: '100%',
              minWidth: 0,
              background: 'var(--dsw-alias-bg-layer-1, #fff)',
              color: 'var(--dsw-alias-label-primary, inherit)',
              borderLeft: narrow ? '0' : '1px solid var(--dsw-alias-stroke-base, rgba(0,0,0,0.16))',
              boxShadow: '-12px 0 32px rgba(0, 0, 0, 0.16)',
            }}
          >
            <header style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, padding: '16px 18px', borderBottom: '1px solid var(--dsw-alias-stroke-base, rgba(0,0,0,0.12))' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ opacity: 0.65, fontSize: 11 }}>构建详情 · 同一条操作记录</div>
                <h2 style={{ margin: '4px 0 0', fontSize: 16 }}>{detail.shortId} · {detail.configLabel}</h2>
                <div data-build-detail-status="" style={{ marginTop: 4, fontSize: 12 }}>
                  {detailStatus}{detailOutcome === undefined ? '' : ` · ${detailOutcome}`}
                </div>
              </div>
              <button type="button" autoFocus style={buttonStyle} onClick={closeDetail}>关闭</button>
            </header>
            <div style={{ overflow: 'auto', padding: '14px 18px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              {error === undefined ? null : <div style={{ color: 'var(--dsw-alias-state-error-primary, #c62828)', fontSize: 12 }}>{error}</div>}
              <dl style={{ display: 'grid', gridTemplateColumns: '88px minmax(0, 1fr)', gap: '8px 12px', margin: 0, fontSize: 12 }}>
                <dt style={{ opacity: 0.65 }}>操作编号</dt>
                <dd style={{ margin: 0, overflowWrap: 'anywhere' }}><code>{detail.operationId}</code></dd>
                <dt style={{ opacity: 0.65 }}>生命周期</dt>
                <dd style={{ margin: 0 }}>{detailStatus}</dd>
                <dt style={{ opacity: 0.65 }}>结果</dt>
                <dd style={{ margin: 0 }}>{detailOutcome ?? '尚未产生'}</dd>
                {detail.failureLabel === undefined ? null : <><dt style={{ opacity: 0.65 }}>失败原因</dt><dd style={{ margin: 0 }}>{detail.failureLabel}</dd></>}
                {detail.reason === undefined ? null : <><dt style={{ opacity: 0.65 }}>说明</dt><dd style={{ margin: 0, overflowWrap: 'anywhere' }}>{detail.reason}</dd></>}
                {detail.notices.length === 0 ? null : <><dt style={{ opacity: 0.65 }}>提示</dt><dd style={{ margin: 0 }}>{detail.notices.join('；')}</dd></>}
              </dl>

              {detail.pendingPlan === undefined ? null : (
                <section data-build-pending-plan="" style={{ border: '1px solid var(--dsw-alias-stroke-base, rgba(0,0,0,0.16))', borderRadius: 8, padding: 12 }}>
                  <h3 style={{ margin: '0 0 8px', fontSize: 13 }}>待确认的执行计划</h3>
                  <div style={{ fontSize: 11, opacity: 0.72, marginBottom: 8 }}>确认对象是下面这份计划；计划或输入变化后会退回待确认。</div>
                  <code style={{ display: 'block', fontSize: 11, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{detail.pendingPlan.executable} {detail.pendingPlan.argv.join(' ')}</code>
                  <div style={{ marginTop: 8, fontSize: 11, display: 'grid', gap: 4 }}>
                    <span>工作目录：<code>{detail.pendingPlan.cwd}</code></span>
                    <span>输出范围：<code>{detail.pendingPlan.outputScope}</code></span>
                    <span>写入范围：{detail.pendingPlan.writeScopes.length === 0 ? '未登记' : detail.pendingPlan.writeScopes.join('、')}</span>
                    <span>输入文件：{detail.pendingPlan.inputFileCount} 个；确认等级：{detail.pendingPlan.requiredConfirmation}</span>
                    {detail.pendingPlan.isolation === undefined ? null : <span>隔离：{detail.pendingPlan.isolation.level}{detail.pendingPlan.isolation.reasons.length === 0 ? '' : `（${detail.pendingPlan.isolation.reasons.join('；')}）`}</span>}
                    {detail.pendingPlan.evidenceGaps.length === 0 ? null : <span>证据缺口：{detail.pendingPlan.evidenceGaps.join('；')}</span>}
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                    <button type="button" style={buttonStyle} disabled={detailBusy || detail.canConfirm !== true} onClick={() => { void confirmDetail() }}>
                      {detailBusy ? '确认中…' : '确认并派发'}
                    </button>
                  </div>
                </section>
              )}

              <section>
                <h3 style={{ margin: '0 0 6px', fontSize: 13 }}>产物</h3>
                {detail.artifacts.length === 0 ? <div style={{ fontSize: 11, opacity: 0.72 }}>没有可用产物指纹。</div> : detail.artifacts.map(artifact => (
                  <div key={artifact.sha256} style={{ fontSize: 11, overflowWrap: 'anywhere' }}>
                    {artifact.label ?? '产物'} · {artifact.size} B · <code>{artifact.sha256}</code>
                  </div>
                ))}
              </section>

              <section>
                <h3 style={{ margin: '0 0 6px', fontSize: 13 }}>日志</h3>
                {detail.logs.length === 0 ? <div style={{ fontSize: 11, opacity: 0.72 }}>还没有日志。</div> : (
                  <pre style={{ margin: 0, maxHeight: 220, overflow: 'auto', fontSize: 11, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', background: 'var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.04))', padding: 8, borderRadius: 6 }}>
                    {detail.logs.slice(-12).map(line => `${line.seq}  ${line.text}`).join('\n')}
                  </pre>
                )}
              </section>
            </div>
          </aside>
        </div>,
        document.body,
      ) : null}
    </>
  )
}
