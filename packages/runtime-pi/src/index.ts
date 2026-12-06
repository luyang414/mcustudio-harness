export { ModelRuntime } from '@earendil-works/pi-coding-agent'
export { forkHostSession } from './session.js'
export type { ToolDefinition } from '@earendil-works/pi-coding-agent'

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
  compactionNoopOf,
  createEventBridge,
  createHostExtension,
  findLastCompactionEntryId,
  isUntrustedToolResult,
  mapSessionEvent,
  ModelEventTracker,
  usageDelta,
  wrapExecCommandResult,
  wrapJobOutputResult,
  wrapMcpToolResult,
  wrapReadOutputResult,
  type BridgeContext,
  type CompactionNoop,
} from './events.js'
export {
  buildStaticSystemPrompt,
  openHostSession,
  repairDanglingToolResults,
  resumeHostSession,
  type HostMessageEntry,
  type HostSessionHandle,
  type HostSessionSpec,
} from './session.js'
export {
  createModelBinding,
  defaultAgentDir,
  defaultEffortOf,
  readModelConfig,
  reconfigureModelMetadata,
  thinkingLevelsOf,
  type ModelBinding,
  type ModelProviderConfig,
} from './model.js'
export { normalizeCodingImage } from './prompt-image.js'
export { createReadOnlySubagentsExtension, createSubagentService, ensureSubagentDirectory, READ_ONLY_SUBAGENT_ROLES, removeSubagentDirectory, subagentDirectory, subagentDirectoryName, subagentRole } from './subagents/index.js'
export type {
  ReadOnlySubagentRole,
  ReadOnlySubagentsOptions,
  SubagentChild,
  SubagentChildSpec,
  SubagentRunDetails,
  SubagentRunOptions,
  SubagentRunOutcome,
  SubagentService,
  SubagentStatus,
  SubagentUsage,
} from './subagents/index.js'
export { readRootProjectInstructions, type ProjectResourceGrant } from './project-resources.js'
export {
  clearProviderCredential,
  createProviderRuntime,
  defaultProviderPaths,
  isCustomEndpointId,
  listCustomEndpoints,
  listModelCatalog,
  listProviderStatus,
  probeCustomEndpoint,
  refreshProviderCatalogs,
  removeCustomEndpoint,
  resolveDefaultModel,
  saveCustomEndpoint,
  setProviderApiKey,
  type CustomEndpointModelView,
  type CustomEndpointView,
  type ModelCatalogEntryView,
  type ProviderAuthKind,
  type ProviderCatalogRefreshView,
  type ProviderPaths,
  type ProviderStatusReportView,
  type ProviderStatusView,
  type SaveCustomEndpointInput,
} from './providers.js'
export { listHostSessionSummaries } from './session-catalog.js'
export { readHostSessionHistory, HistoryReadError, type HostSessionHistory, type HistoryReadErrorCode } from './session-history.js'
export {
  formatSkillIndex,
  loadSkillIndex,
  readSkillBody,
  readSkillKeywords,
  type SkillDiagnostic,
  type SkillIndex,
  type SkillIndexOptions,
  type SkillSummary,
  type SkillCatalog,
  catalogFromResourceLoader,
  skillCatalogVersion,
} from './skills.js'

export { formatAgentStatus, type AgentStatusInput } from './agent-status.js'

export {
  MAX_UNTRUSTED_BYTES,
  mayAuthorize,
  neutralizeReservedMarkers,
  STATUS_MARKER,
  UNTRUSTED_TAG,
  wrapUntrusted,
  type ContextAuthority,
} from './untrusted.js'
