import type { SemanticEventStore } from '@agent-desktop/event-store'
import type { PolicyEngine } from '@agent-desktop/policy-engine'
import type { Precondition, Proposal, ProposalStore } from '@agent-desktop/proposal-store'

export interface ApprovalPrompt {
  proposalId: string
  toolName: string
  diff: string
  diffHash: string
  paths: readonly string[]
  expiresAt: string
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
  /** 超时即拒绝，默认 60s。 */
  timeoutMs?: number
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
