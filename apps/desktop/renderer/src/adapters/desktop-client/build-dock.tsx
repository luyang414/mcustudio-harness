import type {
  BuildActionRequest, BuildListQuery, BuildListResult, BuildRecordQuery, BuildRecordView,
  BuildConfirmRequest, BuildPreparation, BuildRecheckRequest, BuildSubmitResult, BuildSummaryView,
} from '@agent-desktop/desktop-protocol'
import { Fragment, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { describeConfirmReceipt } from './confirm-receipt'

interface LocalBuildHost {
  getView(): Promise<{ hostInstanceId?: string; snapshot?: { coding?: { workspaceId?: string; sessionId?: string } } } | undefined>
  prepareBuild(sessionId: string): Promise<BuildPreparation>
  listOperations(input: BuildListQuery): Promise<BuildListResult>
  getOperation(input: BuildRecordQuery): Promise<{ view: BuildRecordView }>
  confirmOperation(input: BuildConfirmRequest): Promise<BuildSubmitResult>
  buildAction?(input: BuildActionRequest): Promise<unknown>
  confirmRelease?(input: BuildRecheckRequest): Promise<unknown>
  submitBuild(candidateId: string, requestId: string, expectedSessionId: string): Promise<{ operationId: string }>
}

export type OpenBuildDetails = (operationId: string, restoreFocus: () => void) => void

interface SessionBuildProps {
  sessionId: string
  openDetails: OpenBuildDetails
}

interface SessionBuildPage extends BuildListResult {
  latest?: BuildRecordView
}

type BuildHistoryScope = 'session' | 'project'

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
const historyStyle: CSSProperties = {
  display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 0,
  color: 'var(--dsw-alias-label-primary, inherit)', fontSize: 12,
}
// DSH renders the active view inside the conversation scroll body, alongside the dock.
const historyLayout = '[data-conversation-content]:has([data-conversation-scroll] [data-session-build-view])'
  + ' > [data-local-build-dock] { display: none !important; }'

function host(): LocalBuildHost | undefined {
  return (globalThis as { localDshHost?: LocalBuildHost }).localDshHost
}

function matchesSession(coding: { workspaceId?: string; sessionId?: string } | undefined, sessionId: string): boolean {
  return coding?.workspaceId !== undefined && coding.sessionId !== undefined
    && `${coding.workspaceId}:${coding.sessionId}` === sessionId
}

function captureOpeningPosition(button: HTMLButtonElement): () => void {
  const scroller = button.closest<HTMLElement>('[data-conversation-scroll]')
    ?? button.closest('[data-conversation-content]')?.querySelector<HTMLElement>('[data-conversation-scroll]')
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

const buildStatus = (view: BuildSummaryView): string => view.outcomeLabel ?? view.lifecycleLabel
const toolchainLabels: Record<NonNullable<BuildSummaryView['toolchain']>, string> = {
  gcc: 'GCC/Make',
  'keil-mdk': 'Keil MDK',
  'cmake-gcc': 'CMake',
  'iar-ewarm': 'IAR EWARM',
}
const toolchainLabel = (toolchain: NonNullable<BuildSummaryView['toolchain']>): string => toolchainLabels[toolchain]
const phaseNames = { configure: '配置', build: '编译' }
const phaseStatuses = { not_started: '未启动', succeeded: '成功', failed: '失败', stopped: '已停止', skipped: '已跳过', unknown: '结果未知' }

export async function readBuildDetail(
  getOperation: LocalBuildHost['getOperation'],
  sessionId: string | undefined,
  operationId: string,
  previous?: BuildRecordView,
): Promise<BuildRecordView> {
  const { view } = await getOperation({
    operationId,
    ...(previous === undefined ? {} : { afterLogSeq: previous.nextAfterLogSeq }),
  })
  if (view.operationId !== operationId || (sessionId !== undefined && view.sessionId !== sessionId)) {
    throw new Error('操作不属于当前会话或与请求的记录不一致')
  }
  return previous === undefined ? view : { ...view, logs: [...previous.logs, ...view.logs] }
}

export async function readSessionBuildPage(
  api: Pick<LocalBuildHost, 'getView' | 'listOperations' | 'getOperation'>,
  sessionId: string,
  history: boolean,
  cursor?: string,
  scope: BuildHistoryScope = 'session',
): Promise<SessionBuildPage | undefined> {
  const initial = await api.getView()
  const coding = initial?.snapshot?.coding
  const hostSessionId = coding?.sessionId
  if (hostSessionId === undefined || !matchesSession(coding, sessionId)) return undefined
  const entireProject = history && scope === 'project'

  const listed = await api.listOperations({
    ...(entireProject ? {} : { sessionId: hostSessionId }),
    limit: history ? 20 : 1,
    ...(cursor === undefined ? {} : { cursor }),
  })
  const records = entireProject ? listed.records : listed.records.filter(record => record.sessionId === hostSessionId)
  const summary = records[0]
  const latest = history || summary === undefined ? undefined
    : (await api.getOperation({ operationId: summary.operationId, limit: 1 })).view
  const current = await api.getView()
  if (current?.hostInstanceId !== initial?.hostInstanceId || !matchesSession(current?.snapshot?.coding, sessionId)) return undefined

  return {
    ...listed, records,
    ...(latest?.sessionId === hostSessionId && latest.operationId === summary?.operationId ? { latest } : {}),
  }
}

export async function prepareSessionBuild(
  api: Pick<LocalBuildHost, 'getView' | 'prepareBuild' | 'submitBuild'>,
  sessionId: string,
  candidateId: string | undefined,
  requestId: string,
  isControlConnected: () => boolean,
): Promise<Exclude<BuildPreparation, { status: 'ready' }> | { status: 'submitted'; operationId: string }> {
  const initial = await api.getView()
  const coding = initial?.snapshot?.coding
  if (coding?.sessionId === undefined || !matchesSession(coding, sessionId) || !isControlConnected()) {
    throw new Error('当前会话已切换，构建未提交')
  }
  const prepared = candidateId === undefined ? await api.prepareBuild(coding.sessionId) : undefined
  const current = await api.getView()
  if (current?.hostInstanceId !== initial?.hostInstanceId || !matchesSession(current?.snapshot?.coding, sessionId)
    || !isControlConnected()) throw new Error('当前会话已切换，构建未提交')
  if (prepared !== undefined && prepared.status !== 'ready') return prepared
  const selectedId = candidateId ?? prepared?.candidate.id
  if (selectedId === undefined) throw new Error('未找到可提交的构建候选')
  const { operationId } = await api.submitBuild(selectedId, requestId, coding.sessionId)
  return { status: 'submitted', operationId }
}

function BuildCard({ record, reason, onOpen }: {
  record: BuildSummaryView
  reason: string | undefined
  onOpen: (operationId: string, button: HTMLButtonElement) => void
}): React.JSX.Element {
  const summary = reason ?? (record.hexAvailable ? '可用 HEX' : undefined)
  return (
    <div data-build-card="" data-operation-id={record.operationId} style={rowStyle}>
      <strong>{record.shortId}</strong>
      <span>{record.toolchain === undefined ? record.configLabel : `${toolchainLabel(record.toolchain)} · ${record.configLabel}`}</span>
      <span data-build-status="">{buildStatus(record)}</span>
      {summary === undefined ? null : <div data-build-summary="" style={{ overflowWrap: 'anywhere' }}>{summary}</div>}
      <div>
        <button type="button" style={buttonStyle} onClick={event => { onOpen(record.operationId, event.currentTarget) }}>
          查看详情
        </button>
      </div>
    </div>
  )
}

export function BuildDock(props: SessionBuildProps): React.JSX.Element {
  return <SessionBuilds key={props.sessionId} {...props} history={false} />
}

export function SessionBuildView(props: SessionBuildProps): React.JSX.Element {
  return <SessionBuilds key={props.sessionId} {...props} history />
}

export function ProjectBuildHistory(props: SessionBuildProps): React.JSX.Element {
  return <SessionBuilds key={props.sessionId} {...props} history scope="project" />
}

function SessionBuilds({ sessionId, openDetails, history, scope = 'session' }: SessionBuildProps & {
  history: boolean
  scope?: BuildHistoryScope
}): React.JSX.Element | null {
  const [loaded, setLoaded] = useState<{ cursor: string | undefined; page: SessionBuildPage }>()
  const [cursors, setCursors] = useState<string[]>([])
  const [refreshRevision, setRefreshRevision] = useState(0)
  const [loadError, setLoadError] = useState<string>()
  const [submitError, setSubmitError] = useState<string>()
  const [preparation, setPreparation] = useState<Exclude<BuildPreparation, { status: 'ready' }>>()
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const buildButton = useRef<HTMLButtonElement>(null)
  const cursor = cursors.at(-1)

  useEffect(() => {
    const api = host()
    if (api === undefined) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async (): Promise<void> => {
      let delay = 3_000
      try {
        const page = await readSessionBuildPage(api, sessionId, history, cursor, scope)
        if (disposed) return
        setLoaded(page === undefined ? undefined : { cursor, page })
        setLoadError(undefined)
        if (page?.records.some(record => activeLifecycles.has(record.lifecycle))) delay = 1_000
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
  }, [cursor, history, refreshRevision, scope, sessionId])

  const page = loaded !== undefined && loaded.cursor === cursor ? loaded.page : undefined
  const view = page?.latest

  async function submit(button: HTMLButtonElement, candidateId?: string): Promise<void> {
    const api = host()
    if (api === undefined || submitting.current) return
    const restore = captureOpeningPosition(buildButton.current ?? button)
    submitting.current = true
    setBusy(true)
    setSubmitError(undefined)
    try {
      const receipt = await prepareSessionBuild(api, sessionId, candidateId, `req-${crypto.randomUUID()}`, () => button.isConnected)
      if (!button.isConnected) return
      if (receipt.status !== 'submitted') {
        setPreparation(receipt)
        return
      }
      setPreparation(undefined)
      setCursors([])
      setRefreshRevision(revision => revision + 1)
      const current = await api.getView().catch(() => undefined)
      if (button.isConnected && matchesSession(current?.snapshot?.coding, sessionId)) {
        showDetails(receipt.operationId, restore)
      }
    } catch (error) {
      setPreparation(undefined)
      setSubmitError(errorText(error, '提交构建失败'))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  function showDetails(operationId: string, restore: () => void): void {
    setSubmitError(undefined)
    try { openDetails(operationId, restore) }
    catch (error) { setSubmitError(errorText(error, '打开构建详情失败')) }
  }

  function openCard(operationId: string, button: HTMLButtonElement): void {
    showDetails(operationId, captureOpeningPosition(button))
  }

  if (!history && loaded === undefined && loadError === undefined) return null
  const reason = view?.release.state === 'release_pending' ? '资源释放仍待核对'
    : view?.hexAvailable ? '可用 HEX' : view?.failureLabel ?? view?.reason ?? view?.notices[0]
  const submitControl = scope === 'project' ? null : (
    <div style={rowStyle}>
      <button ref={buildButton} type="button" aria-label="构建" style={buttonStyle} disabled={busy}
        onClick={event => { void submit(event.currentTarget) }}>
        {busy ? '提交中…' : '构建'}
      </button>
      {preparation?.status === 'choose' ? (
        <div role="group" aria-label="选择构建入口" style={rowStyle}>
          <span>选择构建入口</span>
          {preparation.entries.map(entry => (
            <button key={entry.id} type="button" style={buttonStyle} disabled={busy}
              onClick={event => { void submit(event.currentTarget, entry.id) }}>
              {toolchainLabel(entry.toolchain)} · {entry.entryPath} · {entry.target}
              {entry.toolchain === 'iar-ewarm' ? ` · ${entry.toolVersion} · ${entry.toolPath}` : null}
            </button>
          ))}
        </div>
      ) : null}
      {preparation?.status === 'unavailable' ? (
        <div>
          <div role="status">{preparation.message}</div>
          {preparation.detail === undefined ? null : <details><summary>诊断详情</summary>{preparation.detail}</details>}
        </div>
      ) : null}
    </div>
  )
  const error = submitError ?? loadError
  const errorNotice = error === undefined ? null : <div role="status" style={errorStyle}>{error}</div>

  if (history) {
    const nextCursor = page?.nextCursor
    return (
      <section {...(scope === 'session' ? { 'data-session-build-view': '' } : { 'data-project-build-history': '' })}
        aria-label={scope === 'session' ? '构建记录' : '工程构建记录'} style={historyStyle}>
        {scope === 'session' ? <style>{historyLayout}</style> : null}
        <div style={dockStyle}>
          {submitControl}
          <button type="button" style={buttonStyle} onClick={() => { setRefreshRevision(revision => revision + 1) }}>刷新</button>
          {errorNotice}
        </div>
        <div style={{ display: 'grid', gap: 12, padding: '12px 20px' }}>
          {page === undefined ? (loadError === undefined ? <div role="status">读取构建记录…</div> : null)
            : page.records.length === 0 ? (
              <div>
                <div>{scope === 'project' ? '此工程暂无通过「构建」发起的记录。' : '此会话暂无通过「构建」发起的记录。'}</div>
                {scope === 'session' ? <div>在会话中查看 Agent 直接运行的命令及其输出。</div> : null}
              </div>
            )
              : page.records.map(record => <BuildCard key={record.operationId} record={record} reason={undefined} onOpen={openCard} />)}
          {cursor === undefined && nextCursor === undefined ? null : (
            <nav aria-label="构建记录分页" style={rowStyle}>
              <button type="button" style={buttonStyle} disabled={cursor === undefined} onClick={() => {
                setLoadError(undefined)
                setCursors(previous => previous.slice(0, -1))
              }}>上一页</button>
              <button type="button" style={buttonStyle} disabled={nextCursor === undefined} onClick={() => {
                if (nextCursor === undefined) return
                setLoadError(undefined)
                setCursors(previous => [...previous, nextCursor])
              }}>下一页</button>
            </nav>
          )}
        </div>
      </section>
    )
  }

  return (
    <div data-local-build-dock="" style={dockStyle}>
      {submitControl}
      {errorNotice}
      {view === undefined ? null : <BuildCard record={view} reason={reason} onOpen={openCard} />}
    </div>
  )
}

type DetailAction = 'confirm' | 'cancel' | 'stop' | 'recheck' | 'logs'

export async function requestBuildAction(
  api: Pick<LocalBuildHost, 'confirmOperation' | 'buildAction' | 'confirmRelease'>,
  record: BuildRecordView,
  action: DetailAction,
): Promise<BuildSubmitResult | undefined> {
  const { operationId } = record
  if (action === 'confirm' && record.canConfirm && record.pendingPlan !== undefined) {
    return api.confirmOperation({ operationId, planDigest: record.pendingPlan.planDigest })
  } else if ((action === 'cancel' && record.canCancel) || (action === 'stop' && record.canStop)) {
    await api.buildAction?.({ operationId, action })
  } else if (action === 'recheck' && record.canRecheckRelease) {
    await api.confirmRelease?.({ operationId })
  }
  return undefined
}

export function BuildRecordDetails({ view, busy, onAction, canConfirm = true, canAct = true, canRecheck = true }: {
  view: BuildRecordView
  busy: boolean
  onAction: (action: DetailAction) => void
  canConfirm?: boolean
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
        <dt>发起会话</dt><dd style={{ margin: 0 }}><code>{view.sessionId}</code></dd>
        {view.toolchain === undefined ? null : <><dt>构建工具</dt><dd style={{ margin: 0 }}>{toolchainLabel(view.toolchain)}</dd></>}
        <dt>生命周期</dt><dd style={{ margin: 0 }}>{view.lifecycleLabel}</dd>
        <dt>构建结果</dt><dd style={{ margin: 0 }}>{view.outcomeLabel ?? '尚未产生'}</dd>
        {view.phases?.map(phase => <Fragment key={phase.phase}>
          <dt>{phaseNames[phase.phase]}</dt><dd style={{ margin: 0 }}>{phaseStatuses[phase.status]}</dd>
        </Fragment>)}
        <dt>资源释放</dt>
        <dd style={{ margin: 0 }}>{releaseLabels[release.state]}{release.evidence === undefined ? null : ` · ${release.evidence}`}</dd>
        {view.failureLabel === undefined ? null : <><dt>失败原因</dt><dd style={{ margin: 0 }}>
          {view.failureLabel}{view.failureCode === null ? null : `（${view.failureCode}）`}
        </dd></>}
        {view.reason === undefined ? null : <><dt>说明</dt><dd style={{ margin: 0 }}>{view.reason}</dd></>}
        {view.awaitingReason === undefined ? null : <><dt>待确认</dt><dd style={{ margin: 0 }}>{view.awaitingReason}</dd></>}
        {isolation === undefined ? null : <><dt>Windows ACL</dt><dd style={{ margin: 0, ...(isolation.level === 'acl-partial' ? errorStyle : {}) }}>
          {isolation.level === 'acl-partial' ? '部分生效（DACL-only）' : '已启用'}
          {isolation.reasons.length === 0 ? null : ` · ${isolation.reasons.join('；')}`}
        </dd></>}
        {notices.length === 0 ? null : <><dt>提示</dt><dd style={{ margin: 0 }}>{notices.join('；')}</dd></>}
      </dl>

      {plan === undefined ? null : (
        <section data-build-pending-plan="" style={{ ...dockStyle, margin: 0 }}>
          <h3 style={{ margin: 0, fontSize: 13 }}>待确认的执行计划</h3>
          <div>确认绑定到以下计划。计划或输入变化后需要重新确认。</div>
          {plan.configureArgv === undefined ? null : (
            <div>配置命令：<code style={{ overflowWrap: 'anywhere' }}>{[plan.executable, ...plan.configureArgv].join(' ')}</code></div>
          )}
          <div>{plan.configureArgv === undefined ? null : '编译命令：'}<code style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{[plan.executable, ...plan.argv].join(' ')}</code></div>
          <div style={{ display: 'grid', gap: 4, overflowWrap: 'anywhere' }}>
            <span>工作目录：<code>{plan.cwd}</code></span>
            <span>输出范围：<code>{plan.outputScope}</code></span>
            {plan.outputDirectory === undefined ? null : <span>工具输出目录：<code>{plan.outputDirectory}</code></span>}
            {view.toolchain === 'keil-mdk' ? <span>Keil 产物写入工程文件声明的目录，UV4 日志归档到本次操作。</span> : null}
            <span>写入范围：{plan.writeScopes.length === 0 ? '未登记' : plan.writeScopes.join('、')}</span>
            <span>输入文件：{plan.inputFileCount} 个 · 确认等级：{plan.requiredConfirmation}</span>
            <span>计划摘要：<code>{plan.planDigest}</code></span>
            {plan.evidenceGaps.length === 0 ? null : <span>证据缺口：{plan.evidenceGaps.join('；')}</span>}
          </div>
          {canConfirm ? <div>
            <button type="button" style={buttonStyle} disabled={busy || !view.canConfirm} onClick={() => { onAction('confirm') }}>
              确认并派发
            </button>
          </div> : null}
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
        {view.diagnostics?.first === undefined ? null : <p style={{ overflowWrap: 'anywhere' }}>
          {view.phases === undefined ? null : `${phaseNames[view.diagnostics.phase]} · `}{view.diagnostics.first.message}
        </p>}
        {view.diagnostics?.errors === undefined || view.diagnostics.warnings === undefined ? null
          : <p>{view.diagnostics.errors} 个错误 · {view.diagnostics.warnings} 个警告</p>}
        {view.diagnostics?.flashBytes === undefined || view.diagnostics.ramBytes === undefined ? null
          : <p>Flash {view.diagnostics.flashBytes} B · RAM {view.diagnostics.ramBytes} B</p>}
        {view.logs.length === 0 ? <div>还没有日志。</div> : (
          <pre data-build-log="" style={{ margin: 0, fontSize: 11, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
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
  const [loaded, setLoaded] = useState<{ view: BuildRecordView; ownSession: boolean }>()
  const view = loaded?.view
  const [readError, setReadError] = useState<string>()
  const [actionError, setActionError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [busy, setBusy] = useState(false)
  const latest = useRef<BuildRecordView>()
  const actionInFlight = useRef(false)
  const readInFlight = useRef<Promise<void>>()
  const closeButton = useRef<HTMLButtonElement>(null)

  const refresh = useCallback(async (): Promise<void> => {
    const api = host()
    if (api === undefined) return
    try {
      const initial = await api.getView()
      const coding = initial?.snapshot?.coding
      if (!matchesSession(coding, sessionId) || coding?.sessionId === undefined) return
      const updated = await readBuildDetail(api.getOperation, undefined, operationId, latest.current)
      const current = await api.getView()
      if (current?.hostInstanceId !== initial?.hostInstanceId || !matchesSession(current?.snapshot?.coding, sessionId)) return
      latest.current = updated
      setLoaded({ view: updated, ownSession: updated.sessionId === coding.sessionId })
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
    setNotice(undefined)
    try {
      await readInFlight.current
      const coding = (await api.getView())?.snapshot?.coding
      if (!matchesSession(coding, sessionId)) throw new Error('当前会话已切换')
      // Use the plan and state from the control the user clicked, even if a poll has just advanced the record.
      if (record !== undefined && action !== 'logs') {
        if (coding?.sessionId !== record.sessionId) throw new Error('请切换到发起构建的会话后操作')
        const receipt = await requestBuildAction(api, record, action)
        if (receipt !== undefined) {
          const feedback = describeConfirmReceipt(receipt)
          if (feedback.kind === 'error') setActionError(feedback.text)
          else setNotice(feedback.text)
        }
      }
    } catch (error) {
      setActionError(errorText(error, '构建操作失败'))
    } finally {
      await refresh()
      actionInFlight.current = false
      setBusy(false)
    }
  }

  const ownSession = loaded?.ownSession === true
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
        {notice === undefined ? null : <div role="status">{notice}</div>}
        {view === undefined ? (
          readError === undefined ? <div role="status">读取构建详情…</div>
            : <button type="button" style={buttonStyle} disabled={busy} onClick={() => { void act('logs') }}>重新读取</button>
        ) : (
          <>
            {ownSession ? null : <div>此记录由其他会话发起。切换到发起会话可继续操作。</div>}
            <BuildRecordDetails view={view} busy={busy} canConfirm={ownSession} canAct={ownSession && host()?.buildAction !== undefined}
              canRecheck={ownSession && host()?.confirmRelease !== undefined} onAction={action => { void act(action) }} />
          </>
        )}
      </div>
    </aside>
  )
}
