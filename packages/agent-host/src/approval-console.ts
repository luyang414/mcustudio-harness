/** 桌面审批台：把 ApprovalChannel 变成可查询、可决策的队列，并暴露只读快照。 */

import type { ApprovalChannel, ApprovalPrompt } from '@agent-desktop/approval-service'
import type { SandboxEnforcement } from '@agent-desktop/sandbox'
import type { HostStateHooks } from '@agent-desktop/runtime-contracts'
import type { RunState } from '@agent-desktop/verifier'
import {
  createHostComposition,
  type HostComposition,
  type HostCompositionOptions,
  type VerificationView,
} from './host-adapter.js'
import type { McpServerHealthView } from './types.js'

/** 一次待审批的完整内容：人类看到的必须就是将被执行的内容。 */
export interface ApprovalView {
  id: string
  toolCallId?: string
  proposalId: string
  toolName: string
  diff: string
  diffHash: string
  paths: readonly string[]
  command: string | null
  args: readonly string[]
  executable: string | null
  cwd?: string
  sandboxMode?: 'workspace-write' | 'danger-full-access'
  justification?: string
  timeoutMs?: number
  /** MCP 外部工具的真实调用目标；内置工具为 null。 */
  external: { server: string; tool: string; arguments: string } | null
  expiresAt: string
  requestedAt: string
}

/** 桌面端只读快照；不包含模型自述，全部来自 Host/执行器真实状态。 */
export interface DesktopSnapshot {
  connected: boolean
  /** `idle` 表示尚未打开会话（不是“运行中”）；其余为真实状态机状态。 */
  runState: RunState | 'idle'
  enforcement: SandboxEnforcement
  pending: readonly ApprovalView[]
  verification?: VerificationView
  changedFiles: readonly string[]
  /** MCP 服务器状态；未配置时为空数组。 */
  mcp: readonly McpServerHealthView[]
}

interface Entry {
  view: ApprovalView
  promise: Promise<'approved' | 'denied'>
  resolve: (decision: 'approved' | 'denied') => void
  timer?: ReturnType<typeof setTimeout>
}

function viewOf(prompt: ApprovalPrompt): ApprovalView {
  return {
    id: prompt.proposalId,
    proposalId: prompt.proposalId,
    toolName: prompt.toolName,
    diff: prompt.diff,
    diffHash: prompt.diffHash,
    paths: [...prompt.paths],
    command: prompt.command ?? null,
    args: [...(prompt.args ?? [])],
    executable: prompt.executable ?? null,
    ...(prompt.cwd === undefined || prompt.cwd === null ? {} : { cwd: prompt.cwd }),
    external: prompt.external === undefined || prompt.external === null
      ? null
      : { server: prompt.external.server, tool: prompt.external.tool, arguments: prompt.external.arguments },
    expiresAt: prompt.expiresAt,
    requestedAt: new Date().toISOString(),
  }
}

/**
 * 审批队列：`ask()` 挂起等待人类决策，`decide()` 兑现；超时由 ApprovalService 负责。
 * 重复 proposalId 复用同一挂起项，避免 UI 出现两条相同审批。
 */
export class ApprovalConsole implements ApprovalChannel {
  private readonly entries = new Map<string, Entry>()
  private readonly watchers = new Set<(pending: readonly ApprovalView[]) => void>()

  ask(prompt: ApprovalPrompt): Promise<'approved' | 'denied'> {
    const existing = this.entries.get(prompt.proposalId)
    if (existing) return existing.promise
    let resolve!: (decision: 'approved' | 'denied') => void
    const promise = new Promise<'approved' | 'denied'>((done) => { resolve = done })
    const entry: Entry = { view: viewOf(prompt), promise, resolve }
    const expiresAt = Date.parse(prompt.expiresAt)
    if (Number.isFinite(expiresAt)) {
      // 审批超时后 UI 必须自己撤销条目，不能留下永远点不动的卡片。
      entry.timer = setTimeout(() => {
        if (this.entries.delete(prompt.proposalId)) {
          resolve('denied')
          this.emit()
        }
      }, Math.max(0, expiresAt - Date.now()))
    }
    this.entries.set(prompt.proposalId, entry)
    this.emit()
    return promise
  }

  /** 人类决策；未知/已处理的 id 返回 false，迟到点击不会二次生效。 */
  decide(id: string, decision: 'approved' | 'denied'): boolean {
    const entry = this.entries.get(id)
    if (!entry) return false
    this.entries.delete(id)
    if (entry.timer !== undefined) clearTimeout(entry.timer)
    entry.resolve(decision)
    this.emit()
    return true
  }

  /** 超时/取消：撤销单个未决项（幂等）。 */
  cancel(id: string): void {
    const entry = this.entries.get(id)
    if (entry === undefined) return
    this.entries.delete(id)
    if (entry.timer !== undefined) clearTimeout(entry.timer)
    entry.resolve('denied')
    this.emit()
  }

  /** 窗口关闭/会话销毁：未决审批一律按拒绝收敛，不能悬挂。 */
  cancelAll(): void {
    if (this.entries.size === 0) return
    const entries = [...this.entries.values()]
    this.entries.clear()
    for (const entry of entries) {
      if (entry.timer !== undefined) clearTimeout(entry.timer)
      entry.resolve('denied')
    }
    this.emit()
  }

  pending(): readonly ApprovalView[] {
    return [...this.entries.values()]
      .map((entry) => entry.view)
      .sort((left, right) => (left.requestedAt < right.requestedAt ? -1 : 1))
  }

  subscribe(watcher: (pending: readonly ApprovalView[]) => void): () => void {
    this.watchers.add(watcher)
    watcher(this.pending())
    return () => this.watchers.delete(watcher)
  }

  private emit(): void {
    const pending = this.pending()
    for (const watcher of Array.from(this.watchers)) watcher(pending)
  }
}

export interface DesktopControllerOptions extends Omit<HostCompositionOptions, 'channel'> {}

export interface DesktopController {
  composition: HostComposition
  console: ApprovalConsole
  /** 传给 openHostSession 的 hooks：在 Host 原生钩子上追加 UI 刷新。 */
  hooks: HostStateHooks
  snapshot(): DesktopSnapshot
  decide(id: string, decision: 'approved' | 'denied'): boolean
  /**
   * 人工验收：只确认 Verifier 已通过的结论（approved → done）或拒绝（rejected → failed）。
   * 不在 awaiting_human_verification 时返回 false，不能让 UI 越权改终态。
   */
  human(decision: 'approved' | 'rejected'): boolean
  subscribe(listener: (snapshot: DesktopSnapshot) => void): () => void
  dispose(): void
}

/** 桌面组合根：审批队列 + HostComposition + 快照，UI 只读这里。 */
export function createDesktopController(options: DesktopControllerOptions): DesktopController {
  const console = new ApprovalConsole()
  const composition = createHostComposition({ ...options, channel: console })
  const listeners = new Set<(snapshot: DesktopSnapshot) => void>()

  const snapshot = (): DesktopSnapshot => {
    const verification = composition.verification()
    return {
      connected: true,
      runState: composition.runState(),
      enforcement: composition.enforcement(),
      pending: console.pending(),
      ...(verification === undefined ? {} : { verification }),
      changedFiles: [...composition.observation.changedFiles],
      mcp: [...composition.mcpHealth()],
    }
  }

  const notify = (): void => {
    const current = snapshot()
    for (const listener of Array.from(listeners)) listener(current)
  }

  const unsubscribe = console.subscribe(notify)
  const hooks: HostStateHooks = {
    ...composition.hooks,
    onApprovalRequested(toolCallId) {
      composition.hooks.onApprovalRequested?.(toolCallId)
      notify()
    },
    onApprovalDecided(toolCallId, decision) {
      composition.hooks.onApprovalDecided?.(toolCallId, decision)
      notify()
    },
    onVerifierVerdict(verdict, attempt) {
      composition.hooks.onVerifierVerdict?.(verdict, attempt)
      notify()
    },
    onBudgetExhausted() {
      composition.hooks.onBudgetExhausted?.()
      notify()
    },
  }

  return {
    composition,
    console,
    hooks,
    snapshot,
    decide(id, decision) {
      return console.decide(id, decision)
    },
    human(decision) {
      if (composition.runState() !== 'awaiting_human_verification') return false
      composition.host.human(decision)
      notify()
      return true
    },
    subscribe(listener) {
      listeners.add(listener)
      listener(snapshot())
      return () => listeners.delete(listener)
    },
    dispose() {
      unsubscribe()
      listeners.clear()
      console.cancelAll()
    },
  }
}
