import type { SemanticEventStore } from '@agent-desktop/event-store'
import type { PolicyDecision, PolicyRequest } from '@agent-desktop/policy-engine'
import type { Precondition, Proposal, ProposalStore } from '@agent-desktop/proposal-store'
import type { ApplyJournal } from './journal.js'

export interface ApprovalPrompt {
  proposalId: string
  toolName: string
  diff: string
  diffHash: string
  paths: readonly string[]
  expiresAt: string
  /** exec_command 审批必须让人类看到真实命令与参数，不能只给空 diff。 */
  command?: string | null
  args?: readonly string[]
  /** 人类看到的真实可执行文件路径，与执行端一致。 */
  executable?: string
  /** 命令工作目录；人类看到的就是执行所用的工作目录。 */
  cwd?: string | null
  /** 外部工具（MCP）的调用目标：服务器、工具、参数预览；内置工具不出现。 */
  external?: { server: string; tool: string; arguments: string } | null
}

/** 人工审批通道：返回 approved/denied；抛错视同拒绝（fail-closed）。 */
export interface ApprovalChannel {
  ask(prompt: ApprovalPrompt): Promise<'approved' | 'denied'>
  /** 超时/取消时通知入口撤销未决项；缺失时由调用方自行超时。 */
  cancel?(proposalId: string): void
}

/** 审批服务只依赖策略的最小面：版本 + 判定；PolicyEngine 直接满足。 */
export interface PolicyGate {
  readonly policyVersion: string
  decide(request: PolicyRequest): PolicyDecision
}

export interface ApprovalServiceOptions {
  sessionId: string
  runId: string
  proposals: ProposalStore
  policy: PolicyGate
  events: SemanticEventStore
  channel: ApprovalChannel
  /** 用于 apply 阶段强制 kind：只有 apply/exec 可执行副作用。 */
  registry: { kindOf(name: string): string }
  /** 超时即拒绝，默认 60s。 */
  timeoutMs?: number
  /**
   * 审批通过后执行真实副作用（写盘/命令）。
   * 执行器须在提交点调用 `beforeCommit`，并在副作用落地后注册 `setRollback`，
   * 供后续记账失败时恢复原状。
   */
  onApply?: (proposal: Proposal, controls: ApplyControls) => void | Promise<void>
  /** 执行补偿日志：intent/committed/aborted；崩溃残留由 pending() 上报。 */
  journal?: ApplyJournal
  /** Pi 钩子已对同一 Proposal 完成审批时返回 true，避免 approval.* 事件重复记账。 */
  hasExternalApproval?: (proposalId: string) => boolean
}

export type ApplyOutcome =
  | { status: 'applied'; decisionAt: string }
  | { status: 'denied'; reason: 'denied' | 'timeout' | 'channel-error' }
  | { status: 'rejected'; code: string; reason: string }

export interface ApplyControls {
  /** 提交点前复查；抛错即取消，不执行副作用。 */
  beforeCommit: () => void
  /** 副作用已落地时注册回滚；未注册表示无需回滚。 */
  setRollback: (rollback: (() => void) | undefined) => void
}

export interface ApplyOptions {
  /** Run 的取消信号；提交副作用前必须复查。 */
  signal?: AbortSignal
  /** 最后一道状态检查（Host 提供）；抛错即按取消处理，不执行副作用。 */
  beforeCommit?: () => void
}

export interface ProposeInput {
  toolName: string
  diff: string
  precondition: Precondition
  expiresAt: string
}
