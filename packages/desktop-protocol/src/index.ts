/** 桌面 main ↔ Host 协议的公开入口；两侧只从这里取类型与校验函数。 */

export { commandGoModel } from './command-go.js'
export { opencodeGoModel, opencodeGoPreferences } from './opencode-go.js'
export { MODEL_REASONING_LEVELS, parseModelOverride, readModelOverrides, type ModelMetadataOverride, type ModelOverride } from './model-overrides.js'
export { BOARD_IMPORT_CHUNK_BYTES, BOARD_IMPORT_DRAFT_PREFIX, BOARD_SOURCE_LIMIT, boardImportPathFromText, codingBoardBindingProposalAt, codingBoardBindingReceiptAt, isBoardImportPath,
  type CodingBoardBindingProposal, type CodingBoardBindingReceipt, type CodingBoardImportChunk, type CodingBoardImportView } from './coding-board-import.js'

export {
  MAX_FRAME_BYTES,
  MAX_APPROVAL_TIMEOUT_MS,
  MAX_ID_CHARS,
  MAX_LOG_BYTES,
  MAX_PATH_CHARS,
  MAX_PROMPT_CHARS,
  MAX_TEXT_CHARS,
  PROTOCOL_VERSION,
  type ProtocolVersion,
} from './constants.js'

export {
  DECISIONS,
  HUMAN_DECISIONS,
  HOST_METHODS,
  frameBytes,
  isHostMethod,
  parseHostFrame,
  parseHostParams,
  parseHostResult,
  parseMainFrame,
  type ActiveTaskView,
  type CallFrame,
  type CodingActionResult,
  type CodingAttachmentRequest,
  type DshCodingActionResult,
  type EventFrame,
  type HelloFrame,
  type HostFrame,
  type HostMethod,
  type MainFrame,
  type MethodParams,
  type MethodResults,
  type ReadyFrame,
  type ResultFrame,
} from './frames.js'

export { ATTACHMENT_LIMITS, codingPromptAttachmentsAt, type CodingAttachmentError, type CodingAttachmentRef,
  type CodingAttachmentResult, type CodingAttachmentStage, type CodingAttachmentUpload, type CodingFileAttachment,
  type CodingImageAttachment, type CodingImageBytes, type CodingImageMediaType, type CodingPromptAttachments } from './coding-attachments.js'


export {
  INITIAL_HOST_CURSOR,
  beginHostInstance,
  decideHostEvent,
  type EventDecision,
  type HostCursor,
} from './ordering.js'

export {
  SESSION_MODES,
  parseSnapshot,
  type AgentPresetView,
  type ApprovalView,
  type BuildStatus,
  type BuildView,
  type CodingModelView,
  type CodingGoalView,
  type CodingKnowledgeBindingView,
  type CodingSettlementView,
  type CodingSessionSummary,
  type CodingWorkspaceSummary,
  type CodingView,
  type CodingQueueView,
  type CodingQueueItemView,
  type CodingTerminalView,
  type ContextUsageView,
  type EnforcementLevel,
  type FileEntryView,
  type ModelEntryView,
  type ExternalCallView,
  type McpServerHealthView,
  type RecoveryView,
  type RunStateValue,
  type SandboxMode,
  type SessionMode,
  type SessionStatus,
  type SessionView,
  type SnapshotV1,
  type TranscriptMessageView,
  type VerificationView,
  type VerdictValue,
} from './snapshot.js'

export {
  CONNECTION_STATES,
  decideView,
  parseDesktopView,
  type ConnectionState,
  type DesktopView,
  type HostRef,
  type ViewDecision,
} from './view.js'

export {
  Invalid,
  type Result,
  type ValidationCode,
  type ValidationIssue,
  type WireError,
  type WireErrorCode,
} from './validation.js'

export { codingContextSourceAt, codingSubagentAt, codingTodosAt, CODING_TODO_STATUSES, type CodingContextSource, type CodingTodoItem, type CodingTodoStatus, matchesCodingContext, type CodingAction, type CodingActionContext, type CodingAgentPresetError, type CodingAgentPresetErrorCode, type CodingMessageBlock, type CodingMessageView, type CodingPermissionMode, type CommandApprovalPolicy, type CodingSubmissionError, type CodingToolCallView, type CodingToolStatus, type CodingQueueAction, type CodingSubagentStatus, type CodingSubagentView } from './coding.js'
export { codingQuestionRefAt, codingQuestionAnswerAt, codingQuestionViewAt, type CodingQuestion, type CodingQuestionAnswer, type CodingQuestionRef, type CodingQuestionSubmission, type CodingQuestionView } from './coding-questions.js'
export type { CodingApprovalDecision } from './coding.js'
export { codingQueryAt, codingQueryResultAt, RECORD_CONTENT_PAGE_CHARS, type CodingRecordContentRef, type CodingQuery, type CodingQueryErrorCode, type CodingQueryFailure, type CodingQueryResult, type CodingQuerySource, type CodingSessionReference, type CodingSkillCatalog, type CodingSkillView } from './coding-query.js'
export { journalRecordIdentity, journalRecordText, journalUserText } from './record-content.js'
export { codingChangePreviewAt, codingChangesViewAt, type CodingChangeFile, type CodingChangeOrigin, type CodingChangePreview, type CodingChangeScan, type CodingChangeScanState, type CodingChangesView, type CodingGitStatus } from './coding-changes.js'
export { codingTurnChangesDiffAt, codingTurnChangesDiffResultAt, codingTurnChangesSummaryResultAt, type CodingTurnChangesDiffResult, type CodingTurnChangesSummaryResult, type CodingTurnChangesUnavailable, codingTurnChangesEntryAt, codingTurnChangesListAt, codingTurnChangesSummaryAt, type CodingTurnChangesDiff, type CodingTurnChangesEntry, type CodingTurnChangesList, type CodingTurnChangesFile, type CodingTurnChangesHunk, type CodingTurnChangesSummary } from './coding-turn-changes.js'
export type { DshRevertReceipt, DshRevertRequest } from './dsh-revert.js'
export { codingQueueRecoveryAt, type CodingQueueRecovery, type CodingQueueEntry } from './coding-queue.js'
export { boundJournalRecords, journalToolPresentation, journalToolResultPresentation, projectJournalMessages, summarizeJournalUsage,
  type CodingJournalEvent, type CodingJournalRecord, type CodingJournalUsage } from './journal.js'
export { codingFeedbackAt, codingFeedbackItemAt, type CodingFeedbackRequest, type CodingFeedbackResult, type CodingFeedbackItem } from './coding-feedback.js'
export { MAX_REFERENCE_ITEMS, MAX_WORKSPACE_BYTES, MAX_WORKSPACE_ENTRIES, MAX_WORKSPACE_LINES, MAX_WORKSPACE_TEXT_BYTES, type WorkspaceFileRequest, type WorkspaceFileResult } from './workspace-files.js'
export { scopedWorkspaceFileRequestAt, type ScopedWorkspaceFileRequest, type WorkspaceFileOperation, type WorkspaceFileScope } from './workspace-files.js'
export { inspectPresentedFile, MAX_PRESENTED_DESCRIPTION_CHARS, MAX_PRESENTED_FILES, presentedFilesAt, presentedPathAt,
  type PresentedFile, type PresentedFileStatus } from './coding-deliverables.js'
export { collectKnowledgeEvidence, knowledgeEvidenceAt, knowledgeQueryEvidenceAt, type CodingKnowledgeAction, type CodingKnowledgePin, type CodingKnowledgeRequest, type CodingKnowledgeResult, type KnowledgeEvidence, type KnowledgeEvidenceRef, type KnowledgeQueryEvidence } from './coding-knowledge.js'

export type {
  CustomEndpointModelView,
  CustomEndpointProbeResultView,
  CustomEndpointSaveInput,
  CustomEndpointView,
  ModelCatalogEntryView,
  ProviderAuthKind,
  ProviderRequest,
  ProviderResponse,
  ProviderStatusReportView,
  ProviderStatusView,
} from './provider.js'
export * from './project-creation.js'
