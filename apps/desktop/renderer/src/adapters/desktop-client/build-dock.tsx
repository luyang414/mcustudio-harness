import type {
  BuildActionRequest, BuildListQuery, BuildRecordQuery, BuildRecordView, BuildSubmitRequest,
  BuildConfirmRequest, BuildRecheckRequest, BuildSummaryView,
} from '@agent-desktop/desktop-protocol'
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'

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
  listOperations(input: BuildListQuery): Promise<{ records: BuildSummaryView[] }>
  getOperation(input: BuildRecordQuery): Promise<{ view: BuildRecordView }>
  confirmOperation(input: BuildConfirmRequest): Promise<unknown>
  buildAction?(input: BuildActionRequest): Promise<unknown>
  confirmRelease?(input: BuildRecheckRequest): Promise<unknown>
  submitBuild(input: BuildSubmitRequest): Promise<{ operationId: string }>
  openOverviewWindow(): Promise<boolean>
}

export type OpenBuildDetails = (operationId: string, restoreFocus: () => void) => void

const activeLifecycles = new Set(['waiting', 'awaiting_confirmation', 'running', 'stopping'])
const releaseLabels: Record<BuildRecordView['release']['state'], string> = {
  active: '未涉及',
  none: '未涉及',
  release_pending: '待核对',
  released: '已核实释放',
}

const dockStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: '4px 12px',
  padding: '6px 20px',
  borderBottom: '1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12))',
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
  font: 'inherit',
}

const rowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }
const errorStyle: CSSProperties = { color: 'var(--dsw-alias-state-error-primary, #c62828)' }

function host(): LocalBuildHost | undefined {
  return (globalThis as { localDshHost?: LocalBuildHost }).localDshHost
}

function matchesSession(coding: { workspaceId?: string; sessionId?: string } | undefined, sessionId: string): boolean {
  return coding?.workspaceId !== undefined && coding.sessionId !== undefined
    && `${coding.workspaceId}:${coding.sessionId}` === sessionId
}

function captureOpeningPosition(button: HTMLButtonElement): () => void {
  const scroller = button.closest('[data-conversation-content]')?.querySelector<HTMLElement>('[data-conversation-scroll]')
  const scrollTop = scroller?.scrollTop
  return () => {
    if (!button.isConnected) return
    if (scroller !== null && scroller !== undefined && scrollTop !== undefined) scroller.scrollTop = scrollTop
    button.focus({ preventScroll: true })
  }
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

const buildStatus = (view: BuildRecordView): string => view.outcomeLabel ?? view.lifecycleLabel

export async function readBuildDetail(
  getOperation: LocalBuildHost['getOperation'],
  sessionId: string,
  operationId: string,
  previous?: BuildRecordView,
): Promise<BuildRecordView> {
  const { view } = await getOperation({
    operationId,
    ...(previous === undefined ? {} : { afterLogSeq: previous.nextAfterLogSeq }),
  })
  if (view.sessionId !== sessionId || view.operationId !== operationId) {
    throw new Error('操作不属于当前会话或与请求的记录不一致')
  }
  return previous === undefined ? view : { ...view, logs: [...previous.logs, ...view.logs] }
}

export function BuildDock({ sessionId, openDetails }: { sessionId: string; openDetails: OpenBuildDetails }): React.JSX.Element | null {
  const [active, setActive] = useState(false)
  const [config, setConfig] = useState<BuildConfigInfo>()
  const [view, setView] = useState<BuildRecordView>()
  const [loadError, setLoadError] = useState<string>()
  const [submitError, setSubmitError] = useState<string>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const api = host()
    if (api === undefined) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async (): Promise<void> => {
      let delay = 3_000
      try {
        const coding = (await api.getView())?.snapshot?.coding
        if (disposed) return
        if (!matchesSession(coding, sessionId) || coding?.sessionId === undefined) {
          setActive(false)
          setView(undefined)
          setConfig(undefined)
          return
        }
        setActive(true)
        const [info, listed] = await Promise.all([api.configInfo(), api.listOperations({ limit: 20 })])
        const summary = listed.records.find(record => record.sessionId === coding.sessionId)
        const full = summary === undefined ? undefined
          : (await api.getOperation({ operationId: summary.operationId, limit: 1 })).view
        if (disposed) return
        setConfig(info)
        setView(full?.sessionId === coding.sessionId ? full : undefined)
        setLoadError(undefined)
        if (full !== undefined && activeLifecycles.has(full.lifecycle)) delay = 1_000
      } catch (error) {
        if (!disposed) setLoadError(errorText(error, '构建记录不可用'))
      } finally {
        if (!disposed) timer = setTimeout(() => { void tick() }, delay)
      }
    }
    void tick()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [sessionId])

  async function submit(button: HTMLButtonElement): Promise<void> {
    const api = host()
    if (api === undefined || config?.available !== true || config.configId === undefined || config.revision === undefined) return
    const restore = captureOpeningPosition(button)
    setBusy(true)
    setSubmitError(undefined)
    try {
      const desktop = await api.getView()
      if (!matchesSession(desktop?.snapshot?.coding, sessionId)) throw new Error('当前会话已切换，构建未提交')
      const receipt = await api.submitBuild({
        configId: config.configId,
        revision: config.revision,
        requestId: `req-${crypto.randomUUID()}`,
      })
      if (button.isConnected) openDetails(receipt.operationId, restore)
    } catch (error) {
      setSubmitError(errorText(error, '提交构建失败'))
    } finally {
      setBusy(false)
    }
  }

  if (!active || (config?.available !== true && view === undefined)) return null

  // The bridge exposes one configured build profile for this session.
  const configLabel = config?.displayName ?? config?.configId ?? '构建配置'
  const reason = view?.release.state === 'release_pending' ? '资源释放仍待核对'
    : view?.hexAvailable ? '可用 HEX' : view?.failureLabel ?? view?.reason ?? view?.notices[0]

  return (
    <div data-local-build-dock="" style={dockStyle}>
      <div style={rowStyle}>
        <button type="button" aria-label="构建" style={buttonStyle} disabled={config?.available !== true || busy}
          onClick={event => { void submit(event.currentTarget) }}>
          {busy ? '提交中…' : '构建'}
        </button>
        <button type="button" style={buttonStyle} onClick={() => { void host()?.openOverviewWindow() }}>工程概览</button>
        <span>
          {config === undefined ? '读取构建配置…'
            : config.available ? `工程默认：${configLabel} @${config.revision ?? '?'}`
              : `构建不可用：${config.reason ?? '未知原因'}`}
        </span>
      </div>
      {submitError === undefined && loadError === undefined ? null : <div role="status" style={errorStyle}>{submitError ?? loadError}</div>}
      {view === undefined ? null : (
        <div data-build-card="" data-operation-id={view.operationId} style={rowStyle}>
          <strong>{view.shortId}</strong>
          <span>{view.configLabel} · 页面构建</span>
          <span data-build-status="">{buildStatus(view)}</span>
          {reason === undefined ? null : <div data-build-summary="" style={{ overflowWrap: 'anywhere' }}>{reason}</div>}
          <div>
            <button type="button" style={buttonStyle} onClick={event => {
              setSubmitError(undefined)
              try { openDetails(view.operationId, captureOpeningPosition(event.currentTarget)) }
              catch (error) { setSubmitError(errorText(error, '打开构建详情失败')) }
            }}>查看详情</button>
          </div>
        </div>
      )}
    </div>
  )
}

type DetailAction = 'confirm' | 'cancel' | 'stop' | 'recheck' | 'logs'

export async function requestBuildAction(
  api: Pick<LocalBuildHost, 'confirmOperation' | 'buildAction' | 'confirmRelease'>,
  record: BuildRecordView,
  action: DetailAction,
): Promise<void> {
  const { operationId } = record
  if (action === 'confirm' && record.canConfirm && record.pendingPlan !== undefined) {
    await api.confirmOperation({ operationId, planDigest: record.pendingPlan.planDigest })
  } else if ((action === 'cancel' && record.canCancel) || (action === 'stop' && record.canStop)) {
    await api.buildAction?.({ operationId, action })
  } else if (action === 'recheck' && record.canRecheckRelease) {
    await api.confirmRelease?.({ operationId })
  }
}

export function BuildRecordDetails({ view, busy, onAction, canAct = true, canRecheck = true }: {
  view: BuildRecordView
  busy: boolean
  onAction: (action: DetailAction) => void
  canAct?: boolean
  canRecheck?: boolean
}): React.JSX.Element {
  const plan = view.pendingPlan
  const isolation = view.isolation ?? plan?.isolation
  const release = view.release
  // The Host also provides a legacy unknown-result notice that predates release verification.
  const notices = release.state === 'released'
    ? view.notices.filter(notice => !notice.startsWith('结果未知：执行链是否完全释放尚未核实'))
    : view.notices
  return (
    <>
      <dl style={{ display: 'grid', gridTemplateColumns: '88px minmax(0, 1fr)', gap: '8px 12px', margin: 0, overflowWrap: 'anywhere' }}>
        <dt>操作编号</dt><dd style={{ margin: 0 }}><code>{view.operationId}</code></dd>
        <dt>生命周期</dt><dd style={{ margin: 0 }}>{view.lifecycleLabel}</dd>
        <dt>构建结果</dt><dd style={{ margin: 0 }}>{view.outcomeLabel ?? '尚未产生'}</dd>
        <dt>资源释放</dt>
        <dd style={{ margin: 0 }}>{releaseLabels[release.state]}{release.evidence === undefined ? null : ` · ${release.evidence}`}</dd>
        {view.failureLabel === undefined ? null : <><dt>失败原因</dt><dd style={{ margin: 0 }}>{view.failureLabel}</dd></>}
        {view.reason === undefined ? null : <><dt>说明</dt><dd style={{ margin: 0 }}>{view.reason}</dd></>}
        {isolation === undefined ? null : <><dt>Windows ACL</dt><dd style={{ margin: 0 }}>
          {isolation.level === 'acl-partial' ? '部分生效（DACL-only）' : '已启用'}
          {isolation.reasons.length === 0 ? null : ` · ${isolation.reasons.join('；')}`}
        </dd></>}
        {notices.length === 0 ? null : <><dt>提示</dt><dd style={{ margin: 0 }}>{notices.join('；')}</dd></>}
      </dl>

      {plan === undefined ? null : (
        <section data-build-pending-plan="" style={{ ...dockStyle, margin: 0 }}>
          <h3 style={{ margin: 0, fontSize: 13 }}>待确认的执行计划</h3>
          <div>确认绑定到以下计划。计划或输入变化后需要重新确认。</div>
          <code style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{[plan.executable, ...plan.argv].join(' ')}</code>
          <div style={{ display: 'grid', gap: 4, overflowWrap: 'anywhere' }}>
            <span>工作目录：<code>{plan.cwd}</code></span>
            <span>输出范围：<code>{plan.outputScope}</code></span>
            <span>写入范围：{plan.writeScopes.length === 0 ? '未登记' : plan.writeScopes.join('、')}</span>
            <span>输入文件：{plan.inputFileCount} 个 · 确认等级：{plan.requiredConfirmation}</span>
            {plan.evidenceGaps.length === 0 ? null : <span>证据缺口：{plan.evidenceGaps.join('；')}</span>}
          </div>
          <div>
            <button type="button" style={buttonStyle} disabled={busy || !view.canConfirm} onClick={() => { onAction('confirm') }}>
              确认并派发
            </button>
          </div>
        </section>
      )}

      {(canAct && (view.canCancel || view.canStop)) || (canRecheck && view.canRecheckRelease) ? <div style={rowStyle}>
        {canAct && view.canCancel && <button type="button" style={buttonStyle} disabled={busy}
          onClick={() => { onAction('cancel') }}>取消构建</button>}
        {canAct && view.canStop && <button type="button" style={buttonStyle} disabled={busy}
          onClick={() => { onAction('stop') }}>停止构建</button>}
        {canRecheck && view.canRecheckRelease && <button type="button" style={buttonStyle} disabled={busy}
          onClick={() => { onAction('recheck') }}>重新核对释放</button>}
      </div> : null}

      <section>
        <h3 style={{ margin: '0 0 6px', fontSize: 13 }}>产物</h3>
        {!view.hexAvailable || view.artifacts.length === 0 ? <div>暂无已确认产物</div> : view.artifacts.map(artifact => (
          <div key={artifact.artifactId} style={{ overflowWrap: 'anywhere' }}>
            HEX · {artifact.size} B · <code>{artifact.sha256}</code>
          </div>
        ))}
      </section>

      {view.evidence.length === 0 ? null : (
        <section>
          <h3 style={{ margin: '0 0 6px', fontSize: 13 }}>构建证据</h3>
          <ul style={{ margin: 0, overflowWrap: 'anywhere' }}>
            {view.evidence.map(item => <li key={item.evidenceId}>{item.kind} · {item.locator ?? item.source}</li>)}
          </ul>
        </section>
      )}

      <section>
        <h3 style={{ margin: '0 0 6px', fontSize: 13 }}>日志</h3>
        {view.logs.length === 0 ? <div>还没有日志。</div> : (
          <pre style={{ margin: 0, fontSize: 11, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
            background: 'var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.04))', padding: 8, borderRadius: 6 }}>
            {view.logs.map(line => `${line.seq}  ${line.text}`).join('\n')}
          </pre>
        )}
        <div style={{ ...rowStyle, marginTop: 8 }}>
          <button type="button" style={buttonStyle} disabled={busy} onClick={() => { onAction('logs') }}>
            {view.hasMoreLogs ? '加载更多日志' : '刷新日志'}
          </button>
        </div>
      </section>
    </>
  )
}

export function BuildDetailPanel({ sessionId, operationId, visible, close, openRevision }: {
  sessionId: string
  operationId: string
  visible: boolean
  close: () => void
  openRevision: number
}): React.JSX.Element {
  const [view, setView] = useState<BuildRecordView>()
  const [readError, setReadError] = useState<string>()
  const [actionError, setActionError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const latest = useRef<BuildRecordView>()
  const actionInFlight = useRef(false)
  const readInFlight = useRef<Promise<void>>()
  const closeButton = useRef<HTMLButtonElement>(null)

  const refresh = useCallback(async (): Promise<void> => {
    const api = host()
    if (api === undefined) return
    try {
      const coding = (await api.getView())?.snapshot?.coding
      if (!matchesSession(coding, sessionId) || coding?.sessionId === undefined) return
      const updated = await readBuildDetail(api.getOperation, coding.sessionId, operationId, latest.current)
      latest.current = updated
      setView(updated)
      setReadError(undefined)
    } catch (error) {
      setReadError(errorText(error, '读取构建详情失败'))
    }
  }, [sessionId, operationId])

  const refreshIfIdle = useCallback((): void => {
    if (actionInFlight.current || readInFlight.current !== undefined) return
    readInFlight.current = refresh().finally(() => { readInFlight.current = undefined })
  }, [refresh])

  useEffect(() => {
    if (!visible) return
    void refreshIfIdle()
    const timer = setInterval(() => {
      const current = latest.current
      if (current === undefined || activeLifecycles.has(current.lifecycle)) void refreshIfIdle()
    }, 1_000)
    return () => { clearInterval(timer) }
  }, [openRevision, refreshIfIdle, visible])

  useEffect(() => {
    if (!visible) return
    // The native tab activation may focus its pane first.
    const frame = requestAnimationFrame(() => { closeButton.current?.focus({ preventScroll: true }) })
    return () => { cancelAnimationFrame(frame) }
  }, [openRevision, visible])

  async function act(action: DetailAction): Promise<void> {
    const api = host()
    const record = view
    if (api === undefined || !visible || actionInFlight.current) return
    actionInFlight.current = true
    setBusy(true)
    setActionError(undefined)
    try {
      await readInFlight.current
      const coding = (await api.getView())?.snapshot?.coding
      if (!matchesSession(coding, sessionId)) throw new Error('当前会话已切换')
      // Use the plan and state from the control the user clicked, even if a poll has just advanced the record.
      if (record !== undefined) await requestBuildAction(api, record, action)
    } catch (error) {
      setActionError(errorText(error, '构建操作失败'))
    } finally {
      await refresh()
      actionInFlight.current = false
      setBusy(false)
    }
  }

  return (
    <aside data-build-detail-panel="" data-operation-id={operationId} aria-label="构建详情"
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        close()
      }}
      style={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', height: '100%', minWidth: 0, minHeight: 0,
        background: 'var(--dsw-alias-bg-base, #fff)', color: 'var(--dsw-alias-label-primary, inherit)', fontSize: 12 }}>
      <header style={{ ...rowStyle, justifyContent: 'space-between', padding: '12px 16px',
        borderBottom: '1px solid var(--dsw-alias-stroke-base, rgba(0,0,0,0.12))' }}>
        <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <h2 style={{ margin: 0, fontSize: 15 }}>{view === undefined ? '构建详情' : `${view.shortId} · ${view.configLabel}`}</h2>
          <div data-build-detail-status="" aria-live="polite">{view === undefined ? null : buildStatus(view)}</div>
        </div>
        <button ref={closeButton} type="button" style={buttonStyle} onClick={close}>
          <span data-build-close-label="">关闭</span>
          <span data-build-back-label="" style={{ display: 'none' }}>返回会话</span>
        </button>
      </header>
      <div style={{ overflow: 'auto', padding: '12px 16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        {actionError === undefined && readError === undefined ? null : <div role="status" style={errorStyle}>{actionError ?? readError}</div>}
        {view === undefined ? (
          readError === undefined ? <div role="status">读取构建详情…</div>
            : <button type="button" style={buttonStyle} disabled={busy} onClick={() => { void act('logs') }}>重新读取</button>
        ) : (
          <BuildRecordDetails view={view} busy={busy} canAct={host()?.buildAction !== undefined}
            canRecheck={host()?.confirmRelease !== undefined} onAction={action => { void act(action) }} />
        )}
      </div>
    </aside>
  )
}
