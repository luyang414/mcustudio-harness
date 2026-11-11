export { AgentHost, type AgentHostOptions } from './host.js'
export {
  ChatPolicyError,
  ChatRunController,
  DEFAULT_CHAT_POLICY,
  type ChatCompletionPolicy,
  type ChatRunOptions,
  type ChatSettleReason,
} from './chat.js'
export {
  createApprovalBroker,
  createHostComposition,
  createRunBudget,
  scanOrphanRuns,
  WorkspaceObservation,
  type ApprovalBroker,
  type ApprovalTicket,
  type HostComposition,
  type HostCompositionOptions,
  type VerificationView,
} from './host-adapter.js'

export { buildSessionContext, type SessionContextBuild, type SessionContextOptions } from './session-context.js'

export {
  attachHostSession,
  isActiveRunState,
  transcriptOf,
  type AttachedHostSession,
  type AttachHostSessionOptions,
  type TranscriptMessage,
} from './session-runtime.js'

export type {
  McpCallOutcome,
  McpServerHealthView,
  McpToolDescriptor,
  McpToolSource,
} from './types.js'

export {
  ApprovalConsole,
  createDesktopController,
  type ApprovalView,
  type DesktopController,
  type DesktopControllerOptions,
  type DesktopSnapshot,
} from './approval-console.js'
