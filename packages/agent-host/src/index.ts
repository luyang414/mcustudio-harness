export { AgentHost, type AgentHostOptions } from './host.js'
export { CommandNotFoundError, type CommandNotFoundDetail } from './errors.js'
export { workspacePath, protectedWorkspaceName } from './workspace-path.js'
export { canonicalAbsolutePath, canonicalWorkspaceRoot, sameWorkspace, workspaceCanonicalId, workspaceIdForRoot, workspaceLegacyId } from './workspace-identity.js'
export { assertAbsolutePath, assertOutsideWorkspace, isPathInside, optionalAbsolutePath } from './path-safety.js'
export { PeripheralEditRecoveryError, preparePeripheralEdits } from './peripheral-edits.js'
export { searchWorkspace, type WorkspaceSearchResult } from './workspace-search.js'
export { findWorkspaceFiles, searchWorkspaceContent, type SearchStatus, type WorkspaceContentSearchResult, type WorkspaceFindResult, type RipgrepOptions } from './workspace-rg.js'
export { readWorkspaceFile, type WorkspaceReadResult } from './workspace-read.js'
export { formatImageReadOutput, MAX_IMAGE_BYTES, MAX_IMAGE_DIMENSION, MAX_IMAGE_PIXELS, readWorkspaceImage, sniffImageMediaType, type WorkspaceImageMediaType, type WorkspaceImageResult } from './workspace-image.js'
export { BackgroundJobManager, type BackgroundJobRead, type BackgroundJobSnapshot, type BackgroundJobStart, type BackgroundJobStatus } from './background-jobs.js'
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

export {
  createCodingTools,
  codingCommandAccess,
  DEFAULT_CODING_COMMANDS,
  type CodingToolsOptions,
} from './coding-tools.js'

export {
  boundMcpContent,
  boundMcpResult,
  BOUNDED_RESULT_THRESHOLD,
  type BoundedMcpContent,
  type BoundedResult,
} from './bounded-result.js'

export {
  createCommandOutputStore,
  type CommandOutputEntry,
  type CommandOutputStore,
} from './output-store.js'
