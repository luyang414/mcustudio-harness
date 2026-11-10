import type { SemanticEventStore } from '@agent-desktop/event-store'
import type { PolicyEngine } from '@agent-desktop/policy-engine'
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
}

/** 人工审批通道：返回 approved/denied；抛错视同拒绝（fail-closed）。 */
export interface ApprovalChannel {
  ask(prompt: ApprovalPrompt): Promise<'approved' | 'denied'>
}

export interface ApprovalServiceOptions {
  sessionId: string
  runId: string
  proposals: ProposalStore
  policy: PolicyEngine
  events: SemanticEventStore
  channel: ApprovalChannel
  /** 用于 apply 阶段强制 kind：只有 apply/exec 可执行副作用。 */
  registry: { kindOf(name: string): string }
  /** 超时即拒绝，默认 60s。 */
  timeoutMs?: number
  /** 审批通过、Proposal 记账后执行真实副作用（写盘/命令）；抛错即视为 apply 失败。 */
  onApply?: (proposal: Proposal) => void | Promise<void>
  /** 执行补偿日志：intent/committed/aborted；崩溃残留由 pending() 上报。 */
  journal?: ApplyJournal
}

export type ApplyOutcome =
  | { status: 'applied'; decisionAt: string }
  | { status: 'denied'; reason: 'denied' | 'timeout' | 'channel-error' }
  | { status: 'rejected'; code: string; reason: string }

export interface ProposeInput {
  toolName: string
  diff: string
  precondition: Precondition
  expiresAt: string
}
