export const packageName = '@agent-desktop/runtime-pi'

export type {
  ApplyToolInput,
  ApprovalDecision,
  ApprovalDescriptor,
  ApprovalGate,
  ApprovalRequest,
  CompletionToolInput,
  CompactionSettings,
  ExecToolInput,
  HostMode,
  HostStateHooks,
  HostToolHandlers,
  HostToolResult,
  ProposeToolInput,
  SemanticEventSink,
  ToolCallContext,
  VerifierGate,
  VerifierVerdict,
} from './contracts.js'
export {
  ApprovalLedger,
  ApprovalRequiredError,
  createHostTools,
  createMemorySpill,
  HOST_TOOL_NAMES,
  READ_ONLY_HOST_TOOLS,
  requiresApproval,
  ToolAbortedError,
  ToolInputError,
  type HostToolName,
  type HostToolsOptions,
  type SpillLocator,
  type SpillStore,
} from './tools.js'
export { createEventBridge, createHostExtension, mapSessionEvent, type BridgeContext } from './events.js'
export {
  buildStaticSystemPrompt,
  openHostSession,
  type HostSessionHandle,
  type HostSessionSpec,
} from './session.js'
