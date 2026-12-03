/**
 * Legacy compatibility renderer root. Loaded only through `renderer-dist` when
 * the app runs with `--compat-desktop` or the compat e2e/smoke suites; the
 * packaged product path uses the DSH shell. Do not add product UI here — new
 * first-party surfaces belong to the DSH shell and `renderer/src/ui` primitives.
 */
import { useCallback, useState } from 'react'
import type { ApprovalView, BuildView, SnapshotV1 } from '@agent-desktop/desktop-protocol'
import type { BuildLogResult } from './api'
import { ApprovalPanel } from './components/approval'
import { CodingApp } from './components/coding/CodingApp'
import { useView } from './state/view-store'

const RUN_STATE_TEXT: Record<string, string> = {
  idle: '空闲',
  running: '运行中',
  awaiting_approval: '等待审批',
  awaiting_verification: '等待验证',
  awaiting_human_verification: '等待人工验收',
  awaiting_user: '等待用户',
  done: '已完成',
  partial: '部分完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
}

const ENFORCEMENT_TEXT: Record<string, string> = {
  acl: 'ACL 强制',
  'acl-partial': 'ACL 部分生效',
  degraded: '降级',
  unrestricted: '未隔离',
  denied: '禁止执行',
}

const CONNECTION_TEXT: Record<string, string> = {
  starting: 'Host 启动中',
  connected: 'Host 已连接',
  disconnected: 'Host 已断开',
}

const SESSION_TEXT: Record<string, string> = {
  idle: '未建立会话',
  booting: '装配中',
  ready: '会话就绪',
  failed: '装配失败',
}

function Section(props: { title: string; extra?: string; children: React.ReactNode }) {
  return (
    <section className="panel">
      <header className="panel-head">
        <h2>{props.title}</h2>
        {props.extra === undefined ? null : <span className="muted">{props.extra}</span>}
      </header>
      {props.children}
    </section>
  )
}

function BuildPanel(props: {
  build: BuildView | undefined
  connected: boolean
  onLoadLog: () => void
  log: BuildLogResult | undefined
}) {
  const { build, connected, onLoadLog, log } = props
  if (build === undefined) {
    return <p className="muted">尚未触发构建。批准一条 exec 命令后这里会显示真实退出码。</p>
  }
  return (
    <div className="stack">
      <div className="row">
        <span className={`badge build-${build.status}`}>{build.status}</span>
        <code>
          {build.command} {build.args.join(' ')}
        </code>
        {build.exitCode === undefined ? null : <span className="muted">退出码 {build.exitCode}</span>}
      </div>
      {build.reason === undefined ? null : (
        <p className="error">
          {build.reason.code}: {build.reason.message}
        </p>
      )}
      <button
        type="button"
        disabled={!connected || build.executionId === undefined}
        onClick={onLoadLog}
      >
        读取构建日志
      </button>
      {log === undefined ? null : (
        <pre className="log">
          {log.stdout}
          {log.stderr}
          {log.truncated ? '\n[输出已截断]' : ''}
        </pre>
      )}
    </div>
  )
}

function VerificationPanel(props: { snapshot: SnapshotV1 | undefined }) {
  const verification = props.snapshot?.verification
  if (verification === undefined) {
    return <p className="muted">Verifier 尚未给出结论。完成与否只由它判定。</p>
  }
  return (
    <div className="stack">
      <div className="row">
        <span className={`badge verdict-${verification.verdict}`}>{verification.verdict}</span>
        <span className="muted">{verification.retryable ? '可继续修复' : '不可重试'}</span>
      </div>
      {verification.unmetItems.length === 0 ? null : (
        <ul>
          {verification.unmetItems.map((item) => (
            <li key={item}>未达成：{item}</li>
          ))}
        </ul>
      )}
      {verification.repairConditions.length === 0 ? null : (
        <p className="muted">修复条件：{verification.repairConditions.join('；')}</p>
      )}
    </div>
  )
}

export function App() {
  const { view, offlineTaskSnapshot } = useView()
  const snapshot = view?.snapshot ?? offlineTaskSnapshot
  const connected = view?.connection === 'connected'
  const instanceId = view?.hostInstanceId
  const [task, setTask] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [log, setLog] = useState<BuildLogResult | undefined>(undefined)

  const decide = useCallback(
    async (item: ApprovalView, decision: 'approved' | 'denied'): Promise<boolean> => {
      if (!connected) return false
      try {
        return await window.mcuDesktop.decide({
          runId: item.runId,
          approvalId: item.id,
          decision,
          ...(instanceId === undefined ? {} : { hostInstanceId: instanceId }),
        })
      } catch {
        return false
      }
    },
    [connected, instanceId],
  )

  const submit = useCallback(async () => {
    if (task.trim() === '' || !connected) return
    setSubmitting(true)
    try {
      const accepted = await window.mcuDesktop.prompt(task.trim(), instanceId)
      if (accepted) setTask('')
    } finally {
      setSubmitting(false)
    }
  }, [task, connected, instanceId])

  const stop = useCallback(() => {
    const runId = snapshot?.session.runId
    if (!connected || runId === undefined) return
    void window.mcuDesktop.abort({
      runId,
      ...(instanceId === undefined ? {} : { hostInstanceId: instanceId }),
    })
  }, [connected, snapshot, instanceId])

  const loadLog = useCallback(async () => {
    const build = snapshot?.build
    if (!connected || build?.executionId === undefined) return
    const result = await window.mcuDesktop.buildLog({
      runId: build.runId,
      executionId: build.executionId,
      ...(instanceId === undefined ? {} : { hostInstanceId: instanceId }),
    })
    setLog(result)
  }, [connected, snapshot, instanceId])

  const runActive =
    connected && snapshot !== undefined &&
    ['running', 'awaiting_approval', 'awaiting_verification', 'awaiting_human_verification'].includes(
      snapshot.runState,
    )

  if (snapshot?.session.mode === 'coding') {
    return (
      <CodingApp
        snapshot={snapshot}
        connected={connected}
        instanceId={instanceId}
        onDecide={decide}
      />
    )
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">McuStudio Harness</div>
        <span className={`badge conn-${view?.connection ?? 'starting'}`}>
          {CONNECTION_TEXT[view?.connection ?? 'starting']}
        </span>
        {snapshot === undefined ? null : (
          <>
            <span className="badge">{snapshot.session.mode === 'chat' ? '只读对话' : '任务模式'}</span>
            <span className="badge">{RUN_STATE_TEXT[snapshot.runState] ?? snapshot.runState}</span>
            <span className="badge" title={snapshot.enforcement.reasons.join('\n')}>
              隔离：{ENFORCEMENT_TEXT[snapshot.enforcement.level] ?? snapshot.enforcement.level}
            </span>
            <span className="muted">
              {SESSION_TEXT[snapshot.session.status] ?? snapshot.session.status}
              {snapshot.session.reason === undefined ? '' : ` · ${snapshot.session.reason}`}
            </span>
          </>
        )}
        <span className="spacer" />
        {connected ? null : (
          <button type="button" onClick={() => void window.mcuDesktop.restartHost()}>
            重启 Host
          </button>
        )}
        <button
          type="button"
          disabled={!connected || snapshot?.session.mode === 'chat'}
          onClick={() => void window.mcuDesktop.switchMode(snapshot?.session.mode === 'task' ? 'chat' : 'task')}
        >
          新会话
        </button>
      </header>

      {view?.connection === 'disconnected' ? (
        <div className="banner error">Host 已断开：执行动作已禁用。重启后用同一工作区恢复，未知执行不会自动重跑。</div>
      ) : null}
      {snapshot === undefined ? (
        <div className="banner">Host 尚未就绪，等待首帧快照。</div>
      ) : null}

      <main className="layout">
        <div className="column">
          <Section title="任务" extra={snapshot?.session.runId ?? ''}>
            <textarea
              value={task}
              onChange={(event) => setTask(event.target.value)}
              placeholder="描述要改什么，例如：把 src/main.c 的 delay(100) 改成 delay_ms(100)"
              rows={4}
              disabled={!connected || snapshot?.session.status !== 'ready'}
            />
            <div className="row">
              <button
                type="button"
                disabled={!connected || submitting || task.trim() === '' || snapshot?.session.status !== 'ready'}
                onClick={() => void submit()}
              >
                提交任务
              </button>
              <button type="button" className="danger" disabled={!runActive} onClick={stop}>
                停止
              </button>
              {snapshot?.session.error === undefined ? null : (
                <span className="error">{snapshot.session.error}</span>
              )}
            </div>
          </Section>

          <Section title="对话">
            {snapshot === undefined || snapshot.transcript.length === 0 ? (
              <p className="muted">还没有对话记录。</p>
            ) : (
              <ol className="transcript">
                {snapshot.transcript.map((message, index) => (
                  <li key={`${message.role}-${index}`} className={message.role}>
                    <span className="who">{message.role === 'user' ? '你' : 'Agent'}</span>
                    <div>{message.text}</div>
                  </li>
                ))}
              </ol>
            )}
          </Section>
        </div>

        <div className="column">
          <Section
            title="审批"
            extra={snapshot === undefined ? '' : `${snapshot.pending.length} 项待处理`}
          >
            {snapshot === undefined ? (
              <p className="muted">Host 尚未就绪。</p>
            ) : (
              <ApprovalPanel
                pending={snapshot.pending}
                connected={connected}
                level={snapshot.enforcement.level}
                onDecide={decide}
              />
            )}
          </Section>

          <Section title="构建">
            <BuildPanel build={snapshot?.build} connected={connected} onLoadLog={() => void loadLog()} log={log} />
          </Section>

          <Section title="验证结论">
            <VerificationPanel snapshot={snapshot} />
            {snapshot?.humanVerification === undefined ? null : (
              <div className="row">
                <button
                  type="button"
                  disabled={!connected}
                  onClick={() =>
                    void window.mcuDesktop.human({
                      runId: snapshot.humanVerification?.runId ?? '',
                      decision: 'approved',
                      ...(instanceId === undefined ? {} : { hostInstanceId: instanceId }),
                    })
                  }
                >
                  确认通过
                </button>
                <button
                  type="button"
                  className="danger"
                  disabled={!connected}
                  onClick={() =>
                    void window.mcuDesktop.human({
                      runId: snapshot.humanVerification?.runId ?? '',
                      decision: 'rejected',
                      ...(instanceId === undefined ? {} : { hostInstanceId: instanceId }),
                    })
                  }
                >
                  拒绝验收
                </button>
              </div>
            )}
          </Section>

          {snapshot === undefined ||
          (snapshot.recovery.orphanRuns.length === 0 && snapshot.recovery.unknownExecutions.length === 0) ? null : (
            <Section title="恢复">
              <div className="stack">
                {snapshot.recovery.orphanRuns.length === 0 ? null : (
                  <p className="error">孤儿 Run：{snapshot.recovery.orphanRuns.join(', ')}</p>
                )}
                {snapshot.recovery.unknownExecutions.length === 0 ? null : (
                  <p className="error">结果未知的执行：{snapshot.recovery.unknownExecutions.join(', ')}</p>
                )}
                <p className="muted">结果未知的命令不会自动重跑，需人工确认。</p>
              </div>
            </Section>
          )}
        </div>
      </main>
    </div>
  )
}
