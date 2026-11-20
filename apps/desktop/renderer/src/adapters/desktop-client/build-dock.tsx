/**
 * 会话内构建入口与结果卡。
 *
 * 挂在 DSH 的 conversation.input.dock：按钮沿用页面构建的配置/提交/确认流程，
 * 提交后打开现有构建记录窗完成确认；结束结果在发起会话内显示，详情仍复用同一
 * 构建记录页。会话、构建面板与任务主页都按同一个 operationId 读取。
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'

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
  artifacts: Array<{ sha256: string; size: number }>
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
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const liveView = useRef<BuildView>()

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
      // 确认仍在构建记录页完成；列表会按新 operationId 选中本次提交。
      await api.openBuildWindow(receipt.operationId)
      await load()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '提交构建失败')
    } finally {
      setBusy(false)
    }
  }, [config, load, sessionId])

  const openDetail = useCallback((): void => {
    if (view === undefined) return
    void host()?.openBuildWindow(view.operationId)
  }, [view])

  if (!active) return null

  const status = view === undefined ? undefined : LIFECYCLE_LABELS[view.lifecycle] ?? view.lifecycle
  const outcome = view?.outcome === undefined ? undefined : OUTCOME_LABELS[view.outcome] ?? view.outcome
  const canBuild = config?.available === true && !busy
  const summary = view === undefined ? undefined : view.hexAvailable
    ? `可用 HEX · ${shortHash(view.artifacts[0]?.sha256 ?? '')} · ${view.artifacts[0]?.size ?? 0} B`
    : [outcome, view.failureLabel, view.notices[0] ?? view.reason].filter(Boolean).join(' · ')

  return (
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
  )
}
