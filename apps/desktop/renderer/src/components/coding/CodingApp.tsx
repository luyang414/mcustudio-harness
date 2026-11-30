/** Coding 第一版最小工作台：单工作区、单会话、流式消息、工具结果、模型设置与停止。 */

import { useCallback, useEffect, useState } from 'react'
import type {
  ApprovalView,
  CodingModelView,
  CodingToolCallView,
  EnforcementLevel,
  FileEntryView,
  ModelEntryView,
  SnapshotV1,
} from '@agent-desktop/desktop-protocol'
import { ApprovalPanel } from '../approval'
import { dialog } from '../dialog'
import { writeClipboard } from '../diff'
import type { ModelConfigInput } from '../../api'
import { permissionOptions } from '../../adapters/desktop-client/permissions'

export interface CodingAppProps {
  snapshot: SnapshotV1 | undefined
  connected: boolean
  instanceId: string | undefined
  onDecide: (item: ApprovalView, decision: 'approved' | 'denied') => Promise<boolean>
}

const RUN_STATE_TEXT: Record<string, string> = {
  idle: '空闲',
  running: '运行中',
  awaiting_approval: '等待确认',
  cancelled: '已取消',
  failed: '失败',
}

const STATUS_TEXT: Record<string, string> = {
  running: '执行中',
  completed: '完成',
  failed: '失败',
  cancelled: '取消',
}

function MessageBody({ text }: { text: string }) {
  const parts = text.split(/(```[\s\S]*?```)/g)
  return (
    <>
      {parts.map((part, index) => {
        if (!part.startsWith('```')) return <div key={index} className="coding-text">{part}</div>
        const body = part.slice(3, -3).replace(/^[^\n]*\n/, '')
        return <pre key={index} className="coding-code">{body}</pre>
      })}
    </>
  )
}

function ToolCard(props: { call: CodingToolCallView; instanceId: string | undefined }) {
  const { call } = props
  const [fullOutput, setFullOutput] = useState<string | undefined>(undefined)
  const loadFullOutput = useCallback(async () => {
    const output = await window.mcuDesktop.readCommandOutput(call.id, props.instanceId)
    setFullOutput(
      output === undefined
        ? '完整输出不可用（可能已超出会话保留上限）。'
        : `${output.command}\nexit ${output.exitCode ?? 'unknown'}\n--- stdout ---\n${output.stdout}\n--- stderr ---\n${output.stderr}`,
    )
  }, [call.id, props.instanceId])
  return (
    <article className={`coding-tool coding-tool-${call.status}`} data-tool-call={call.id}>
      <header className="coding-tool-head">
        <span className="coding-tool-name">{call.name}</span>
        <span className={`badge coding-status-${call.status}`}>{STATUS_TEXT[call.status] ?? call.status}</span>
        {call.exitCode === undefined ? null : <span className="muted">exit {call.exitCode}</span>}
        {call.truncated === true ? (
          <button type="button" className="coding-copy" onClick={() => void loadFullOutput()}>
            读取完整输出
          </button>
        ) : null}
      </header>
      <pre className="coding-code">{call.args}</pre>
      {call.diff === undefined ? null : <pre className="coding-diff">{call.diff}</pre>}
      {call.result === undefined ? null : <pre className="coding-result">{call.result}</pre>}
      {fullOutput === undefined ? null : <pre className="coding-result">{fullOutput}</pre>}
    </article>
  )
}

function ModelSettings(props: {
  current: CodingModelView | undefined
  connected: boolean
  hostInstanceId: string | undefined
  onSaved: () => void
}) {
  const { current, connected } = props
  const [open, setOpen] = useState(false)
  const [providerId, setProviderId] = useState(current?.providerId ?? '')
  const [modelId, setModelId] = useState(current?.modelId ?? '')
  const [api, setApi] = useState(current?.api ?? 'anthropic-messages')
  const [baseUrl, setBaseUrl] = useState(current?.baseUrl ?? '')
  const [apiKey, setApiKey] = useState('')
  const [displayName, setDisplayName] = useState(current?.displayName ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [catalog, setCatalog] = useState<readonly ModelEntryView[]>([])

  const loadCatalog = useCallback(async () => {
    if (!props.connected) return
    setCatalog(await window.mcuDesktop.listModels(props.hostInstanceId))
  }, [props.connected, props.hostInstanceId])

  useEffect(() => {
    if (current === undefined) return
    setProviderId(current.providerId)
    setModelId(current.modelId)
    setApi(current.api ?? 'anthropic-messages')
    setBaseUrl(current.baseUrl ?? '')
    setDisplayName(current.displayName ?? '')
  }, [current])

  const save = useCallback(async () => {
    if (providerId.trim() === '' || modelId.trim() === '' || api.trim() === '') return
    setBusy(true)
    setError(undefined)
    try {
      const input: ModelConfigInput = {
        providerId: providerId.trim(),
        modelId: modelId.trim(),
        api: api.trim(),
        ...(baseUrl.trim() === '' ? {} : { baseUrl: baseUrl.trim() }),
        ...(apiKey.trim() === '' ? {} : { apiKey: apiKey.trim() }),
        ...(displayName.trim() === '' ? {} : { displayName: displayName.trim() }),
      }
      const ok = await window.mcuDesktop.configureModel(input, props.hostInstanceId)
      if (!ok) setError('模型配置保存失败，请检查配置或等待当前轮次结束。')
      else {
        setApiKey('')
        setOpen(false)
        props.onSaved()
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [api, apiKey, baseUrl, displayName, modelId, providerId, props.hostInstanceId])

  if (!open) {
    return (
      <div className="coding-model-summary">
        <span className="muted">模型</span>
        <strong>{current === undefined ? '未配置' : `${current.providerId}/${current.modelId}`}</strong>
        <button type="button" disabled={!connected} onClick={() => setOpen(true)}>
          {current === undefined ? '配置模型' : '切换模型'}
        </button>
      </div>
    )
  }

  return (
    <section className="coding-model-form" aria-label="模型配置">
      <div className="row">
        <button type="button" onClick={() => void loadCatalog()}>
          读取本地模型目录
        </button>
        {catalog.length === 0 ? null : <span className="muted">{catalog.length} 个可选</span>}
      </div>
      {catalog.length === 0 ? null : (
        <select
          aria-label="本地模型目录"
          value=""
          onChange={(event) => {
            const [provider, model] = event.target.value.split('::')
            setProviderId(provider ?? '')
            setModelId(model ?? '')
          }}
        >
          <option value="">选择已接入模型…</option>
          {catalog.map((entry) => (
            <option key={`${entry.providerId}::${entry.modelId}`} value={`${entry.providerId}::${entry.modelId}`}>
              {entry.providerId}/{entry.modelId} — {entry.name}
            </option>
          ))}
        </select>
      )}
      <div className="coding-form-grid">
        <label>
          Provider
          <input value={providerId} onChange={(event) => setProviderId(event.target.value)} placeholder="openai" />
        </label>
        <label>
          Model
          <input value={modelId} onChange={(event) => setModelId(event.target.value)} placeholder="gpt-5" />
        </label>
        <label>
          API
          <input value={api} onChange={(event) => setApi(event.target.value)} placeholder="anthropic-messages" />
        </label>
        <label>
          Base URL
          <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="可选" />
        </label>
        <label>
          API Key
          <input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="不写入快照" />
        </label>
        <label>
          显示名
          <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="可选" />
        </label>
      </div>
      {error === undefined ? null : <p className="error">{error}</p>}
      <div className="row">
        <button type="button" disabled={busy || !connected} onClick={() => void save()}>
          保存并重开会话
        </button>
        <button type="button" disabled={busy} onClick={() => setOpen(false)}>
          取消
        </button>
      </div>
    </section>
  )
}

export function CodingApp({ snapshot, connected, instanceId, onDecide }: CodingAppProps) {
  const [draft, setDraft] = useState('')
  const [lastPrompt, setLastPrompt] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [attachments, setAttachments] = useState<readonly string[]>([])
  const [files, setFiles] = useState<readonly FileEntryView[]>([])
  const [activeDir, setActiveDir] = useState<string | undefined>(undefined)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<readonly string[]>([])
  const [preview, setPreview] = useState<{ path: string; text: string; truncated: boolean } | undefined>(undefined)
  const [changeNotice, setChangeNotice] = useState<string | undefined>(undefined)
  const [terminalInput, setTerminalInput] = useState('')
  const [gitView, setGitView] = useState<{ status: string; diff: string } | undefined>(undefined)
  const coding = snapshot?.coding
  const runState = snapshot?.runState ?? 'idle'
  const active = runState === 'running' || runState === 'awaiting_approval'
  const streaming = coding?.streamingText

  const refreshFiles = useCallback(async (path?: string) => {
    if (!connected || coding === undefined) return
    try {
      setFiles(await window.mcuDesktop.listFiles(path, instanceId))
      setActiveDir(path)
    } catch {
      setFiles([])
    }
  }, [coding, connected, instanceId])

  useEffect(() => {
    void refreshFiles(undefined)
  }, [coding?.workspaceRoot, coding?.sessionId, connected])

  const openFile = useCallback(async (entry: FileEntryView) => {
    if (entry.type === 'directory') {
      await refreshFiles(entry.path)
      return
    }
    try {
      setPreview(await window.mcuDesktop.readFile(entry.path, instanceId))
    } catch {
      setPreview(undefined)
    }
  }, [refreshFiles, instanceId])

  const runSearch = useCallback(async () => {
    const query = searchQuery.trim()
    if (query === '') return
    const result = await window.mcuDesktop.searchFiles(query, activeDir, instanceId)
    setSearchResults(result.matches)
  }, [activeDir, instanceId, searchQuery])

  const send = useCallback(async () => {
    const text = draft.trim()
    if (text === '' || !connected || active) return
    setSubmitting(true)
    try {
      if (await window.mcuDesktop.prompt(text, instanceId, attachments)) {
        setLastPrompt(text)
        setDraft('')
        setAttachments([])
      }
    } finally {
      setSubmitting(false)
    }
  }, [active, connected, draft, instanceId, attachments])

  const stop = useCallback(() => {
    const runId = snapshot?.session.runId
    if (runId === undefined) return
    void window.mcuDesktop.abort({
      runId,
      ...(instanceId === undefined ? {} : { hostInstanceId: instanceId }),
    })
  }, [instanceId, snapshot?.session.runId])

  const createSession = useCallback(async () => {
    if (active) return
    const id = await window.mcuDesktop.createSession(undefined, instanceId)
    if (id !== undefined) setDraft('')
  }, [active, instanceId])

  const switchSession = useCallback(async (id: string) => {
    if (active || id === coding?.sessionId) return
    await window.mcuDesktop.switchSession(id, instanceId)
  }, [active, coding?.sessionId, instanceId])

  const renameSession = useCallback(async (id: string, currentName: string) => {
    const name = await dialog.prompt({ title: '重命名会话', message: '会话名称', defaultValue: currentName })
    if (name === null || name.trim() === '') return
    await window.mcuDesktop.renameSession(id, name.trim(), instanceId)
  }, [instanceId])

  const removeSession = useCallback(async (id: string) => {
    if (active || !await dialog.confirm({
      title: '移除会话',
      message: '移除该会话？',
      detail: '会话记录会一并删除，此操作不可撤销。',
      tone: 'danger',
      confirmText: '移除',
    })) return
    await window.mcuDesktop.removeSession(id, instanceId)
  }, [active, instanceId])

  const revertChanges = useCallback(async () => {
    if (active || (snapshot?.changedFiles ?? []).length === 0) return
    const result = await window.mcuDesktop.revertChanges(instanceId)
    setChangeNotice(
      result.conflicts.length === 0
        ? `已撤回 ${result.reverted.length} 个文件`
        : `已撤回 ${result.reverted.length} 个；冲突 ${result.conflicts.join('、')}`,
    )
  }, [active, instanceId, snapshot?.changedFiles])

  const sendTerminal = useCallback(async () => {
    if (terminalInput === '') return
    if (await window.mcuDesktop.terminalInput(`${terminalInput}\r\n`, instanceId)) setTerminalInput('')
  }, [instanceId, terminalInput])

  const loadGitStatus = useCallback(async () => {
    setGitView(await window.mcuDesktop.gitStatus(instanceId))
  }, [instanceId])

  const level: EnforcementLevel = snapshot?.enforcement.level ?? 'denied'
  const messages = snapshot?.transcript ?? []

  return (
    <div className="app coding-app">
      <header className="topbar">
        <div className="brand">McuStudio Harness</div>
        <span className="badge">{connected ? 'Host 已连接' : 'Host 未连接'}</span>
        <span className="badge">{coding === undefined ? '权限未知' : permissionOptions(coding).find(option => option.value === coding.permissionMode)?.name ?? '权限未知'}</span>
        <span className={`badge coding-run-${runState}`}>{RUN_STATE_TEXT[runState] ?? runState}</span>
        <span className="muted">{coding?.workspaceRoot ?? '未选择工作区'}</span>
        <span className="spacer" />
        {connected ? null : (
          <button type="button" onClick={() => void window.mcuDesktop.restartHost()}>
            重启 Host
          </button>
        )}
      </header>

      <main className="coding-layout">
        <aside className="coding-sidebar">
          <div className="coding-side-title">工作区</div>
          <div className="coding-workspace" title={coding?.workspaceRoot}>
            {coding?.workspaceRoot ?? '尚未选择工作区'}
          </div>
          <button type="button" disabled={!connected || active} onClick={() => void window.mcuDesktop.selectWorkspace(instanceId)}>
            打开/切换工作区
          </button>
          <div className="coding-side-title">文件</div>
          <div className="coding-file-search">
            <input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void runSearch()
                }
              }}
              placeholder="搜索文件内容，Enter"
            />
          </div>
          <div className="coding-file-list">
            {activeDir === undefined || activeDir === '' ? null : (
              <button
                type="button"
                className="coding-file coding-file-up"
                onClick={() => void refreshFiles(activeDir.includes('/') ? activeDir.slice(0, activeDir.lastIndexOf('/')) : undefined)}
              >
                ..
              </button>
            )}
            {files.map((entry) => (
              <button
                key={entry.path}
                type="button"
                className={`coding-file coding-file-${entry.type}`}
                onClick={() => void openFile(entry)}
              >
                {entry.type === 'directory' ? '▸ ' : ''}{entry.name}
              </button>
            ))}
            {files.length === 0 ? <span className="muted coding-hint">没有可显示的文件</span> : null}
            {searchResults.map((match) => (
              <button
                key={match}
                type="button"
                className="coding-file coding-search-result"
                onClick={() => {
                  const path = match.slice(0, match.indexOf(':'))
                  void window.mcuDesktop.readFile(path, instanceId).then(setPreview).catch(() => undefined)
                }}
              >
                {match}
              </button>
            ))}
          </div>
          <div className="coding-side-title">会话</div>
          <ul className="coding-session-list">
            {(coding?.sessions ?? []).map((session) => (
              <li key={session.id} className={session.id === coding?.sessionId ? 'active' : undefined}>
                <button
                  type="button"
                  className="coding-session-name"
                  disabled={active}
                  onClick={() => void switchSession(session.id)}
                  onDoubleClick={() => void renameSession(session.id, session.name)}
                  title="点击切换，双击重命名"
                >
                  {session.name}
                </button>
                <button
                  type="button"
                  className="coding-session-remove"
                  disabled={active}
                  onClick={() => void removeSession(session.id)}
                  title="移除会话"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="coding-new-session" disabled={active} onClick={() => void createSession()}>
            新建会话
          </button>
          <p className="muted coding-hint">工作区固定为启动目录；多会话切换会恢复各自 Pi 历史。</p>
        </aside>

        <section className="coding-main">
          <div className="coding-messages" data-coding-messages="">
            {messages.length === 0 && streaming === undefined ? (
              <div className="coding-empty">
                <h2>开始一个真实编码任务</h2>
                <p className="muted">描述要修复的问题；Agent 会读取代码、修改文件并运行项目命令。</p>
              </div>
            ) : (
              messages.map((message, index) => (
                <article key={`${message.role}-${index}`} className={`coding-message coding-${message.role}`}>
                  <div className="coding-who">
                    {message.role === 'user' ? '你' : 'Agent'}
                    {message.role === 'assistant' ? (
                      <button type="button" className="coding-copy" onClick={() => void writeClipboard(message.text)}>
                        复制
                      </button>
                    ) : null}
                  </div>
                  <MessageBody text={message.text} />
                </article>
              ))
            )}
            {streaming === undefined ? null : (
              <article className="coding-message coding-assistant coding-streaming">
                <div className="coding-who">Agent</div>
                <div className="coding-text">{streaming}</div>
              </article>
            )}
            {(coding?.toolCalls ?? []).length === 0 ? null : (
              <section className="coding-tools">
                <div className="coding-side-title">工具调用</div>
                {(coding?.toolCalls ?? []).map((call) => (
                  <ToolCard key={call.id} call={call} instanceId={instanceId} />
                ))}
              </section>
            )}
          </div>

          <div className="coding-composer">
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void send()
                }
              }}
              placeholder="描述要修改的代码，Enter 发送，Shift+Enter 换行"
              rows={4}
              disabled={!connected}
            />
            {attachments.length === 0 ? null : (
              <div className="coding-attachments">
                {attachments.map((path) => (
                  <button key={path} type="button" onClick={() => setAttachments((current) => current.filter((item) => item !== path))}>
                    {path} ×
                  </button>
                ))}
              </div>
            )}
            <div className="row">
              <button type="button" disabled={!connected || submitting || active || draft.trim() === ''} onClick={() => void send()}>
                发送
              </button>
              <button type="button" className="danger" disabled={!active} onClick={stop}>
                停止
              </button>
              {lastPrompt === '' ? null : (
                <button type="button" disabled={!connected || submitting || active} onClick={() => void window.mcuDesktop.prompt(lastPrompt, instanceId)}>
                  重试上一轮
                </button>
              )}
              {snapshot?.session.error === undefined ? null : <span className="error">{snapshot.session.error}</span>}
            </div>
          </div>
        </section>

        <aside className="coding-inspector">
          <ModelSettings current={coding?.model} connected={connected} hostInstanceId={instanceId} onSaved={() => undefined} />
          <section className="coding-panel">
            <div className="coding-side-title">文件预览</div>
            {preview === undefined ? (
              <p className="muted">点击左侧文件查看内容。</p>
            ) : (
              <>
                <div className="coding-preview-path">{preview.path}</div>
                <div className="coding-preview-lines">
                  {preview.text.split('\n').map((line, index) => (
                    <button
                      key={`${preview.path}-${index}`}
                      type="button"
                      className="coding-preview-line"
                      onClick={() => setDraft((current) => `${current}${current === '' ? '' : '\n'}@${preview.path}#L${index + 1} `)}
                    >
                      <span className="coding-line-number">{index + 1}</span>
                      <code>{line}</code>
                    </button>
                  ))}
                </div>
                <div className="row">
                  <button
                    type="button"
                    onClick={() => setDraft((current) => `${current}${current === '' ? '' : '\n'}@${preview.path} `)}
                  >
                    引用到输入
                  </button>
                  <button
                    type="button"
                    onClick={() => setAttachments((current) => current.includes(preview.path) ? current : [...current, preview.path])}
                  >
                    附加当前文件
                  </button>
                </div>
              </>
            )}
          </section>
          <section className="coding-panel">
            <div className="coding-side-title">命令确认</div>
            <ApprovalPanel
              pending={snapshot?.pending ?? []}
              connected={connected}
              level={level}
              onDecide={onDecide}
            />
          </section>
          <section className="coding-panel">
            <div className="coding-side-title">本轮改动</div>
            {(snapshot?.changedFiles ?? []).length === 0 ? (
              <p className="muted">还没有文件改动。</p>
            ) : (
              <>
                <ul className="coding-changed">
                  {(snapshot?.changedFiles ?? []).map((file) => <li key={file}>{file}</li>)}
                </ul>
                <button type="button" disabled={active} onClick={() => void revertChanges()}>
                  撤回本轮改动
                </button>
              </>
            )}
            {changeNotice === undefined ? null : <p className="muted">{changeNotice}</p>}
            <button type="button" disabled={active} onClick={() => void loadGitStatus()}>
              Git 状态/差异
            </button>
            {gitView === undefined ? null : (
              <>
                <pre className="coding-result">{gitView.status || '工作区干净'}</pre>
                {gitView.diff === '' ? null : <pre className="coding-diff">{gitView.diff}</pre>}
              </>
            )}
          </section>
          <section className="coding-panel">
            <div className="coding-side-title">上下文</div>
            {coding?.contextUsage === undefined ? (
              <p className="muted">上下文用量未知。</p>
            ) : (
              <p className="muted">
                约 {coding.contextUsage.tokens ?? '未知'} / {coding.contextUsage.contextWindow} tokens
                {coding.contextUsage.percent === null ? '' : `（${coding.contextUsage.percent}%）`}
              </p>
            )}
            <button type="button" disabled={!connected || active} onClick={() => void window.mcuDesktop.compactContext(undefined, instanceId)}>
              压缩上下文
            </button>
          </section>
          <section className="coding-panel">
            <div className="coding-side-title">用户终端</div>
            {coding?.terminal === undefined ? (
              <button type="button" disabled={!connected} onClick={() => void window.mcuDesktop.terminalOpen(instanceId)}>
                打开终端
              </button>
            ) : (
              <>
                <pre className="coding-terminal">{coding.terminal.output || '（等待输出）'}</pre>
                <input
                  value={terminalInput}
                  onChange={(event) => setTerminalInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      void sendTerminal()
                    }
                  }}
                  placeholder="输入命令，Enter 发送"
                />
                <div className="row">
                  <button type="button" onClick={() => void sendTerminal()}>发送</button>
                  <button type="button" className="danger" onClick={() => void window.mcuDesktop.terminalClose(instanceId)}>
                    关闭终端
                  </button>
                </div>
              </>
            )}
            <p className="muted coding-hint">用户终端以系统用户权限运行，不冒充 Agent 沙箱。</p>
          </section>
          <section className="coding-panel">
            <div className="coding-side-title">权限/隔离</div>
            <p className="muted">权限：{coding?.permissionMode ?? 'workspace-write'}</p>
            <p className="muted">执行器：{snapshot?.enforcement.level ?? 'denied'}（命令执行时报告真实等级）</p>
          </section>
        </aside>
      </main>
    </div>
  )
}
