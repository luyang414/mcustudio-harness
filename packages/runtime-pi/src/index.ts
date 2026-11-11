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
  HostContextProvider,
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
  type ExternalToolBinding,
  type SpillLocator,
  type SpillStore,
} from './tools.js'
export {
  composeContextPrompt,
  createEventBridge,
  createHostExtension,
  findLastCompactionEntryId,
  isUntrustedToolResult,
  mapSessionEvent,
  usageDelta,
  wrapExecCommandResult,
  wrapMcpToolResult,
  type BridgeContext,
} from './events.js'
export {
  buildStaticSystemPrompt,
  openHostSession,
  resumeHostSession,
  type HostSessionHandle,
  type HostSessionSpec,
} from './session.js'
export {
  createModelBinding,
  readModelConfig,
  type ModelBinding,
  type ModelProviderConfig,
} from './model.js'
export {
  formatSkillIndex,
  loadSkillIndex,
  readSkillBody,
  type SkillDiagnostic,
  type SkillIndex,
  type SkillIndexOptions,
  type SkillSummary,
} from './skills.js'

export {
  mayAuthorize,
  neutralizeReservedMarkers,
  STATUS_MARKER,
  UNTRUSTED_TAG,
  wrapUntrusted,
  type ContextAuthority,
} from './untrusted.js'
