/* global window, document */

const modeBadge = document.getElementById('mode-badge')
const runState = document.getElementById('run-state')
const sessionStatus = document.getElementById('session-status')
const enforcement = document.getElementById('enforcement')
const enforcementReasons = document.getElementById('enforcement-reasons')
const verification = document.getElementById('verification')
const changedFiles = document.getElementById('changed-files')
const approvals = document.getElementById('approvals')
const pendingCount = document.getElementById('pending-count')
const mcpSummary = document.getElementById('mcp-summary')
const mcpServers = document.getElementById('mcp-servers')
const recovery = document.getElementById('recovery')
const toast = document.getElementById('toast')
const taskInput = document.getElementById('task-input')
const taskSubmit = document.getElementById('task-submit')
const taskAbort = document.getElementById('task-abort')
const transcriptEl = document.getElementById('transcript')
const transcriptMode = document.getElementById('transcript-mode')
const taskTitle = document.getElementById('task-title')
const taskHint = document.getElementById('task-hint')
const humanGate = document.getElementById('human-gate')
const humanApprove = document.getElementById('human-approve')
const humanReject = document.getElementById('human-reject')
const modeSelect = document.getElementById('mode-select')
const modeApply = document.getElementById('mode-apply')

const LEVEL_TEXT = {
  acl: 'ACL 强制',
  'acl-partial': 'DACL-only',
  degraded: '策略层降级',
  unrestricted: '无隔离',
  denied: '已拒绝',
}

const LEVEL_BADGE = {
  acl: 'badge-ok',
  'acl-partial': 'badge-warn',
  degraded: 'badge-warn',
  unrestricted: 'badge-danger',
  denied: 'badge-danger',
}

const STATE_BADGE = {
  running: 'badge-accent',
  done: 'badge-ok',
  awaiting_approval: 'badge-warn',
  awaiting_verification: 'badge-warn',
  awaiting_human_verification: 'badge-warn',
  awaiting_user: 'badge-warn',
  partial: 'badge-warn',
  failed: 'badge-danger',
  cancelled: 'badge-danger',
  interrupted: 'badge-danger',
}

const VERDICT_BADGE = { passed: 'badge-ok', partial: 'badge-warn', failed: 'badge-danger' }

const SESSION_TEXT = { idle: '未启动', booting: '启动中', ready: '就绪', failed: '装配失败' }
const SESSION_BADGE = { idle: 'badge-neutral', booting: 'badge-warn', ready: 'badge-ok', failed: 'badge-danger' }
const MCP_STATUS_TEXT = { connected: '已连接', unavailable: '不可用', untrusted: '未信任', disabled: '已停用' }

function setBadge(element, text, className) {
  element.textContent = text
  element.className = `badge ${className}`
}

function text(value) {
  return value === undefined || value === null || value === '' ? '—' : String(value)
}

function renderSnapshot(snapshot) {
  if (modeBadge) {
    setBadge(modeBadge, snapshot.connected ? '已连接工作区' : '演示数据', snapshot.connected ? 'badge-accent' : 'badge-neutral')
  }
  if (runState) {
    runState.textContent = snapshot.runState
    runState.className = `badge ${STATE_BADGE[snapshot.runState] || 'badge-neutral'}`
  }
  if (sessionStatus) {
    const session = snapshot.session || { status: 'idle' }
    setBadge(
      sessionStatus,
      SESSION_TEXT[session.status] || session.status,
      SESSION_BADGE[session.status] || 'badge-neutral',
    )
    sessionStatus.title = session.error || session.reason || ''
  }
  renderMcp(snapshot.mcp || [])
  renderRecovery(snapshot.recovery)
  renderTranscript(snapshot.transcript || [])
  renderHumanGate(snapshot.runState)
  applyMode((snapshot.session || {}).mode)
  if (modeSelect && snapshot.session && snapshot.session.mode) modeSelect.value = snapshot.session.mode
  if (enforcement) {
    setBadge(
      enforcement,
      `${snapshot.enforcement.mode} · ${LEVEL_TEXT[snapshot.enforcement.level] || snapshot.enforcement.level}`,
      LEVEL_BADGE[snapshot.enforcement.level] || 'badge-neutral',
    )
  }
  if (enforcementReasons) {
    enforcementReasons.replaceChildren()
    for (const reason of snapshot.enforcement.reasons || []) {
      const item = document.createElement('li')
      item.textContent = reason
      enforcementReasons.append(item)
    }
  }
  renderVerification(snapshot.verification)
  renderChanged(snapshot.changedFiles || [])
  renderApprovals(snapshot.pending || [])
}

function applyMode(mode) {
  const chat = mode === 'chat'
  if (transcriptMode) transcriptMode.textContent = chat ? 'chat · 只读' : 'task · 审批 + 验证'
  if (taskTitle) taskTitle.textContent = chat ? '对话' : '任务'
  if (taskHint) {
    taskHint.textContent = chat
      ? '只读会话：可以读文件，不能改文件或执行命令'
      : '交给当前会话执行；工具调用仍需审批'
  }
  if (taskInput) {
    taskInput.placeholder = chat
      ? '问一个关于代码库的问题，例如：src/main.c 里的中断处理是怎么注册的？'
      : '描述要完成的任务，例如：把 src/main.c 里的 delay(100) 改成 delay_ms(100) 并跑一次构建'
  }
}

function renderTranscript(messages) {
  if (!transcriptEl) return
  transcriptEl.replaceChildren()
  if (messages.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'muted'
    empty.textContent = '还没有对话。'
    transcriptEl.append(empty)
    return
  }
  for (const message of messages) {
    const card = document.createElement('div')
    card.className = `message ${message.role}`
    const role = document.createElement('span')
    role.className = 'role'
    role.textContent = message.role === 'user' ? '你' : '模型'
    const body = document.createElement('div')
    body.className = 'body'
    body.textContent = message.text
    card.append(role, body)
    transcriptEl.append(card)
  }
  transcriptEl.scrollTop = transcriptEl.scrollHeight
}

function renderHumanGate(state) {
  if (!humanGate) return
  // 只有 Verifier 已通过、等待人工确认时才出现；failed/partial 不能被翻成 done。
  humanGate.classList.toggle('hidden', state !== 'awaiting_human_verification')
}

function renderVerification(result) {
  if (!verification) return
  verification.replaceChildren()
  verification.className = 'verification'
  if (!result) {
    verification.classList.add('muted')
    verification.textContent = '尚未验证'
    return
  }
  const head = document.createElement('div')
  head.className = 'verdict'
  const badge = document.createElement('span')
  setBadge(badge, result.verdict, VERDICT_BADGE[result.verdict] || 'badge-neutral')
  head.append(badge, document.createTextNode(result.retryable ? '  可继续修复' : '  不可重试'))
  verification.append(head)
  if (result.unmetItems && result.unmetItems.length > 0) {
    const list = document.createElement('ul')
    for (const item of result.unmetItems) {
      const li = document.createElement('li')
      li.textContent = `未达成：${item}`
      list.append(li)
    }
    verification.append(list)
  }
  if (result.repairConditions && result.repairConditions.length > 0) {
    const detail = document.createElement('div')
    detail.className = 'muted'
    detail.textContent = result.repairConditions.join('；')
    verification.append(detail)
  }
}

function renderMcp(servers) {
  if (!mcpSummary || !mcpServers) return
  mcpServers.replaceChildren()
  if (servers.length === 0) {
    mcpSummary.textContent = '未配置'
    mcpServers.classList.add('muted')
    return
  }
  mcpServers.classList.remove('muted')
  mcpSummary.textContent = `${servers.length} 个服务器`
  for (const server of servers) {
    const li = document.createElement('li')
    const status = MCP_STATUS_TEXT[server.status] || server.status
    li.textContent = `${server.id} · ${status} · ${server.toolCount} 个工具${server.reason ? `（${server.reason}）` : ''}`
    mcpServers.append(li)
  }
}

function renderRecovery(state) {
  if (!recovery) return
  recovery.replaceChildren()
  const orphanRuns = (state && state.orphanRuns) || []
  const unknown = (state && state.unknownExecutions) || []
  if (orphanRuns.length === 0 && unknown.length === 0) return
  if (orphanRuns.length > 0) {
    const li = document.createElement('li')
    li.textContent = `上次遗留 ${orphanRuns.length} 个未完成 Run，已标记 interrupted（不会自动重跑）`
    recovery.append(li)
  }
  if (unknown.length > 0) {
    const li = document.createElement('li')
    li.textContent = `有 ${unknown.length} 个执行结果未知，需人工确认（不会自动重试）`
    recovery.append(li)
  }
}

function renderChanged(files) {
  if (!changedFiles) return
  changedFiles.replaceChildren()
  if (files.length === 0) {
    const li = document.createElement('li')
    li.textContent = '暂无'
    changedFiles.append(li)
    changedFiles.classList.add('muted')
    return
  }
  changedFiles.classList.remove('muted')
  for (const file of files) {
    const li = document.createElement('li')
    li.textContent = file
    changedFiles.append(li)
  }
}

function renderApprovals(pending) {
  if (!approvals) return
  if (pendingCount) pendingCount.textContent = String(pending.length)
  approvals.replaceChildren()
  if (pending.length === 0) {
    const empty = document.createElement('p')
    empty.className = 'muted'
    empty.textContent = '当前没有待审批项。'
    approvals.append(empty)
    return
  }
  for (const approval of pending) approvals.append(renderApproval(approval))
}

function renderApproval(approval) {
  const card = document.createElement('article')
  card.className = 'approval'

  const head = document.createElement('div')
  head.className = 'approval-head'
  const title = document.createElement('div')
  title.className = 'approval-title'
  const tool = document.createElement('span')
  tool.className = 'tool-name'
  tool.textContent = approval.toolName
  const meta = document.createElement('span')
  meta.className = 'approval-meta'
  meta.textContent = `到期 ${new Date(approval.expiresAt).toLocaleTimeString()}`
  title.append(tool, meta)
  head.append(title)
  card.append(head)

  const metaGrid = document.createElement('dl')
  metaGrid.className = 'meta-grid'
  const rows = [
    ['Proposal', approval.proposalId],
    ['路径', (approval.paths || []).join(', ') || '—'],
  ]
  if (approval.command) rows.push(['命令', `${approval.command} ${(approval.args || []).join(' ')}`.trim()])
  if (approval.executable) rows.push(['可执行', approval.executable])
  if (approval.external) {
    rows.push(['MCP 服务器', approval.external.server])
    rows.push(['MCP 工具', approval.external.tool])
    rows.push(['参数', approval.external.arguments])
  }
  for (const [label, value] of rows) {
    const dt = document.createElement('dt')
    dt.textContent = label
    const dd = document.createElement('dd')
    dd.textContent = text(value)
    metaGrid.append(dt, dd)
  }
  card.append(metaGrid)

  if (approval.diff) {
    const diff = document.createElement('pre')
    diff.className = 'diff'
    diff.textContent = approval.diff
    card.append(diff)
  }

  const actions = document.createElement('div')
  actions.className = 'actions'
  const deny = document.createElement('button')
  deny.type = 'button'
  deny.textContent = '拒绝'
  const approve = document.createElement('button')
  approve.type = 'button'
  approve.className = 'primary'
  approve.textContent = '批准'
  const submit = (decision) => {
    approve.disabled = true
    deny.disabled = true
    void decide(approval.id, decision).then((accepted) => {
      if (!accepted) {
        approve.disabled = false
        deny.disabled = false
        showToast('该审批已处理或不存在')
      }
    })
  }
  deny.addEventListener('click', () => submit('denied'))
  approve.addEventListener('click', () => submit('approved'))
  actions.append(deny, approve)
  card.append(actions)
  return card
}

async function submitTask() {
  if (!taskInput || !taskSubmit) return
  const text = taskInput.value.trim()
  if (text === '') {
    showToast('请输入任务描述')
    return
  }
  taskSubmit.disabled = true
  try {
    const accepted = await sendPrompt(text)
    if (accepted) {
      taskInput.value = ''
      showToast('任务已发送')
    } else {
      showToast('会话未就绪，无法发送')
    }
  } catch {
    showToast('发送失败')
  } finally {
    taskSubmit.disabled = false
  }
}

let toastTimer
function showToast(message) {
  if (!toast) return
  toast.textContent = message
  toast.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => toast.classList.remove('show'), 1800)
}

/* 直接打开 HTML（无 Electron）时的本地演示：不产生任何真实副作用。 */
const localDemo = {
  connected: false,
  runState: 'running',
  enforcement: { mode: 'workspace-write', level: 'degraded', reasons: ['演示模式：ACL 不可用，策略层降级'] },
  pending: [
    {
      id: 'demo-proposal-1',
      proposalId: 'demo-proposal-1',
      toolName: 'apply_edit',
      diff: '--- a/src/main.c\n+++ b/src/main.c\n@@ -1,3 +1,3 @@\n void main(void) {\n-  delay(100);\n+  delay_ms(100);\n }\n',
      paths: ['src/main.c'],
      command: null,
      args: [],
      executable: null,
      external: null,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
  ],
  mcp: [],
  session: { status: 'idle', mode: 'task', reason: 'demo' },
  recovery: { orphanRuns: [], unknownExecutions: [] },
  transcript: [
    { role: 'user', text: '把 src/main.c 里的 delay(100) 改成 delay_ms(100)。' },
    { role: 'assistant', text: '已生成改动，等待审批。' },
  ],
  verification: {
    verdict: 'partial',
    retryable: true,
    unmetItems: ['compile'],
    repairConditions: ['unmet: compile', 'primary goals unmet'],
  },
  changedFiles: ['src/main.c'],
}

const api = window.mcuDesktop
async function switchMode() {
  if (!modeSelect || !modeApply) return
  if (!api) {
    showToast('演示模式不能切换会话模式')
    return
  }
  const mode = modeSelect.value
  modeApply.disabled = true
  try {
    const accepted = await api.switchMode(mode)
    showToast(accepted ? `已切换到${mode === 'chat' ? '对话（只读）' : '任务'}会话` : '有任务在运行，先停止再切换')
  } catch {
    showToast('切换会话失败')
  } finally {
    modeApply.disabled = false
  }
}

async function decideHuman(decision) {
  if (humanApprove) humanApprove.disabled = true
  if (humanReject) humanReject.disabled = true
  try {
    const accepted = api ? await api.human(decision) : false
    showToast(accepted ? (decision === 'approved' ? '已确认通过' : '已拒绝') : '当前不在人工验收阶段')
  } catch {
    showToast('人工验收操作失败')
  } finally {
    if (humanApprove) humanApprove.disabled = false
    if (humanReject) humanReject.disabled = false
  }
}

async function abortTask() {
  if (!api) {
    showToast('演示模式没有可取消的任务')
    return
  }
  const aborted = await api.abort()
  showToast(aborted ? '已请求取消' : '当前没有可取消的任务')
}

async function sendPrompt(text) {
  if (api) return api.prompt(text)
  showToast('演示模式不会真正执行任务')
  return false
}

async function decide(id, decision) {
  if (api) return api.decide(id, decision)
  const index = localDemo.pending.findIndex((item) => item.id === id)
  if (index === -1) return false
  localDemo.pending.splice(index, 1)
  localDemo.runState = decision === 'approved' ? 'awaiting_verification' : 'cancelled'
  localDemo.verification = decision === 'approved'
    ? { verdict: 'passed', retryable: false, unmetItems: [], repairConditions: [] }
    : undefined
  renderSnapshot(localDemo)
  showToast(decision === 'approved' ? '已批准（演示）' : '已拒绝（演示）')
  return true
}

if (taskSubmit) {
  taskSubmit.addEventListener('click', () => {
    void submitTask()
  })
}
if (taskAbort) {
  taskAbort.addEventListener('click', () => {
    void abortTask()
  })
}
if (humanApprove) {
  humanApprove.addEventListener('click', () => {
    void decideHuman('approved')
  })
}
if (humanReject) {
  humanReject.addEventListener('click', () => {
    void decideHuman('rejected')
  })
}
if (modeApply) {
  modeApply.addEventListener('click', () => {
    void switchMode()
  })
}

async function boot() {
  if (api) {
    renderSnapshot(await api.snapshot())
    const mode = await api.mode()
    if (mode === 'demo' && modeBadge) setBadge(modeBadge, '演示数据', 'badge-neutral')
    api.onUpdate(renderSnapshot)
    setInterval(async () => renderSnapshot(await api.snapshot()), 2000)
  } else {
    renderSnapshot(localDemo)
  }
}

void boot()
