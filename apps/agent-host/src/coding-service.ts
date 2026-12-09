import { acknowledgeCodingQueueRecovery, rebuildCodingQueue, QUEUE_RECOVERY_METADATA } from './coding-queue-recovery.js'
import { SUBMISSION_LIMIT, submissionDigest, type CodingSubmission, type CodingSubmissions } from './coding-submissions.js'
import type { CodingChangePreview, CodingQuestionRef, CodingQuestionSubmission,
  CodingQuery, CodingQueryResult, CodingTurnChangesDiffResult,
  CodingTurnChangesList, CodingTurnChangesSummaryResult, ApprovalView as ProtocolApprovalView, CommandApprovalPolicy } from '@mcustudio/desktop-protocol'
import { CodingQuestions, QUESTION_METADATA } from './coding-questions.js'
import { sessionPresentTool } from './coding-deliverables.js'
import { queryCodingSessions, type CodingQueryWorkspace } from './coding-session-queries.js'
import { MAX_PATH_CHARS, type ModelMetadataOverride } from '@mcustudio/desktop-protocol'
/** Coding 会话的桌面服务：默认产品路径，不加载 task 契约，不装配 Proposal/Verifier。 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  createCodingTools,
  codingCommandAccess,
  boundMcpContent,
  createCommandOutputStore,
  searchWorkspace,
  transcriptOf,
  type BackgroundJobManager,
} from '@mcustudio/agent-host'
import { SemanticEventStore } from '@mcustudio/event-store'
import { loadMcpConfig, mcpServerConfigHash, McpManager } from '@mcustudio/mcp-client'
import { mcpServerTrusted, readMcpTrustGrants } from './mcp-trust.js'
import { isPathInside, optionalAbsolutePath, protectedWorkspaceName, workspaceIdForRoot, workspacePath } from '@mcustudio/workspace-fs'
import { resolveStateRoot } from './state-root.js'
import { readTurnChangesMarkers, TURN_CHANGES_METADATA, turnChangesOwner, TurnChangesStore } from './turn-changes-store.js'
import type { CodingApprovalDecision, CodingAttachmentError, CodingAttachmentStage, CodingAttachmentUpload, CodingImageBytes, CodingSubmissionError,
  CodingGoalView, CodingKnowledgeBindingView, CodingPermissionMode, CodingPromptAttachments, CodingQueueAction, CodingTerminalView, FileEntryView } from '@mcustudio/desktop-protocol'
import {
  createModelBinding,
  defaultAgentDir,
  forkHostSession,
  openHostSession,
  readModelConfig,
  reconfigureModelMetadata,
  formatAgentStatus,
  compactionNoopOf,
  ApprovalLedger,
  removeSubagentDirectory,
  clearProviderCredential,
  createProviderRuntime,
  defaultProviderPaths,
  listCustomEndpoints,
  listModelCatalog,
  listProviderStatus,
  probeCustomEndpoint,
  refreshProviderCatalogs,
  removeCustomEndpoint,
  resolveDefaultModel,
  saveCustomEndpoint,
  setProviderApiKey,
  type ApprovalDecision,
  type ApprovalDescriptor,
  type ApprovalGate,
  type ApprovalRequest,
  type CustomEndpointView,
  type HostMessageEntry,
  type HostSessionHandle,
  type ModelBinding,
  type ModelProviderConfig,
  type ModelRuntime,
  type ProviderPaths,
  type ProviderStatusReportView,
  type ProjectResourceGrant,
  type SaveCustomEndpointInput,
  type ToolDefinition,
} from '@mcustudio/runtime-pi'
import { BACKGROUND_COMMAND_TIMEOUT_MS, resolveExecutable, type SandboxEnforcement } from '@mcustudio/sandbox'
import { persistModel, readPersistedModel } from './model-config.js'
import { isPermissionMode, readHostPreferences, readProjectResourceGrants, readSessionPermissionGrant, writeSessionPermissionGrant } from './preferences.js'
import { buildCodingSystemPromptForPreset, codingRuntimeContext } from './coding-system-prompt.js'
import { DEFAULT_AGENT_PRESET, agentPresetRoster, isAgentPresetId, resolveRequestedAgentPreset, resolveSavedAgentPreset, type AgentPresetDefinition } from './agent-presets/index.js'
import { createProjectHook } from './project-hooks.js'
import { resolveEmbeddedPython } from './embedded-python.js'
import { sessionFeedback } from './coding-feedback.js'
import type { CodingFeedbackRequest, CodingFeedbackResult } from '@mcustudio/desktop-protocol'
import { collectKnowledgeEvidence, type CodingKnowledgePin, type CodingKnowledgeRequest, type CodingKnowledgeResult } from '@mcustudio/desktop-protocol'
import { executeBoundKnowledgeQuery, installedKnowledgePin, sameKnowledgePin } from './knowledge/bound-query.js'
import { SESSION_PROJECT_TOOL, sessionProjectTool } from './knowledge/session-project.js'
import { boardContext, sessionBoardTool } from './board/session-board.js'
import { netlistContext, previewSessionNetlist, sessionBoardBindingTool, sessionNetlistChunk, sessionNetlistTool, type SessionNetlist } from './board/session-netlist.js'
import { boardImportPathFromText, isBoardImportPath, type CodingBoardBindingReceipt, type CodingBoardImportChunk } from '@mcustudio/desktop-protocol'
import type { ProjectBoard } from '@mcustudio/board'
import { readProjectBoard } from './board/project-board.js'
import { defaultKnowledgeReviewFile, generatorReviewFile, readKnowledgeReviews, reviewedForGenerator } from './knowledge/review.js'
import { captureKnowledgeSnapshot } from './knowledge/project-lock.js'
import { readProjectTemplatePin } from './knowledge/project-template.js'
import { TemplateStore, readInstalledTemplateSkill } from './knowledge/template-store.js'
import { readVerifiedSkillText } from './knowledge/source-tools.js'
import { withKnowledgeDocuments } from './knowledge/document-tools.js'
import { readCodingSessionEntries, readCodingSessionCatalog, persistCodingSessions, SessionIndexError, AGENT_PRESET_METADATA, codingSessionIndexExists, prepareCodingStartupSession, writeAgentPresetMarker, type CodingSessionIndexRow } from './coding-session-catalog.js'
import {
  KnowledgeSkillStore,
  KnowledgeSkillStoreError,
  knowledgeSnapshotFromLock,
  readProjectClockInputs,
  readKnowledgeSnapshotFromSessionFile,
  syncProjectKnowledgeReference,
  resolveKnowledgeSnapshot,
  readKnowledgeEvidence,
  KNOWLEDGE_SNAPSHOT_FORMAT,
  type KnowledgeSkillEntry,
  type KnowledgeSkillPin,
  type KnowledgeSnapshot,
} from './knowledge/index.js'
import { SessionKnowledgeRuntime } from './knowledge/session-runtime.js'
import { CodingTerminalManager } from './coding-terminal.js'
import { latestStoredTodos, projectCodingMessages, restoreModelRetries, toolResultFields, toolViewArgs } from './coding-messages.js'
import { checkCodingClaims, type ToolRunEvidence } from './claim-guard.js'
import { buildGateReason, hasBuildEntry, isFlashCommand, isSourceEditTool, isSuccessfulBuild } from './build-gate.js'
import { requiresDeviceApproval } from './command-approval.js'
import { classifyCommand } from './command-operation.js'
import { buildCommandApproval, type BuildCommandApproval } from './build-command-approval.js'
import { createCodingSnapshotProjection } from './coding-snapshot-projection.js'
import { SessionLifecycle, type AgentPresetChangeResult, type SessionLifecycleDeps } from './session/lifecycle.js'
import { SessionRuntime } from './session/runtime.js'
import { CodingSubmissionQueue } from './session/submission-queue.js'
import { CodingTurnRuntime, type GitWorktreeSnapshot } from './session/turn-runtime.js'
import { ATTACHMENT_METADATA, CodingSessionAttachments, committedImage, committedToolImage, type PreparedAttachments } from './coding-attachments.js'
import {
  sessionFileFor,
  type CompactContextOutcome,
  type HostService,
  type HostSnapshot,
  type SessionStatusView,
} from './service.js'

export type { AgentPresetActionFailure, AgentPresetChangeResult } from './session/lifecycle.js'

export interface CodingWorkspaceConfig {
  workspaceRoot: string
  sessionId: string
  createInitialSession?: true
  runId: string
  model?: ModelProviderConfig
  prompt?: string
}

export interface CodingServiceDeps {
  createModel?: (config: ModelProviderConfig) => Promise<ModelBinding>
  createProviderRuntime?: (paths: ProviderPaths) => Promise<ModelRuntime>
  projectResourceGrants?: () => readonly ProjectResourceGrant[]
  /** Test seam for a slow or pending turn-start baseline. */
  baseline?: () => Promise<GitWorktreeSnapshot>
  /** Test seam for a failed submission-attempt journal write. */
  beforeMarkAttempted?: () => void
}

function sameKnowledgeSnapshot(left: KnowledgeSnapshot | undefined, right: KnowledgeSnapshot): boolean {
  if (left === undefined || left.part !== right.part || left.packageName !== right.packageName) return false
  if (JSON.stringify(left.targets) !== JSON.stringify(right.targets)) return false
  if (left.skills.length !== right.skills.length) return false
  return left.skills.every((pin, index) => {
    const other = right.skills[index]
    return other !== undefined && pin.skillId === other.skillId && pin.version === other.version
      && pin.contentFingerprint === other.contentFingerprint
  })
}

function findKnowledgeReceiptPin(history: readonly HostMessageEntry[], pin: CodingKnowledgePin): CodingKnowledgePin | undefined {
  for (const message of projectCodingMessages(history, undefined, false, [])) {
    for (const block of message.blocks) {
      if (block.type !== 'tool-call') continue
      const found = block.knowledgeEvidence?.pin
      if (found !== undefined && found.skillId === pin.skillId && found.version === pin.version
        && found.contentFingerprint === pin.contentFingerprint) return found
    }
  }
  return undefined
}

function knowledgeBindingViewFromSnapshot(
  snapshot: KnowledgeSnapshot,
  sessionId: string,
  problem?: string,
): CodingKnowledgeBindingView {
  return {
    status: 'snapshot',
    sessionId,
    ...(snapshot.part === undefined ? {} : { part: snapshot.part }),
    ...(snapshot.packageName === undefined ? {} : { packageName: snapshot.packageName }),
    skills: snapshot.skills,
    ...(problem === undefined ? {} : { problem }),
  }
}

/** Coding 服务在通用 HostService 之上的必需能力。 */
const execFileAsync = promisify(execFile)

function permissionRank(mode: CodingPermissionMode): number {
  return mode === 'read-only' ? 0 : mode === 'workspace-write' ? 1 : 2
}

export interface CodingService extends HostService {
  decide(id: string, decision: CodingApprovalDecision): boolean
  boardImportChunk(id: string, index: number): CodingBoardImportChunk | undefined
  /** 用户在会话确认卡或网表预览弹窗保存了绑定：收起卡片，并让当前轮改用新绑定。 */
  boardBindingSaved(previewId: string, receipt: CodingBoardBindingReceipt, proposalId?: string): boolean
  knowledge(input: CodingKnowledgeRequest): Promise<CodingKnowledgeResult>
  submitRequest(input: CodingSubmission): Promise<{ accepted: boolean; duplicate?: true; attachmentError?: CodingAttachmentError; skillError?: 'skill-unavailable'; submissionError?: CodingSubmissionError }>
  answerQuestion(input: CodingQuestionSubmission): Promise<{ accepted: boolean; code?: string }>
  cancelQuestion(ref: CodingQuestionRef): Promise<boolean>
  codingQuery(query: CodingQuery, trustedWorkspaces: readonly CodingQueryWorkspace[], signal?: AbortSignal): Promise<CodingQueryResult>
  stageAttachment(upload: CodingAttachmentUpload): Promise<CodingAttachmentStage>
  readImageAttachment(attachmentId: string): CodingImageBytes | undefined
  submitAttachments(text: string, receipts: readonly string[]): Promise<{ accepted: boolean; attachmentError?: CodingAttachmentError; skillError?: 'skill-unavailable' }>
  configureModel(config: ModelProviderConfig): Promise<boolean>
  setPermissionMode(mode: 'read-only' | 'workspace-write' | 'danger-full-access'): Promise<boolean>
  selectModel(providerId: string, modelId: string, reasoningEffort?: string): Promise<boolean>
  goalGet(): CodingGoalView | null
  startGoal(ref: { id: string; revision: number }): Promise<boolean>
  goalCreate(objective: string, maxGoalRounds?: number): Promise<{ id: string; revision: number } | undefined>
  goalEdit(ref: { id: string; revision: number }, objective: string): Promise<CodingGoalView | undefined>
  goalPause(ref: { id: string; revision: number }): Promise<CodingGoalView | undefined>
  goalResume(ref: { id: string; revision: number }): Promise<CodingGoalView | undefined>
  goalClear(ref: { id: string; revision: number }): Promise<{ id: string; revision: number } | undefined>
  setPlanMode(active: boolean): Promise<boolean>
  /** 编辑/删除/插话一条运行中排队的用户消息；返回 DSH updateQueue 的错误码或 accepted。 */
  updateQueue(itemId: string, action: CodingQueueAction): Promise<{ accepted: true } | { code: 'session/queue-item-not-found' | 'session/steer-unavailable' | 'session/update-queue-failed' }>
  forkSession(sourceMessageId: string): Promise<string | undefined>
  feedback(request: CodingFeedbackRequest): Promise<CodingFeedbackResult>
  createSession(name?: string, agentPreset?: string, reuseInitial?: boolean): Promise<string | undefined>
  switchSession(sessionId: string, agentPreset?: string): Promise<boolean>
  /** Typed variant used by the Coding action so an unavailable saved preset is not retried without it. */
  switchSessionDetailed(sessionId: string, agentPreset?: string): Promise<AgentPresetChangeResult>
  selectAgentPreset(agentPreset: string): Promise<AgentPresetChangeResult>
  renameSession(sessionId: string, name: string): Promise<boolean>
  removeSession(sessionId: string): Promise<boolean>
  listFiles(path?: string): Promise<readonly FileEntryView[]>
  readFile(path: string): Promise<{ path: string; text: string; truncated: boolean } | undefined>
  previewRevert(): Promise<CodingChangePreview>
  revertChanges(revision?: string): Promise<{ reverted: readonly string[]; conflicts: readonly string[]; code?: string }>
  compactContext(instructions?: string): Promise<boolean>
  compactContextOutcome(instructions?: string): Promise<CompactContextOutcome>
  terminalOpen(): Promise<{ id: string }>
  terminalInput(data: string): Promise<boolean>
  terminalResize(cols: number, rows: number): Promise<boolean>
  terminalClose(): Promise<boolean>
  gitStatus(): Promise<{ state: 'available' | 'not-repository' | 'unavailable' | 'failed'; status: string; diff: string; stagedDiff: string; untracked: readonly string[]; truncated: boolean; message?: string }>
  searchFiles(query: string, path?: string): Promise<{ matches: readonly string[]; truncated: boolean }>
  readCommandOutput(toolCallId: string): Promise<{ command: string; exitCode: number | null; stdout: string; stderr: string } | undefined>
  listModels(): Promise<readonly { providerId: string; modelId: string; name: string }[]>
  modelCatalog(): Promise<readonly import('@mcustudio/runtime-pi').ModelCatalogEntryView[]>
  providerStatus(): Promise<ProviderStatusReportView>
  setProviderApiKey(providerId: string, apiKey: string): Promise<boolean>
  clearProviderCredential(providerId: string): Promise<boolean>
  listCustomEndpoints(): readonly CustomEndpointView[]
  saveCustomEndpoint(input: SaveCustomEndpointInput): CustomEndpointView
  removeCustomEndpoint(id: string): readonly CustomEndpointView[]
  probeCustomEndpoint(baseUrl: string, apiKey?: string): Promise<import('@mcustudio/runtime-pi').CustomEndpointModelView[]>
  /** Host 权威的当前会话知识绑定；硬件页签必须以此为准。 */
  knowledgeBinding(): CodingKnowledgeBindingView | undefined
}

type CodingApprovalView = Omit<ProtocolApprovalView, 'runId'>
interface PendingApproval {
  toolCallId: string
  executable: string | null
  view: CodingApprovalView & { readonly toolCallId: string }
  build?: { readonly approval: BuildCommandApproval; readonly current: () => BuildCommandApproval | undefined }
  resolve(decision: ApprovalDecision): void
}

const APPROVAL_TIMEOUT_MS = 60_000
const CODING_CAPABILITIES_FILE = 'coding-capabilities.json'
/** Pi 会话元数据：知识调用摘要（完整回执在宿主历史目录）。 */
const PREFERENCES_MIGRATED_FILE = 'preferences-migrated.json'
const LEGACY_PERMISSION_FILE = 'permissions.json'
const GOAL_ROUND_LIMIT = 1000
type SessionEvent = Parameters<Parameters<HostSessionHandle['session']['subscribe']>[0]>[0]

/** 当前会话权限的来源，用于快照与排障（不是用户可配置项）。 */
type PermissionSource = 'env-ceiling' | 'session' | 'legacy' | 'default' | 'fallback'

/** Pi 会话 `desktop.model-selection` 自定义条目：v1 只有 effort，v2 带完整路由。 */
interface SessionModelSelection {
  providerId?: string
  modelId?: string
  api?: string
  baseUrl?: string
  reasoningEffort?: string
}

interface CodingSessionCapabilities {
  readonly goal: CodingGoalView | null
  readonly planMode: boolean
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function decodeGoal(value: unknown): CodingGoalView | null {
  const row = recordOf(value)
  if (row === undefined || typeof row['id'] !== 'string' || !Number.isSafeInteger(row['revision']) || (row['revision'] as number) < 1
    || typeof row['objective'] !== 'string' || !['active', 'paused', 'blocked', 'complete'].includes(String(row['phase']))
    || !Number.isSafeInteger(row['roundsStarted']) || !Number.isSafeInteger(row['maxGoalRounds'])
    || (row['maxGoalRounds'] as number) < 1 || typeof row['createdAt'] !== 'number' || typeof row['updatedAt'] !== 'number') return null
  const blocked = recordOf(row['blockedReason'])
  const blockedReason = row['phase'] === 'blocked' && typeof blocked?.['code'] === 'string' && typeof blocked['message'] === 'string'
    ? { code: blocked['code'], message: blocked['message'] } : undefined
  return {
    id: row['id'], revision: row['revision'] as number, objective: row['objective'], phase: row['phase'] as CodingGoalView['phase'],
    activation: 'disarmed', roundsStarted: row['roundsStarted'] as number, maxGoalRounds: row['maxGoalRounds'] as number,
    createdAt: row['createdAt'], updatedAt: row['updatedAt'], ...(blockedReason === undefined ? {} : { blockedReason }),
  }
}

function readCodingCapabilities(stateRoot: string): Map<string, CodingSessionCapabilities> {
  try {
    const raw = recordOf(JSON.parse(readFileSync(join(stateRoot, 'config', CODING_CAPABILITIES_FILE), 'utf8')))
    if (raw === undefined) return new Map()
    return new Map(Object.entries(raw).flatMap(([id, value]) => {
      const row = recordOf(value)
      if (row === undefined) return []
      // `permissionMode` from the workspace-writable file is intentionally ignored:
      // authorization lives in the user-level permission-grants.json written on a
      // setPermissionMode call from the trusted local DSH frame.
      return [[id, { goal: row['goal'] === null ? null : decodeGoal(row['goal']), planMode: row['planMode'] === true } as CodingSessionCapabilities]]
    }))
  } catch { return new Map() }
}

function idOf(toolCallId: string): string {
  return `coding-${toolCallId}`
}

function toolText(result: unknown): string {
  if (typeof result === 'string') return result
  if (typeof result !== 'object' || result === null) return String(result)
  const record = result as Record<string, unknown>
  const content = record['content']
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block === 'object' && block !== null && (block as { type?: unknown }).type === 'text') {
          return String((block as { text?: unknown }).text ?? '')
        }
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }
  return JSON.stringify(record).slice(0, 4096)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const SNAPSHOT_READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
const SNAPSHOT_CHUNK_BYTES = 64 * 1024

async function matchesFileSnapshot(absolute: string, expected: Buffer | null): Promise<boolean> {
  let current
  try { current = await lstat(absolute) }
  catch (error) { return expected === null && (error as NodeJS.ErrnoException).code === 'ENOENT' }
  if (expected === null || !current.isFile() || current.size !== expected.length) return false
  const file = await open(absolute, SNAPSHOT_READ_FLAGS)
  try {
    const before = await file.stat({ bigint: true })
    if (!before.isFile() || before.size !== BigInt(expected.length)) return false
    const chunk = Buffer.allocUnsafe(Math.min(SNAPSHOT_CHUNK_BYTES, expected.length))
    let position = 0
    while (position < expected.length) {
      const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, expected.length - position), position)
      if (bytesRead === 0 || !chunk.subarray(0, bytesRead).equals(expected.subarray(position, position + bytesRead))) return false
      position += bytesRead
    }
    const after = await lstat(absolute, { bigint: true })
    return after.isFile() && before.dev === after.dev && before.ino === after.ino && before.size === after.size
      && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs
  } finally {
    await file.close()
  }
}

function matchesFileSnapshotForWrite(absolute: string, expected: Buffer | null): boolean {
  const current = lstatSync(absolute, { throwIfNoEntry: false })
  if (expected === null) return current === undefined
  if (current?.isFile() !== true || current.size !== expected.length) return false
  const file = openSync(absolute, SNAPSHOT_READ_FLAGS)
  try {
    const before = fstatSync(file, { bigint: true })
    if (!before.isFile() || before.size !== BigInt(expected.length)) return false
    const chunk = Buffer.allocUnsafe(Math.min(SNAPSHOT_CHUNK_BYTES, expected.length))
    let position = 0
    while (position < expected.length) {
      const bytesRead = readSync(file, chunk, 0, Math.min(chunk.length, expected.length - position), position)
      if (bytesRead === 0 || !chunk.subarray(0, bytesRead).equals(expected.subarray(position, position + bytesRead))) return false
      position += bytesRead
    }
    const after = lstatSync(absolute, { bigint: true })
    return after.isFile() && before.dev === after.dev && before.ino === after.ino && before.size === after.size
      && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs
  } finally {
    closeSync(file)
  }
}

function atomicWriteFile(absolute: string, content: Buffer): void {
  mkdirSync(dirname(absolute), { recursive: true })
  const temporary = `${absolute}.mcu-revert-${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, content)
    renameSync(temporary, absolute)
  } catch (error) {
    try {
      rmSync(temporary, { force: true })
    } catch {
      // 保留原始错误
    }
    throw error
  }
}

const GIT_SNAPSHOT_TIMEOUT_MS = 4_000
const GIT_SNAPSHOT_MAX_BUFFER = 512 * 1024
const GIT_SNAPSHOT_ENTRY_LIMIT = 20_000
const GIT_INDEX_MAX_BUFFER = 8 * 1024 * 1024
const GIT_INDEX_ENTRY_LIMIT = 100_000
const NULL_DEVICE = process.platform === 'win32' ? 'NUL' : '/dev/null'
/** 只读 Git 读取的固定配置：不执行仓库/用户配置里的程序（hook、pager、外部 diff、filter 由属性源另行隔离）。 */
const GIT_GLOBAL_ARGS = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'color.ui=false',
  '-c', `core.attributesFile=${NULL_DEVICE}`, '-c', 'core.pager=cat', '-c', 'diff.external=']
const GIT_SAFE_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  // Windows environment keys are case-insensitive but child_process resolves the
  // executable from `PATH`/`Path`; keep both spellings when the host env has one.
  PATH: process.env.PATH ?? process.env.Path ?? '',
  ...(process.env.Path === undefined ? {} : { Path: process.env.Path }),
  GIT_ATTR_NOSYSTEM: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: NULL_DEVICE, GIT_CONFIG_SYSTEM: NULL_DEVICE,
  GIT_EXTERNAL_DIFF: '', GIT_PAGER: 'cat', GIT_OPTIONAL_LOCKS: '0',
}
const GIT_EMPTY_TREE: Readonly<Record<string, string>> = {
  sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
  sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321',
}
/** `--attr-source` 指向空树：仓库内 `.gitattributes` 不再选择 clean/process filter。 */
async function gitAttributeSourceArgs(workspaceRoot: string): Promise<string[] | undefined> {
  try {
    const { stdout } = await execFileAsync('git', [...GIT_GLOBAL_ARGS, 'rev-parse', '--show-object-format'], {
      cwd: workspaceRoot, timeout: GIT_SNAPSHOT_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024, env: GIT_SAFE_ENV,
    })
    const emptyTree = GIT_EMPTY_TREE[stdout.trim()]
    return emptyTree === undefined ? undefined : ['--attr-source', emptyTree]
  } catch (error) {
    // Outside a Git repository, diff can report no-index usage errors before status reports the missing repository.
    if (/not a git repository/iu.test(gitSnapshotErrorText(error))) throw error
    return undefined
  }
}
/** `info/attributes` 无法通过配置或 `--attr-source` 关闭；含 filter 时拒绝自动扫描。 */
async function gitInfoAttributesUnsafe(workspaceRoot: string): Promise<boolean> {
  try {
    // `--git-path` 会解析 linked worktree 的公共目录；只看 `--git-dir`
    // 会漏掉 `<main>/.git/info/attributes`，而 Git 实际读取的是后者。
    const { stdout } = await execFileAsync('git', [...GIT_GLOBAL_ARGS, 'rev-parse', '--git-path', 'info/attributes'], {
      cwd: workspaceRoot, timeout: GIT_SNAPSHOT_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024, env: GIT_SAFE_ENV,
    })
    const file = isAbsolute(stdout.trim()) ? stdout.trim() : join(workspaceRoot, stdout.trim())
    return existsSync(file) && /(?:^|\s)filter\s*=/iu.test(readFileSync(file, 'utf8'))
  } catch { return false }
}

/** 合并 git 失败时的 stdout/stderr/message，用于区分非仓库、命令缺失和超时。 */
function gitSnapshotErrorText(error: unknown): string {
  const record = error as { stdout?: unknown; stderr?: unknown; message?: unknown }
  return [record.stdout, record.stderr, record.message].filter((value): value is string => typeof value === 'string').join('\n')
}

function gitSnapshotFailure(error: unknown, stage: 'repository' | 'status'): GitWorktreeSnapshot {
  const record = error as { code?: unknown; killed?: unknown }
  const output = gitSnapshotErrorText(error)
  if (record.code === 'ENOENT' || /not recognized|command not found|不是内部或外部命令/iu.test(output)) {
    return { state: 'unavailable', entries: new Map(), index: new Map(), truncated: false, indexTruncated: false, message: 'Git 不可用：未找到 git 命令。' }
  }
  if (/not a git repository/iu.test(output)) {
    return { state: 'not-repository', entries: new Map(), index: new Map(), truncated: false, indexTruncated: false, message: '工作区不是 Git 仓库，无法检测本轮改动。' }
  }
  if (record.killed === true || record.code === 'ETIMEDOUT' || /timed? ?out|timeout/iu.test(output)) {
    return { state: 'failed', entries: new Map(), index: new Map(), truncated: false, indexTruncated: false, message: `读取 Git 状态超时（${GIT_SNAPSHOT_TIMEOUT_MS} ms）。` }
  }
  return { state: 'failed', entries: new Map(), index: new Map(), truncated: false, indexTruncated: false,
    message: `无法读取 Git 状态${stage === 'repository' ? '（仓库根前缀）' : ''}。` }
}

/**
 * `status --porcelain=v1 -z` 的路径相对仓库根，不遵守 `status.relativePaths`；
 * 工作区是仓库子目录时按 `rev-parse --show-prefix` 剥掉前缀，统一成工作区相对路径。
 */
function parseGitStatusSnapshot(output: string, prefix: string, truncated: boolean,
  index: ReadonlyMap<string, string> = new Map(), indexTruncated = false): GitWorktreeSnapshot {
  const entries = new Map<string, string>()
  const names = new Map<string, string>()
  const records = output.split('\0')
  if (records.at(-1) === '') records.pop()
  else if (truncated) records.pop() // 输出在记录中间被截断，丢掉半条记录。
  const capped = truncated || records.length > GIT_SNAPSHOT_ENTRY_LIMIT
  for (const record of records.slice(0, GIT_SNAPSHOT_ENTRY_LIMIT)) {
    if (record.length < 4 || record[2] !== ' ') continue
    const raw = record.slice(3)
    if (raw === '' || raw.length > MAX_PATH_CHARS + prefix.length) continue
    if (prefix !== '' && !raw.startsWith(prefix)) continue
    const path = prefix === '' ? raw : raw.slice(prefix.length)
    if (path === '' || path.length > MAX_PATH_CHARS || internalChangePath(path)) continue
    const key = process.platform === 'win32' ? path.toLowerCase() : path
    entries.set(key, record.slice(0, 2))
    names.set(key, path)
  }
  return { state: 'available', entries, names, index, truncated: capped, indexTruncated }
}

/** `ls-files --stage -z` 的索引条目（mode:object:stage），用于识别暂存内容是否在本轮变化。 */
function parseGitIndexSnapshot(output: string, prefix: string, truncated: boolean): { entries: ReadonlyMap<string, string>; truncated: boolean } {
  const entries = new Map<string, string>()
  const records = output.split('\0')
  if (records.at(-1) === '') records.pop()
  else if (truncated) records.pop()
  const capped = truncated || records.length > GIT_INDEX_ENTRY_LIMIT
  for (const record of records.slice(0, GIT_INDEX_ENTRY_LIMIT)) {
    const tab = record.indexOf('\t')
    if (tab < 0) continue
    const meta = record.slice(0, tab).split(' ')
    const raw = record.slice(tab + 1)
    if (meta.length < 3 || raw === '' || raw.length > MAX_PATH_CHARS + prefix.length) continue
    if (prefix !== '' && !raw.startsWith(prefix)) continue
    const path = prefix === '' ? raw : raw.slice(prefix.length)
    if (path === '' || path.length > MAX_PATH_CHARS || internalChangePath(path)) continue
    entries.set(process.platform === 'win32' ? path.toLowerCase() : path, `${meta[0]}:${meta[1]}:${meta[2]}`)
  }
  return { entries, truncated: capped }
}

async function readGitWorktreeSnapshot(workspaceRoot: string): Promise<GitWorktreeSnapshot> {
  let prefix = ''
  try {
    const { stdout } = await execFileAsync('git', [...GIT_GLOBAL_ARGS, '-c', 'core.quotepath=false', 'rev-parse', '--show-prefix'], {
      cwd: workspaceRoot, timeout: GIT_SNAPSHOT_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024, env: GIT_SAFE_ENV,
    })
    prefix = stdout.trim()
    if (prefix !== '' && !prefix.endsWith('/')) prefix += '/'
  } catch (error) {
    return gitSnapshotFailure(error, 'repository')
  }
  if (await gitInfoAttributesUnsafe(workspaceRoot)) {
    return { state: 'failed', entries: new Map(), index: new Map(), truncated: false, indexTruncated: false,
      message: '仓库 .git/info/attributes 含 filter 驱动，已跳过自动 Git 扫描。' }
  }
  let attrArgs: string[] | undefined
  try { attrArgs = await gitAttributeSourceArgs(workspaceRoot) }
  catch (error) { return gitSnapshotFailure(error, 'repository') }
  if (attrArgs === undefined) {
    return { state: 'failed', entries: new Map(), index: new Map(), truncated: false, indexTruncated: false,
      message: '当前 Git 版本不支持安全属性隔离，已跳过自动 Git 扫描。' }
  }
  let head: string | undefined
  try {
    const { stdout } = await execFileAsync('git', [...GIT_GLOBAL_ARGS, ...attrArgs, 'rev-parse', 'HEAD'], {
      cwd: workspaceRoot, timeout: GIT_SNAPSHOT_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024, env: GIT_SAFE_ENV,
    })
    head = stdout.trim() || undefined
  } catch { /* 尚无提交（unborn HEAD）时没有可比较的提交基线。 */ }
  let statusOutput = ''
  let statusTruncated = false
  try {
    const { stdout } = await execFileAsync('git', [...GIT_GLOBAL_ARGS, ...attrArgs, 'status', '--porcelain=v1', '-z', '--no-renames', '--ignore-submodules=all', '-uall', '--', '.', ':(exclude).mcu-desktop/**'], {
      cwd: workspaceRoot, timeout: GIT_SNAPSHOT_TIMEOUT_MS, windowsHide: true, maxBuffer: GIT_SNAPSHOT_MAX_BUFFER, env: GIT_SAFE_ENV,
    })
    statusOutput = stdout
  } catch (error) {
    const record = error as { code?: unknown; stdout?: unknown }
    if (record.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      statusOutput = typeof record.stdout === 'string' ? record.stdout : ''
      statusTruncated = true
    } else {
      return gitSnapshotFailure(error, 'status')
    }
  }
  let index: ReadonlyMap<string, string> = new Map()
  let indexTruncated = false
  try {
    const { stdout } = await execFileAsync('git', [...GIT_GLOBAL_ARGS, ...attrArgs, 'ls-files', '--stage', '--full-name', '-z', '--', '.', ':(exclude).mcu-desktop/**'], {
      cwd: workspaceRoot, timeout: GIT_SNAPSHOT_TIMEOUT_MS, windowsHide: true, maxBuffer: GIT_INDEX_MAX_BUFFER, env: GIT_SAFE_ENV,
    })
    const parsed = parseGitIndexSnapshot(stdout, prefix, false)
    index = parsed.entries
    indexTruncated = parsed.truncated
  } catch {
    // 索引不可读时宁可标记不完整，也不把“未跟踪”或未知状态误判成暂存变化。
    indexTruncated = true
  }
  return { ...parseGitStatusSnapshot(statusOutput, prefix, statusTruncated, index, indexTruncated), prefix,
    ...(head === undefined ? {} : { head }) }
}

/** Read one committed blob as bytes without filters or text conversion. */
function readGitBlob(workspaceRoot: string, prefix: string | undefined, rev: string, path: string): Promise<Buffer | undefined> {
  const repoPath = `${prefix ?? ''}${path.replaceAll('\\', '/')}`
  return new Promise((resolvePromise, rejectPromise) => {
    execFile('git', [...GIT_GLOBAL_ARGS, 'cat-file', 'blob', `${rev}:${repoPath}`], {
      cwd: workspaceRoot, timeout: GIT_SNAPSHOT_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
      env: GIT_SAFE_ENV, encoding: 'buffer',
    }, (error, stdout) => {
      if (error === null) {
        resolvePromise(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout))
        return
      }
      if (/does not exist|not a valid object name|exists on disk, but not in/iu.test(gitSnapshotErrorText(error))) {
        resolvePromise(undefined)
        return
      }
      rejectPromise(error)
    })
  })
}

function gitScanOf(baseline: GitWorktreeSnapshot | undefined, current: GitWorktreeSnapshot): NonNullable<CodingChangePreview['scan']> {
  if (current.state !== 'available') {
    return { state: 'unavailable', message: current.message ?? '当前工作区无法读取 Git 状态。' }
  }
  if (baseline === undefined) return { state: 'incomplete', message: '本轮开始时的 Git 状态基线尚未捕获。' }
  if (baseline.state !== 'available') return { state: 'incomplete', message: baseline.message ?? '本轮开始时的 Git 状态基线不可用。' }
  if (baseline.truncated) return { state: 'incomplete', message: '本轮开始时的 Git 状态输出被截断，无法完整识别轮次开始前的改动。' }
  if (baseline.indexTruncated) return { state: 'incomplete', message: '本轮开始时的 Git 索引输出被截断，无法完整识别暂存变化。' }
  if (current.truncated) return { state: 'incomplete', message: '当前 Git 状态输出被截断，改动清单可能不完整。' }
  if (current.indexTruncated) return { state: 'incomplete', message: '当前 Git 索引输出被截断，无法完整识别暂存变化。' }
  // 首次提交场景基线没有 HEAD；用 null 统一表示 unborn，任何一侧变化都算提交。
  if ((baseline.head ?? null) !== (current.head ?? null)) {
    return { state: 'incomplete', message: '本轮期间创建了 Git 提交；撤回旧快照会与提交内容冲突，不能自动撤回。' }
  }
  return { state: 'complete' }
}

/** 服务自己的状态目录不属于用户改动，Git 清单里不展示。 */
function internalChangePath(path: string): boolean {
  const first = path.replaceAll('\\', '/').split('/')[0]?.toLowerCase()
  return first === '.mcu-desktop'
}

/** 一个只存在于 Coding 服务内的审批队列；不写 Proposal，不复用 task ApprovalService。 */
class CodingApprovalGate implements ApprovalGate {
  private readonly pending = new Map<string, PendingApproval>()
  private readonly approvedTickets = new Map<string, () => string | undefined>()
  private readonly rememberedBuilds = new Map<string, string>()
  /** 快照刷新回调：pending 集合变化时由服务通知 UI。 */
  onChange: (() => void) | undefined

  constructor(
    private readonly workspaceRoot: string,
    private readonly commandApproval: () => CommandApprovalPolicy = () => 'auto',
    private readonly buildApproval: (request: ApprovalRequest) => BuildCommandApproval | undefined = () => undefined,
  ) {}

  request(request: ApprovalRequest, signal?: AbortSignal, sessionMode: CodingPermissionMode = 'workspace-write'): Promise<ApprovalDecision> {
    if (signal?.aborted) return Promise.resolve({ status: 'aborted', reason: 'aborted before approval' })
    const remaining = request.expiresAt == null ? APPROVAL_TIMEOUT_MS : Date.parse(request.expiresAt) - Date.now()
    if (!Number.isFinite(remaining) || remaining <= 0) return Promise.resolve({ status: 'timeout', reason: 'approval expired' })
    if (request.toolName === 'exec_command' && request.executable !== null) {
      const requestedMode = request.sandboxMode ?? 'workspace-write'
      const staysInsideCurrentSandbox = permissionRank(requestedMode) <= permissionRank(sessionMode)
      // Full access is confirmed at mode selection. In workspace-write,
      // device writes still require confirmation even with auto approval.
      if (staysInsideCurrentSandbox
        && (sessionMode === 'danger-full-access' || (this.commandApproval() === 'auto'
          && !requiresDeviceApproval({ command: request.command ?? '', args: request.args, cwd: request.cwd }, this.workspaceRoot)))) {
        this.approvedTickets.set(request.toolCallId, () => request.executable ?? undefined)
        return Promise.resolve({ status: 'approved' })
      }
    }
    const currentBuild = () => this.commandApproval() === 'auto' ? this.buildApproval(request) : undefined
    const build = sessionMode === 'workspace-write' && request.sandboxMode === 'danger-full-access' ? currentBuild() : undefined
    if (build !== undefined) {
      if (this.rememberedBuilds.get(build.key) === build.revision) {
        this.approvedTickets.set(request.toolCallId, () => this.buildStillMatches(build, currentBuild) ? request.executable ?? undefined : undefined)
        return Promise.resolve({ status: 'approved' })
      }
      this.rememberedBuilds.delete(build.key)
    }
    return new Promise<ApprovalDecision>((resolve) => {
      const id = idOf(request.toolCallId)
      const abort = () => finish({ status: 'aborted', reason: 'aborted' })
      const finish = (decision: ApprovalDecision) => {
        if (!this.pending.has(id)) return
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        this.pending.delete(id)
        this.onChange?.()
        resolve(decision)
      }
      const timer = setTimeout(() => finish({ status: 'timeout', reason: 'approval timed out' }), Math.min(remaining, APPROVAL_TIMEOUT_MS))
      const entry: PendingApproval = {
        toolCallId: request.toolCallId,
        executable: request.executable,
        ...(build === undefined ? {} : { build: { approval: build, current: currentBuild } }),
        view: {
          id,
          toolCallId: request.toolCallId,
          proposalId: id,
          toolName: request.toolName,
          diff: request.diff,
          diffHash: request.diffHash,
          paths: [...request.paths],
          command: request.command,
          args: [...request.args],
          executable: request.executable,
          ...(request.cwd === undefined || request.cwd === null ? {} : { cwd: request.cwd }),
          ...(request.sandboxMode === undefined ? {} : { sandboxMode: request.sandboxMode }),
          ...(request.justification === undefined ? {} : { justification: request.justification }),
          ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
          ...(request.background === true ? { background: true } : {}),
          ...(build === undefined ? {} : { canRememberBuild: true }),
          external: request.external === undefined || request.external === null
            ? null
            : { server: request.external.server, tool: request.external.tool, arguments: request.external.arguments },
          expiresAt: request.expiresAt ?? new Date(Date.now() + APPROVAL_TIMEOUT_MS).toISOString(),
          requestedAt: new Date().toISOString(),
        },
        resolve: finish,
      }
      this.pending.set(id, entry)
      signal?.addEventListener('abort', abort, { once: true })
      this.onChange?.()
    })
  }

  private buildStillMatches(approval: BuildCommandApproval, currentBuild: () => BuildCommandApproval | undefined): boolean {
    const current = currentBuild()
    return current?.key === approval.key && current.revision === approval.revision
  }

  decide(approvalId: string, decision: CodingApprovalDecision): boolean {
    const entry = this.pending.get(approvalId)
    if (entry === undefined) return false
    if (Date.parse(entry.view.expiresAt) <= Date.now()) {
      entry.resolve({ status: 'timeout', reason: 'approval expired' })
      return false
    }
    if (decision === 'approved-build') {
      const build = entry.build
      if (build === undefined) return false
      if (!this.buildStillMatches(build.approval, build.current)) {
        entry.resolve({ status: 'denied', reason: '构建配置已变化，请重新申请授权' })
        return false
      }
      this.approvedTickets.set(entry.toolCallId, () => {
        if (!this.buildStillMatches(build.approval, build.current)) return undefined
        const oldest = this.rememberedBuilds.keys().next().value
        if (this.rememberedBuilds.size >= 32 && oldest !== undefined) this.rememberedBuilds.delete(oldest)
        this.rememberedBuilds.set(build.approval.key, build.approval.revision)
        return entry.executable ?? undefined
      })
    } else if (decision === 'approved' && entry.executable !== null) {
      this.approvedTickets.set(entry.toolCallId, () => entry.executable ?? undefined)
    }
    entry.resolve({ status: decision === 'denied' ? 'denied' : 'approved' })
    return true
  }

  ticketFor(toolCallId: string): string | undefined {
    const check = this.approvedTickets.get(toolCallId)
    this.approvedTickets.delete(toolCallId)
    return check?.()
  }

  clearBuildPermissions(): void {
    this.rememberedBuilds.clear()
  }

  closeSession(): void {
    this.cancelAll()
    this.clearBuildPermissions()
  }

  cancelAll(): void {
    for (const entry of this.pending.values()) {
      entry.resolve({ status: 'aborted', reason: 'cancelled' })
    }
    this.approvedTickets.clear()
    this.onChange?.()
  }

  views(): readonly CodingApprovalView[] {
    return [...this.pending.values()].map((entry) => entry.view)
  }
}

function trustedPathOf(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env.MCU_TRUSTED_PATH
  if (raw === undefined || raw.trim() === '') return undefined
  if (!isAbsolute(raw)) throw new Error('MCU_TRUSTED_PATH must be an absolute path')
  return raw
}

/** 工作区外只读根：允许作为 exec_command 参数传入已核验的 SDK/Pack/工具目录。 */
function readOnlyRootsOf(env: NodeJS.ProcessEnv): string[] {
  const raw = env.MCU_READ_ONLY_ROOTS
  if (raw === undefined || raw.trim() === '') return []
  return raw.split(delimiter).filter(value => value.trim() !== '').map(value => {
    if (!isAbsolute(value)) throw new Error('MCU_READ_ONLY_ROOTS entries must be absolute paths')
    return value
  })
}

const READ_ONLY_SUBAGENT_TOOL_NAMES = ['read_file', 'list_files', 'find_files', 'search_files'] as const

function subagentMaxConcurrent(env: NodeJS.ProcessEnv): 1 | 2 {
  const raw = env.MCU_CODING_SUBAGENTS_MAX_CONCURRENT?.trim()
  if (raw === undefined || raw === '') return 2
  if (raw === '1') return 1
  if (raw === '2') return 2
  throw new Error('MCU_CODING_SUBAGENTS_MAX_CONCURRENT must be 1 or 2')
}

function absoluteEnvPath(env: NodeJS.ProcessEnv, name: string): string | undefined {
  return optionalAbsolutePath(name, env[name])
}

/** 边界无法确认时按“在工作区内”处理，关闭可选能力而不是放行。 */
function pathInsideOrUnknown(root: string, candidate: string): boolean {
  try {
    return isPathInside(root, candidate)
  } catch {
    return true
  }
}

export function createCodingService(
  config: CodingWorkspaceConfig,
  env: NodeJS.ProcessEnv = process.env,
  deps: CodingServiceDeps = {},
): CodingService {
  if (!isAbsolute(config.workspaceRoot)) throw new Error('workspaceRoot must be an absolute path')
  const workspaceRoot = resolve(config.workspaceRoot)
  const configuredWorkspaceId = env.MCU_WORKSPACE_ID?.trim()
  const workspaceId = configuredWorkspaceId !== undefined && /^workspace-[\da-f]{64}$/u.test(configuredWorkspaceId)
    ? configuredWorkspaceId : workspaceIdForRoot(workspaceRoot)
  const stateRoot = resolveStateRoot(workspaceRoot, workspaceId, env)
  const agentDir = join(stateRoot, 'agent')
  const piAgentDir = absoluteEnvPath(env, 'MCU_PI_AGENT_DIR')
  const preferenceDir = absoluteEnvPath(env, 'MCU_PREFERENCE_DIR')
  const evidenceKeyDir = absoluteEnvPath(env, 'MCU_EVIDENCE_KEY_DIR') ?? preferenceDir
  const knowledgeStoreRoot = preferenceDir !== undefined && !pathInsideOrUnknown(workspaceRoot, preferenceDir)
    ? join(preferenceDir, 'knowledge') : undefined
  const templateStoreRoot = preferenceDir !== undefined && !pathInsideOrUnknown(workspaceRoot, preferenceDir)
    ? join(preferenceDir, 'project-templates') : undefined
  const openTemplateStore = (): TemplateStore | undefined =>
    templateStoreRoot === undefined ? undefined : new TemplateStore({ root: templateStoreRoot })
  const knowledgeReviewFile = env.MCU_KNOWLEDGE_REVIEWS?.trim() || defaultKnowledgeReviewFile()
  const templateReviewFile = generatorReviewFile(env, knowledgeReviewFile)
  const openKnowledgeStore = (): KnowledgeSkillStore | undefined =>
    knowledgeStoreRoot === undefined ? undefined : new KnowledgeSkillStore({ root: knowledgeStoreRoot })
  const sessionKnowledge = new SessionKnowledgeRuntime(stateRoot)
  const discardSessionKnowledge = (id: string, store = openKnowledgeStore()): void => {
    const file = sessionFileFor(agentDir, id)
    rmSync(file, { force: true })
    sessionKnowledge.removeStored(id, file, store)
  }
  const globalPromptDir = join(piAgentDir ?? defaultAgentDir(), 'prompts')
  const projectPromptDir = join(workspaceRoot, '.pi', 'prompts')
  const embeddedSkillsRoot = absoluteEnvPath(env, 'MCU_EMBEDDED_SKILLS_ROOT')
    ?? resolve(import.meta.dirname, '../resources/embeddedskills')
  const vendorSkillsRoot = absoluteEnvPath(env, 'MCU_VENDOR_SKILLS_ROOT')
    ?? resolve(import.meta.dirname, '../resources/vendor-skills')
  const externalReadOnlyRoots = readOnlyRootsOf(env)
  let embeddedPython: Promise<string | undefined> | undefined
  let sessionIndexError: SessionIndexError | undefined
  let initialSessions: CodingSessionIndexRow[] = []
  try {
    initialSessions = readCodingSessionEntries(stateRoot, config.sessionId)
  } catch (error) {
    if (!(error instanceof SessionIndexError)) throw error
    sessionIndexError = error
  }
  let initialSession: CodingSessionIndexRow | undefined
  if (sessionIndexError === undefined && config.createInitialSession === true
    && !initialSessions.some(entry => entry.id === config.sessionId)) {
    try {
      initialSession = prepareCodingStartupSession(stateRoot, config.sessionId)
      initialSessions.push(initialSession)
    } catch (error) {
      if (!(error instanceof SessionIndexError)) throw error
      sessionIndexError = error
    }
  }
  /** Host-prepared blank for this start; only this row may be reused without a target. */
  const startupBlankId = sessionIndexError === undefined && (initialSession?.blank === true || !codingSessionIndexExists(stateRoot)
    && initialSessions.length === 1 && initialSessions[0]?.id === config.sessionId && initialSessions[0].blank === true)
    && !existsSync(sessionFileFor(agentDir, config.sessionId)) ? config.sessionId : undefined
  let startupBlankClaimed = false
  const sessions = new Map<string, CodingSessionIndexRow>(initialSessions.map((entry) => [entry.id, entry]))
  const runtime = new SessionRuntime(agentDir, sessions.has(config.sessionId) ? config.sessionId : (initialSessions[0]?.id ?? config.sessionId))
  /**
   * Resolve the preset committed for a session. Legacy rows without a value
   * use MCU; an unknown or malformed saved value must fail instead of silently
   * composing a different mode.
   */
  const savedPresetProblem = (entry: CodingSessionIndexRow | undefined): string | undefined => {
    if (entry === undefined) return 'The saved Agent preset is unavailable.'
    if (Object.hasOwn(entry, 'agentPresetRaw')) return 'The saved Agent preset id is invalid.'
    if (entry.agentPresetBroken !== undefined) return entry.agentPresetBroken
    const resolved = resolveSavedAgentPreset(entry.agentPreset)
    return resolved.ok ? undefined : resolved.message
  }
  const presetFor = (sessionId: string): AgentPresetDefinition => {
    const entry = sessions.get(sessionId)
    const problem = savedPresetProblem(entry)
    if (problem !== undefined) throw new Error(problem)
    const resolved = resolveSavedAgentPreset(entry?.agentPreset)
    if (!resolved.ok) throw new Error(resolved.message)
    return resolved.preset
  }
  const currentPreset = (): AgentPresetDefinition => presetFor(runtime.id)
  /** New-session default from user preferences; invalid or missing falls back to mcu. */
  const preferredDefaultPreset = (): AgentPresetDefinition => {
    const preferred = readHostPreferences(workspaceRoot, env).defaultAgentPreset
    const id = isAgentPresetId(preferred) ? preferred : DEFAULT_AGENT_PRESET
    const resolved = resolveRequestedAgentPreset(id)
    if (resolved.ok) return resolved.preset
    const fallback = resolveRequestedAgentPreset(DEFAULT_AGENT_PRESET)
    if (!fallback.ok) throw new Error(fallback.message)
    return fallback.preset
  }
  const sessionCapabilities = readCodingCapabilities(stateRoot)
  let goal = sessionCapabilities.get(runtime.id)?.goal ?? null
  let planMode = sessionCapabilities.get(runtime.id)?.planMode ?? false
  const readOnlyLimit = env.MCU_SANDBOX_MODE === 'read-only'
  /** 旧工作区权限文件：只读兼容，不再写入（见 PREFERENCES_MIGRATED_FILE）。 */
  const legacyPermissionFile = join(stateRoot, 'config', LEGACY_PERMISSION_FILE)
  const preferencesMigratedFile = join(stateRoot, 'config', PREFERENCES_MIGRATED_FILE)
  let permissionMode: CodingPermissionMode = readOnlyLimit ? 'read-only' : 'workspace-write'
  let permissionSource: PermissionSource = readOnlyLimit ? 'env-ceiling' : 'fallback'
  let permissionNotice: string | undefined
  let legacyPermissionChecked = false
  /** 旧工作区文件只能向 read-only 收紧；即使没有用户目录也保留本次进程内继承。 */
  const legacyReadOnlySessions = new Set<string>()
  /** setPermissionMode 的进程内授权；只在 Host 内部调用，工作区文件无法写入。 */
  const grantedSessionPermissions = new Map<string, CodingPermissionMode>()
  const writeCapabilities = (): void => {
    const file = join(stateRoot, 'config', CODING_CAPABILITIES_FILE)
    mkdirSync(dirname(file), { recursive: true })
    const temporary = `${file}.tmp`
    writeFileSync(temporary, `${JSON.stringify(Object.fromEntries(sessionCapabilities), null, 2)}\n`, 'utf8')
    renameSync(temporary, file)
  }
  const persistCapabilities = (): void => {
    sessionCapabilities.set(runtime.id, { goal: goal === null ? null : { ...goal, activation: 'disarmed' }, planMode })
    writeCapabilities()
  }
  /** 权限只写工作区外的用户级授权文件，不进入工作区可伪造的能力文件。 */
  const recordSessionPermission = (mode: CodingPermissionMode): void => {
    grantedSessionPermissions.set(runtime.id, mode)
    writeSessionPermissionGrant(workspaceRoot, workspaceId, runtime.id, mode, env)
  }
  const loadCapabilities = (sessionId: string): void => {
    const current = sessionCapabilities.get(sessionId)
    goal = current?.goal ?? null
    planMode = current?.planMode ?? false
  }
  /**
   * 旧工作区权限文件只按「收紧方向可继承」解释一次：
   * `read-only` 落成当时已存在会话的会话级记录；`danger-full-access` 不继承并提示一次；
   * 结果写 `preferences-migrated.json` 标记，之后不再读取该文件。
   */
  const migrateLegacyPermission = (): void => {
    if (legacyPermissionChecked || readOnlyLimit) return
    legacyPermissionChecked = true
    if (existsSync(preferencesMigratedFile)) return
    let legacy: unknown
    try { legacy = recordOf(JSON.parse(readFileSync(legacyPermissionFile, 'utf8')))?.['mode'] } catch { return }
    if (!isPermissionMode(legacy)) return
    try {
      const inherited: string[] = []
      if (legacy === 'read-only') {
        for (const id of sessions.keys()) {
          legacyReadOnlySessions.add(id)
          try { writeSessionPermissionGrant(workspaceRoot, workspaceId, id, 'read-only', env) } catch { /* 进程内继承仍有效 */ }
          inherited.push(id)
        }
      } else if (legacy === 'danger-full-access') {
        permissionNotice = '旧的工作区完全权限没有被继承；如仍需要，请在新会话里重新启用。'
      }
      const marker = { version: 1, permission: { migratedAt: Date.now(), legacy, inheritedReadOnly: inherited } }
      mkdirSync(dirname(preferencesMigratedFile), { recursive: true })
      const temporary = `${preferencesMigratedFile}.tmp`
      writeFileSync(temporary, `${JSON.stringify(marker, null, 2)}\n`, 'utf8')
      renameSync(temporary, preferencesMigratedFile)
    } catch {
      // 迁移失败不阻塞会话；下次打开会话时重试（不写标记 = 未完成）。
      legacyPermissionChecked = false
    }
  }
  const applyPermission = (mode: CodingPermissionMode, source: PermissionSource): void => {
    permissionMode = mode
    permissionSource = source
  }
  /** 解析当前会话权限：env 上限 → 会话记录 → 旧工作区（仅收紧）→ 全局默认 → 兜底。 */
  const loadPermission = (sessionId: string): void => {
    if (readOnlyLimit) { applyPermission('read-only', 'env-ceiling'); return }
    migrateLegacyPermission()
    if (legacyReadOnlySessions.has(sessionId)) { applyPermission('read-only', 'session'); return }
    const granted = grantedSessionPermissions.get(sessionId)
    if (isPermissionMode(granted)) { applyPermission(granted, 'session'); return }
    const recorded = readSessionPermissionGrant(workspaceRoot, workspaceId, sessionId, env)
    if (isPermissionMode(recorded)) { applyPermission(recorded, 'session'); return }
    const fallback = readHostPreferences(workspaceRoot, env).defaultPermissionMode
    if (isPermissionMode(fallback)) { applyPermission(fallback, 'default'); return }
    applyPermission('workspace-write', 'fallback')
  }
  const listeners = new Set<(snapshot: HostSnapshot) => void>()
  const commandApproval = (): CommandApprovalPolicy => readHostPreferences(workspaceRoot, env).defaultCommandApproval ?? 'auto'
  const approvals = new CodingApprovalGate(workspaceRoot, commandApproval, request => permissionMode === 'workspace-write' ? buildCommandApproval(
    workspaceRoot, request, embeddedSkillsRoot, trustedPathOf(env) ?? env.PATH ?? process.env.PATH ?? '',
  ) : undefined)
  let mcp: McpManager | undefined
  let commandOutputs = createCommandOutputStore({ root: join(stateRoot, 'outputs'), sessionId: runtime.id })
  const turnChangesStore = new TurnChangesStore(stateRoot, turnChangesOwner(workspaceId, workspaceRoot))
  const execution = new CodingTurnRuntime((rev, path, prefix) => readGitBlob(workspaceRoot, prefix, rev, path), turnChangesStore)
  /** Windows 文件系统大小写不敏感：同一文件的不同输入大小写必须共用一份备份/冲突状态。 */
  const fileKey = (path: string): string => process.platform === 'win32' ? path.toLowerCase() : path
  /** 移动链 a→b→c 必须作为一个连通组检查和恢复；共享路径不能覆盖前一条关系。 */
  const moveGroups = (): readonly (readonly string[])[] => {
    const parent = new Map<string, string>()
    const find = (value: string): string => {
      const current = parent.get(value)
      if (current === undefined || current === value) return value
      const root = find(current)
      parent.set(value, root)
      return root
    }
    const union = (left: string, right: string): void => {
      const a = find(left)
      const b = find(right)
      if (a !== b) parent.set(a, b)
    }
    for (const pair of execution.movePairs) { parent.set(pair.from, parent.get(pair.from) ?? pair.from); parent.set(pair.to, parent.get(pair.to) ?? pair.to); union(pair.from, pair.to) }
    const groups = new Map<string, string[]>()
    for (const key of parent.keys()) {
      const root = find(key)
      groups.set(root, [...(groups.get(root) ?? []), key])
    }
    return [...groups.values()].filter(group => group.length > 1)
  }
  /** 当前内容是否仍等于上次文件工具写入后的快照；无法核对一律视为不等。 */
  const sameSnapshotContent = (before: Buffer | null | 'directory', expected: Buffer | null | undefined): boolean => {
    if (expected === undefined || before === 'directory') return false
    if (before === null || expected === null) return before === expected
    return before.equals(expected)
  }
  let binding: ModelBinding | undefined
  /** 绑定成功且已确认有凭据（供快照 configured 使用；单次装配后固定）。 */
  let bindingConfigured = false
  let terminal: CodingTerminalManager | undefined
  let enforcementSummary: { mode: 'read-only' | 'workspace-write' | 'danger-full-access'; level: 'acl' | 'acl-partial' | 'degraded' | 'unrestricted' | 'denied'; reasons: readonly string[] } = {
    mode: permissionMode,
    level: 'denied',
    reasons: ['会话尚未执行命令：隔离能力未探测'],
  }
  const resetEnforcementSummary = (): void => {
    enforcementSummary = { mode: permissionMode, level: 'denied', reasons: ['会话尚未执行命令：隔离能力未探测'] }
  }
  let eventStore: SemanticEventStore | undefined
  let modelConfig: ModelProviderConfig | undefined = config.model
  let status: SessionStatusView = { status: 'idle', mode: 'coding' }
  let started = false
  let disposed = false
  const attachmentsState = new CodingSessionAttachments()
  const projectSnapshot = createCodingSnapshotProjection()
  const supportsImages = () => runtime.handle?.session.model?.input.includes('image') === true
  let lastError: string | undefined
  let capabilitiesRefreshPending = false
  let compacting = false
  let refreshingResources = false
  /** A preset rebuild is in progress; do not publish the candidate before its index commit. */
  let presetChanging = false
  const questions = new CodingQuestions(rows => { runtime.handle?.appendMetadata(QUESTION_METADATA, rows) }, question => {
    if (question.status === 'cancelled') {
      if (goal?.activation === 'armed') { goal = { ...goal, activation: 'disarmed' }; persistCapabilities() }
      void runtime.handle?.session.abort()
    }
    notify()
  })
  const queue = new CodingSubmissionQueue(stateRoot)
  let sessionNetlist: { sessionId: string; draft: SessionNetlist } | undefined
  /** 本轮读取过的工程板卡；轮内固定，确认卡保存后由 boardBindingSaved 刷新。 */
  let boardTurn: { id: string; board: ProjectBoard } | undefined
  const activeNetlist = () => sessionNetlist?.sessionId === runtime.id && !disposed ? sessionNetlist.draft : undefined
  // 提供方设置：一个按需创建、与会话 binding 分离的 ModelRuntime，读 Pi 原生 auth/models 文件。
  const providerPaths: ProviderPaths = defaultProviderPaths(piAgentDir)
  let providerRuntime: Promise<ModelRuntime> | undefined
  const getProviderRuntime = () => (providerRuntime ??= (deps.createProviderRuntime ?? createProviderRuntime)(providerPaths))

  /** 读取当前打开会话的模型选择记录；`session` 为空时返回 undefined。 */
  const selectionOf = (handle: HostSessionHandle | undefined): SessionModelSelection | undefined => {
    const raw = handle?.readMetadata('desktop.model-selection').at(-1)
    const record = recordOf(raw)
    if (record === undefined) return undefined
    const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() !== '' ? value : undefined
    return {
      ...(text(record['providerId']) === undefined ? {} : { providerId: text(record['providerId'])! }),
      ...(text(record['modelId']) === undefined ? {} : { modelId: text(record['modelId'])! }),
      ...(text(record['api']) === undefined ? {} : { api: text(record['api'])! }),
      ...(text(record['baseUrl']) === undefined ? {} : { baseUrl: text(record['baseUrl'])! }),
      ...(text(record['reasoningEffort']) === undefined ? {} : { reasoningEffort: text(record['reasoningEffort'])! }),
    }
  }
  /** 直接读 Pi 会话 JSONL 的最后一条 `desktop.model-selection`（切换会话时 handle 尚未创建）。 */
  const readSessionModelSelection = (file: string): SessionModelSelection | undefined => {
    if (!existsSync(file)) return undefined
    try {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/u)
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index]?.trim()
        if (line === undefined || line === '') continue
        const entry = recordOf(JSON.parse(line))
        if (entry?.['type'] !== 'custom' || entry['customType'] !== 'desktop.model-selection') continue
        return recordOf(entry['data']) as SessionModelSelection | undefined
      }
    } catch {
      // 损坏或缺字段的旧记录视同没有模型选择，由上层回落到全局默认。
    }
    return undefined
  }
  /** 把一条选择记录收敛为可直接装配的模型配置；旧 v1 只有 effort 时返回 undefined。 */
  const configOfSelection = (selection: SessionModelSelection | undefined): ModelProviderConfig | undefined => {
    if (selection?.providerId === undefined || selection.modelId === undefined) return undefined
    return {
      providerId: selection.providerId,
      modelId: selection.modelId,
      api: selection.api ?? 'openai-completions',
      ...(selection.baseUrl === undefined ? {} : { baseUrl: selection.baseUrl }),
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
    }
  }
  const sameModelRoute = (left: ModelProviderConfig, right: ModelProviderConfig): boolean =>
    left.providerId === right.providerId && left.modelId === right.modelId
    && (left.api ?? '') === (right.api ?? '') && (left.baseUrl ?? '') === (right.baseUrl ?? '')
  /** 显式选择（会话记录优先；会话没有记录时才采用全局默认）；仅返回当前模型真实支持的等级。 */
  const explicitReasoning = (handle: HostSessionHandle | undefined): string | undefined => {
    const levels = binding?.thinkingLevels ?? []
    if (levels.length === 0) return undefined
    const selection = selectionOf(handle)
    const sessionEffort = selection?.reasoningEffort
    if (sessionEffort !== undefined && levels.includes(sessionEffort)) return sessionEffort
    // 会话已有记录但没有 effort（v1 `{}` 或 v2 的 Default）：这是显式选择模型默认，不再看全局 effort。
    if (selection !== undefined) return undefined
    const global = readHostPreferences(workspaceRoot, env).defaultModelSelection
    if (global !== undefined && modelConfig !== undefined
      && global.providerId === modelConfig.providerId && global.modelId === modelConfig.modelId
      && global.reasoningEffort !== undefined && levels.includes(global.reasoningEffort)) return global.reasoningEffort
    return undefined
  }
  /** 实际应用到 Pi 的思考等级：显式选择 → 模型目录 defaultEffort → off。 */
  const resolvedReasoning = (handle: HostSessionHandle | undefined): string => {
    const explicit = explicitReasoning(handle)
    if (explicit !== undefined) return explicit
    const levels = binding?.thinkingLevels ?? []
    return binding?.defaultEffort !== undefined && levels.includes(binding.defaultEffort) ? binding.defaultEffort : 'off'
  }

  const snapshot = (): HostSnapshot => {
    const contextUsage = runtime.handle?.contextUsage()
    const modelApi = modelConfig?.api ?? binding?.model.api
    const activeEntry = sessions.get(runtime.id)
    const activePresetProblem = savedPresetProblem(activeEntry)
    const runState = execution.run?.state === 'running'
      ? 'running'
      : execution.run?.state === 'cancelled'
        ? 'cancelled'
        : execution.run?.state === 'failed'
          ? 'failed'
          : 'idle'
    const turnChanges = execution.changes(runtime.id)
    const turnChangesMarkerFailed = turnChanges?.markerFailedTurnId
    const { messages, journal, changeRecords } = projectSnapshot([
      execution.history, execution.streamingMessage, runState === 'running', execution.liveToolCalls.values(), attachmentsState.messages, execution.modelRetries, supportsImages(),
    ], {
      ...(runState === 'running' && execution.run?.turnId !== undefined ? { activeTurnId: execution.run.turnId } : {}),
      ...(runState === 'running' && execution.activeTurnKey !== undefined ? { activeMessageTurnId: execution.activeTurnKey } : {}),
      ...(turnChanges === undefined ? {} : { changesByTurnId: turnChanges.changedTurns, changesRevision: turnChanges.revision }),
    })
    turnChanges?.noteSequences(changeRecords, true)
    const todos = runtime.handle === undefined ? undefined : latestStoredTodos(runtime.handle.readMetadata('desktop.todos'))
    const agentStatus = formatAgentStatus({
      permission: permissionMode,
      planMode,
      changedFiles: [...execution.changedFiles],
      ...(goal == null ? {} : { goal: { objective: goal.objective, phase: goal.phase } }),
      ...(goal?.blockedReason === undefined ? {} : { unresolved: [goal.blockedReason.message] }),
      ...(todos === undefined ? {} : {
        todos: {
          completed: todos.filter(todo => todo.status === 'completed').length,
          inProgress: todos.filter(todo => todo.status === 'in_progress').length,
          pending: todos.filter(todo => todo.status === 'pending').length,
        },
      }),
    })
    const lastAssistant = [...messages].reverse().find(message => message.role === 'assistant' && message.state === 'complete')
    const messagesWithStatus = lastAssistant === undefined ? messages : messages.map(message => message.id === lastAssistant.id ? {
      ...message,
      contextInjections: [...(message.contextInjections ?? []), {
        id: `${message.id}:agent_status`,
        timestamp: message.timestamp,
        kind: 'runtime-context' as const,
        form: 'snapshot' as const,
        text: agentStatus,
      }],
    } : message)
    const { items: visibleQueue, recovery: visibleRecovery } = queue.view()
    const boardImport = activeNetlist()?.view
    return {
      connected: true,
      runState,
      enforcement: {
        mode: enforcementSummary.mode,
        level: enforcementSummary.level,
        reasons: [...enforcementSummary.reasons],
      },
      pending: approvals.views().map((view) => ({ ...view, runId: execution.run?.runId ?? config.runId })),
      changedFiles: [...execution.changedFiles],
      mcp: mcp?.health() ?? [],
      session: { ...status },
      recovery: { orphanRuns: [], unknownExecutions: [] },
      transcript: [...execution.transcript],
      coding: {
        workspaceRoot,
        workspaceId,
        sessionId: runtime.id,
        ...(boardImport === undefined ? {} : { boardImport }),
        ...(runState === 'running' && execution.run?.turnId !== undefined ? { activeTurnId: execution.run.turnId } : {}),
        ...(runState === 'running' && execution.activeTurnKey !== undefined ? { activeMessageTurnId: execution.activeTurnKey } : {}),
        // A settlement exists as soon as the model loop ends, but the Host still
        // records changes and refreshes model capabilities. Publish it with the
        // first idle view so observers cannot act on a half-finalized turn.
        ...(execution.run?.settlement === undefined || runState === 'running' ? {} : { settlement: execution.run.settlement }),
        ...(modelConfig === undefined
          ? {}
          : {
              model: {
                providerId: modelConfig.providerId,
                modelId: modelConfig.modelId,
                reasoningEfforts: binding?.thinkingLevels ?? [],
                ...(explicitReasoning(runtime.handle) === undefined ? {} : { reasoningEffort: explicitReasoning(runtime.handle)! }),
                ...(modelApi === undefined ? {} : { api: modelApi }),
                ...(modelConfig.baseUrl === undefined ? {} : { baseUrl: modelConfig.baseUrl }),
                displayName: binding?.config.metadataOverride?.name ?? modelConfig.displayName ?? binding?.model.name ?? modelConfig.modelId,
                configured: binding !== undefined && bindingConfigured,
              },
            }),
        permissionMode,
        permissionOptions: readOnlyLimit ? ['read-only'] : ['read-only', 'workspace-write', 'danger-full-access'],
        permissionSource,
        ...(permissionNotice === undefined ? {} : { permissionNotice }),
        ...(turnChangesMarkerFailed === undefined ? {} : { turnChangesMarkerFailed }),
        questions: questions.views(),
        submissionReceipts: true,
        toolCalls: execution.toolCalls.map((call) => ({ ...call })),
        messages: messagesWithStatus,
        journal,
        sessions: [...sessions.values()].map(({ agentPresetRaw: _raw, ...row }) => row),
        ...(activeEntry?.agentPreset === undefined ? {} : { agentPreset: activeEntry.agentPreset }),
        ...(activePresetProblem === undefined && activeEntry?.agentPreset === undefined
          ? { agentPreset: DEFAULT_AGENT_PRESET } : {}),
        agentPresets: agentPresetRoster(),
        agentPresetLocked: execution.history.length > 0 || execution.turnStarting || execution.turn !== undefined || execution.run?.state === 'running' || presetChanging || queue.submissions?.pending === true || queue.journalBroken,
        agentPresetReusable: startupBlankId !== undefined && !startupBlankClaimed && runtime.id === startupBlankId
          && runtime.handle !== undefined && status.status === 'ready'
          && execution.history.length === 0 && !execution.turnStarting && execution.turn === undefined && execution.run?.state !== 'running' && !compacting
          && !refreshingResources && !execution.finalizing() && !presetChanging && queue.submissions?.pending !== true
          && !queue.journalBroken
          && queue.durableQueue.size === 0 && activeEntry?.blank !== false && activePresetProblem === undefined,
        ...(activePresetProblem === undefined ? {} : { agentPresetBroken: activePresetProblem }),
        ...(sessionKnowledge.view === undefined ? {} : { knowledgeBinding: sessionKnowledge.view }),
        ...(contextUsage === undefined ? {} : { contextUsage: {
          ...contextUsage,
          percent: contextUsage.percent === null ? null : Math.min(100, Math.max(0, Math.round(contextUsage.percent))),
        } }),
        ...(compacting ? { compacting: true } : {}),
        goal,
        planMode,
        ...(todos === undefined ? {} : { todos }),
        ...(terminal?.view() === undefined ? {} : { terminal: terminal?.view() as CodingTerminalView }),
        ...(execution.streamingAssistant === '' ? {} : { streamingText: execution.streamingAssistant }),
        ...(visibleQueue.length === 0 && visibleRecovery === undefined ? {} : { queue: { items: visibleQueue.map(item => ({ ...item })), ...(visibleRecovery === undefined ? {} : { recovery: visibleRecovery }) } }),
      },
    }
  }

  const notify = (): void => {
    const current = snapshot()
    for (const listener of Array.from(listeners)) listener(current)
  }
  const reconcileSubmission = (entry: HostMessageEntry, handle: HostSessionHandle): void => {
    const identity = entry.submission
    const row = identity === undefined ? undefined : queue.submissions?.find(identity.requestId)
    if (row === undefined || queue.submissions === undefined || identity?.sessionId !== runtime.id || row.token !== identity.token || row.state === 'consumed') return
    saveSubmissionAttachment(row, entry, handle)
    queue.submissions.reconcile(row, entry)
    queue.dispatched.delete(row.requestId)
    queue.durableSteering.delete(row.requestId)
    queue.submissionRecovery = queue.submissions.recovery()
  }
  const saveSubmissionAttachment = (row: NonNullable<ReturnType<CodingSubmissions['find']>>, entry: HostMessageEntry, handle: HostSessionHandle): void => {
    if (attachmentsState.messages.has(entry.id)) return
    let display: CodingPromptAttachments | undefined
    try { display = queue.submissions?.payload(row)?.attachment?.display } catch { /* Pi retains any embedded bytes. */ }
    if (display !== undefined) {
      handle.appendMetadata(ATTACHMENT_METADATA, { messageId: entry.id, display })
      attachmentsState.remember(entry.id, display)
    }
  }
  const updateSessionSummary = () => {
    const entry = sessions.get(runtime.id)
    if (entry === undefined) return
    const createdAt = entry.createdAt ?? Date.now()
    const updatedAt = execution.history.reduce((latest, row) => Math.max(latest,
      'timestamp' in row.message && typeof row.message.timestamp === 'number' ? row.message.timestamp : 0), entry.updatedAt ?? createdAt)
    const blank = execution.history.length === 0
    if (entry.createdAt === createdAt && entry.updatedAt === updatedAt && entry.blank === blank) return
    sessions.set(entry.id, { ...entry, createdAt, updatedAt, blank })
    try {
      persistCodingSessions(stateRoot, [...sessions.values()])
    } catch (error) {
      // The index is a convenience cache; a locked file must not take down the Host.
      console.error('[coding] session index update failed', error)
    }
  }
  approvals.onChange = notify
  /**
   * 计算无会话级路由时的默认模型：env 显式覆盖 → `config.model`（测试/兼容入口）
   * → 全局 `defaultModelSelection` → 旧工作区 `model.json` → Pi 目录自动挑选。
   * 旧 model.json 只在全局默认缺失时作为兼容路由，不读取其中的 reasoningEffort。
   */
  const resolveDefaultRoute = async (): Promise<ModelProviderConfig | undefined> => {
    const envConfig = readModelConfig(env)
    if (envConfig !== undefined) return envConfig
    if (config.model !== undefined) return config.model
    const global = readHostPreferences(workspaceRoot, env).defaultModelSelection
    if (global !== undefined) return configOfSelection(global)
    const persisted = readPersistedModel(stateRoot)
    if (persisted !== undefined) return persisted
    const picked = await resolveDefaultModel(await getProviderRuntime()).catch(() => undefined)
    return picked === undefined ? undefined : { ...picked, api: picked.api ?? 'openai-completions' }
  }
  const currentModelOverrides = () => {
    const preferences = readHostPreferences(workspaceRoot, env).uiModels
    const byRoute = new Map<string, ModelMetadataOverride>()
    for (const row of [...(preferences?.contextOverrides ?? []), ...(preferences?.overrides ?? [])]) {
      const { providerId, modelId, ...metadata } = row
      byRoute.set(`${providerId}\u0000${modelId}`, metadata)
    }
    return (providerId: string, modelId: string) => byRoute.get(`${providerId}\u0000${modelId}`)
  }
  const configuredCatalog = async () => listModelCatalog(await getProviderRuntime(), currentModelOverrides())
  const refreshModelMetadata = (): void => {
    const handle = runtime.handle
    const current = binding
    if (disposed || status.status !== 'ready' || handle === undefined || current === undefined
      || refreshingResources || compacting || execution.turnStarting || execution.turn !== undefined || execution.finalizing() || execution.run?.state === 'running') return
    const override = currentModelOverrides()(current.config.providerId, current.config.modelId)
    if (JSON.stringify(current.config.metadataOverride) === JSON.stringify(override)) return
    const next = reconfigureModelMetadata(current, override)
    if (!handle.updateModelMetadata(next.model)) return
    binding = next
    handle.session.setThinkingLevel(resolvedReasoning(handle) as Parameters<HostSessionHandle['session']['setThinkingLevel']>[0])
    notify()
  }
  const disposeModelBinding = (): void => {
    binding?.dispose()
    binding = undefined
  }
  /** 装配模型 binding；无凭据时回退到目录里已配置凭据的模型，仍失败才保留未配置原因。 */
  const bindModel = async (next: ModelProviderConfig, allowFallback = true): Promise<boolean> => {
    disposeModelBinding()
    bindingConfigured = false
    modelConfig = next
    const override = currentModelOverrides()(next.providerId, next.modelId)
    const effective = override === undefined ? next : { ...next, metadataOverride: override }
    const created = await (deps.createModel ?? (model => createModelBinding(model,
      piAgentDir === undefined ? {} : { agentDir: piAgentDir })))(effective)
    // OpenCode/OpenRouter 的免费模型按模型名以 -free / :free 结尾，通常不要求本地凭据。
    const freeModel = /(?:^|[-:])free$/iu.test(next.modelId)
    const hasCredential = freeModel || next.apiKey !== undefined
      || config.model !== undefined
      || (env.MCU_MODEL_API_KEY?.trim() ?? '') !== ''
      || created.runtime.getProviderAuthStatus(next.providerId).configured
      || (await created.runtime.listCredentials().catch(() => [])).some((row) => row.providerId === next.providerId)
    if (!hasCredential) {
      created.dispose()
      // 全局默认或旧 model.json 可能来自已退出登录的提供方：不能让失效路由挡住已配置目录。
      if (allowFallback) {
        const fallback = await resolveDefaultModel(await getProviderRuntime()).catch(() => undefined)
        if (fallback !== undefined) {
          const candidate = { ...fallback, api: fallback.api ?? 'openai-completions' }
          if (!sameModelRoute(next, candidate)) return bindModel(candidate, false)
        }
      }
      return false
    }
    binding = created
    bindingConfigured = true
    return true
  }
  terminal = new CodingTerminalManager(workspaceRoot, notify)

  const descriptor = (mode: CodingPermissionMode): ApprovalDescriptor => ({
    describe(input: unknown, toolName: string, toolCallId: string): ApprovalRequest {
      const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
      const externalTool = mcp?.tools.find(entry => entry.name === toolName)
      if (externalTool !== undefined) {
        const inputHash = createHash('sha256').update(JSON.stringify(input)).digest('hex')
        return {
          toolCallId,
          toolName,
          inputHash,
          proposalId: null,
          diff: '',
          diffHash: inputHash,
          paths: [],
          command: null,
          args: [],
          executable: null,
          expiresAt: new Date(Date.now() + APPROVAL_TIMEOUT_MS).toISOString(),
          evidenceRef: `mcp:${externalTool.serverId}/${externalTool.tool}`,
          external: {
            kind: 'mcp',
            server: externalTool.serverId,
            tool: externalTool.tool,
            arguments: JSON.stringify(raw).slice(0, 2000),
          },
        }
      }
      if (toolName !== 'exec_command') throw new Error(`coding approval unsupported tool: ${toolName}`)
      const command = typeof raw['command'] === 'string' ? raw['command'] : ''
      const args = Array.isArray(raw['args']) ? raw['args'].filter((arg): arg is string => typeof arg === 'string') : []
      if (command === '') throw new Error('exec_command approval requires command')
      const access = codingCommandAccess(raw, mode)
      const trustedPath = trustedPathOf(env) ?? env.PATH ?? process.env.PATH ?? ''
      let executable = resolveExecutable(command, trustedPath) ?? null
      if (executable !== null && process.platform === 'win32' && !/\.(?:exe|com)$/i.test(executable)) {
        executable = resolveExecutable('cmd.exe', trustedPath) ?? executable
      }
      if (executable === null) throw new Error(`command not found in trusted PATH: ${command}. exec_command.command must be a single executable, with arguments in args; for example {"command":"python","args":["script.py"]}. Do not put a shell command line in command.`)
      const cwdRaw = typeof raw['cwd'] === 'string' && raw['cwd'] !== '' ? raw['cwd'] : null
      const cwd = cwdRaw === null ? null : workspacePath(workspaceRoot, cwdRaw)
      const inputHash = createHash('sha256').update(JSON.stringify(input)).digest('hex')
      const background = raw['run_in_background'] === true
      return {
        toolCallId,
        toolName,
        inputHash,
        proposalId: null,
        diff: '',
        diffHash: inputHash,
        paths: [],
        command,
        args,
        executable,
        ...access,
        timeoutMs: background ? BACKGROUND_COMMAND_TIMEOUT_MS : access.timeoutMs ?? 30_000,
        ...(background ? { background: true } : {}),
        ...(cwd === null ? {} : { cwd }),
        expiresAt: new Date(Date.now() + APPROVAL_TIMEOUT_MS).toISOString(),
        evidenceRef: 'coding:exec_command',
        external: null,
      }
    },
  })

  const eventText = (event: SessionEvent): void => {
    if (event.type === 'auto_retry_start') {
      const handle = runtime.handle
      queueMicrotask(() => {
        if (runtime.handle !== handle || handle === undefined) return
        execution.history = handle.messageHistory()
        execution.modelRetries = restoreModelRetries(eventStore?.read(runtime.id) ?? [])
        notify()
      })
      return
    }
    if (event.type === 'tool_execution_start') {
      const { toolCallId: id, toolName: name } = event
      const input = event.args ?? {}
      const args = toolViewArgs(name, input)
      const index = execution.toolCalls.findIndex((call) => call.id === id)
      const call = { id, name, status: 'running' as const, args }
      if (index === -1) execution.toolCalls.push(call)
      else execution.toolCalls[index] = call
      execution.liveToolCalls.set(id, call)
      execution.toolInputs.set(id, name === 'exec_command'
        ? { args: input, operation: classifyCommand(input, workspaceRoot).kind }
        : { args })
      notify()
      return
    }
    if (event.type === 'tool_execution_update') {
      const call = execution.liveToolCalls.get(event.toolCallId)
      if (call !== undefined) {
        call.args = toolViewArgs(call.name, event.args ?? call.args)
        Object.assign(call, toolResultFields(event.partialResult, false, false, event.toolCallId), { status: 'running' })
      }
      notify()
      return
    }
    if (event.type === 'tool_execution_end') {
      const call = execution.liveToolCalls.get(event.toolCallId)
      const fields = toolResultFields(event.result, event.isError, false, event.toolCallId)
      if (call !== undefined) Object.assign(call, fields)
      const input = execution.toolInputs.get(event.toolCallId) ?? { args: {} }
      const commandDetails = event.toolName === 'exec_command' ? recordOf(event.result.details) : undefined
      const stdout = commandDetails?.['stdout']
      const stderr = commandDetails?.['stderr']
      const evidence: ToolRunEvidence = {
        tool: event.toolName,
        ...input,
        status: fields.status,
        ...(fields.exitCode === undefined ? {} : { exitCode: fields.exitCode }),
        ...(typeof stdout === 'string' ? { stdout } : {}),
        ...(typeof stderr === 'string' ? { stderr } : {}),
      }
      execution.toolEvidence.push(evidence)
      if (isSourceEditTool(event.toolName)) execution.sourceChangedAfterBuild = true
      if (isSuccessfulBuild(evidence, workspaceRoot)) execution.sourceChangedAfterBuild = false
      execution.toolInputs.delete(event.toolCallId)
      notify()
      return
    }
    if (event.type === 'message_start' || event.type === 'message_update') {
      if (event.message.role !== 'assistant') return
      execution.streamingMessage = event.message
      if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
        execution.streamingAssistant += event.assistantMessageEvent.delta
      }
      notify()
      return
    }
    if (event.type === 'message_end') {
      const handle = runtime.handle
      if (handle === undefined) return
      const { message } = event
      // Pi emits message_end immediately before appending the entry to the active branch.
      queueMicrotask(() => {
        if (runtime.handle !== handle) return
        execution.history = handle.messageHistory()
        updateSessionSummary()
        if (message.role === 'user' && execution.run?.state === 'running') {
          const persisted = execution.history.at(-1)
          if (persisted?.message.role === 'user') {
            execution.run.messageTurnId = persisted.id
            execution.activeTurnKey = projectCodingMessages([persisted], undefined, false, [])[0]?.turnId
            try { reconcileSubmission(persisted, handle) }
            catch { status = { ...status, error: '无法保存提交回执；重试时将核对会话记录。' } }
            if (execution.run.attachmentDisplay !== undefined) {
              const display = execution.run.attachmentDisplay
              delete execution.run.attachmentDisplay
              attachmentsState.remember(persisted.id, display)
              try { handle.appendMetadata(ATTACHMENT_METADATA, { messageId: persisted.id, display }) }
              catch { status = { ...status, error: 'Attachment display metadata could not be saved' } }
            }
          }
        }
        if (message.role === 'toolResult') execution.liveToolCalls.delete(message.toolCallId)
        if (message.role === 'assistant') {
          const text = toolText(message)
          if (text !== '') execution.transcript = [...execution.transcript, { role: 'assistant', text }]
          execution.streamingMessage = undefined
          execution.streamingAssistant = ''
        }
        notify()
      })
      return
    }
    if (event.type === 'agent_start') {
      if (execution.run !== undefined) execution.run.state = 'running'
      notify()
      return
    }
    if (event.type === 'agent_settled') {
      if (goal?.activation === 'armed') { goal = { ...goal, activation: 'disarmed' }; persistCapabilities() }
      notify()
    }
    if (event.type === 'compaction_end') notify()
    if (event.type === 'queue_update') {
      // 重建期间的中间状态不对外发布；完成后由 updateQueue 一次性发布目标队列。
      if (queue.rebuildingQueue) return
      queue.sync(event.steering, event.followUp)
      notify()
    }
  }

  /** Keep a preset proof inside the Pi log so a lost index cannot silently change composition. */
  const recordAgentPreset = (handle: HostSessionHandle | undefined, preset: AgentPresetDefinition): void => {
    if (handle === undefined) return
    const saved = recordOf(handle.readMetadata(AGENT_PRESET_METADATA).at(-1))
    if (saved?.['id'] === preset.id) return
    try { handle.appendMetadata(AGENT_PRESET_METADATA, { id: preset.id }) }
    catch { /* The index stays authoritative; a later successful open retries the proof. */ }
  }

  /** Read-only binding projection; must work before a model binding exists. */
  const knowledgeBindingForDisplay = (preset: AgentPresetDefinition): CodingKnowledgeBindingView => {
    if (preset.capabilities.knowledge === 'none') return { status: 'unavailable', sessionId: runtime.id, skills: [] }
    if (runtime.id === startupBlankId && !startupBlankClaimed) {
      return { status: 'preview', sessionId: runtime.id, skills: [] }
    }
    try {
      return knowledgeBindingViewFromSnapshot(captureKnowledgeSnapshot(workspaceRoot), runtime.id)
    } catch (error) {
      return { status: 'unbound', sessionId: runtime.id, skills: [], problem: errorText(error) }
    }
  }

  type PreparedKnowledgeSession = { handle: HostSessionHandle; activate(): void; dispose(): void }
  type PendingKnowledge = { snapshot: KnowledgeSnapshot; leasedSkills: readonly KnowledgeSkillPin[]; problem: string | undefined }
  const open = async (presetOverride?: AgentPresetDefinition, pending?: PendingKnowledge): Promise<PreparedKnowledgeSession | undefined> => {
    let preparing = pending !== undefined
    if (!preparing) {
      resetEnforcementSummary()
      sessionKnowledge.view = undefined
    }
    const preset = presetOverride ?? presetFor(runtime.id)
    const knowledgeEnabled = preset.capabilities.knowledge !== 'none'
    const startupPreview = runtime.id === startupBlankId && !startupBlankClaimed
    if (binding === undefined) {
      sessionKnowledge.view = knowledgeBindingForDisplay(preset)
      return
    }
    if (!preparing) loadPermission(runtime.id)
    const executionMode = permissionMode
    const executionPlanMode = planMode
    const executionModelId = binding.model.id
    const canMutate = executionMode !== 'read-only' && !executionPlanMode
    const embeddedSkills = preset.capabilities.embeddedSkills
    const vendorSkills = preset.capabilities.vendorSkills
    const projectResourceGrants = deps.projectResourceGrants ?? (() => readProjectResourceGrants(workspaceRoot, env))
    const vendorSkillName = 'produce-mcu-knowledge'
    const vendorSkillPath = `.agents/skills/${vendorSkillName}/SKILL.md`
    const projectVendorSkill = vendorSkills && projectResourceGrants().some(grant => grant.path === vendorSkillPath)
    if (canMutate && embeddedSkills) embeddedPython ??= resolveEmbeddedPython({
      override: env.MCU_PYTHON, path: trustedPathOf(env) ?? env.PATH ?? process.env.PATH ?? '',
      workspace: workspaceRoot,
    })
    const python = canMutate && embeddedSkills ? await embeddedPython : undefined
    const toolConfig = embeddedSkills && preferenceDir !== undefined && !pathInsideOrUnknown(workspaceRoot, preferenceDir)
      ? join(preferenceDir, 'embeddedskills', 'tools.json') : undefined
    const knowledgeStore = knowledgeEnabled ? openKnowledgeStore() : undefined
    let knowledgePaths: string[] = []
    let knowledgeEntries: KnowledgeSkillEntry[] = []
    let knowledgeSnapshot: KnowledgeSnapshot | undefined
    let knowledgeProblem = pending?.problem
    if (knowledgeEnabled) {
      let snapshot = pending?.snapshot
      if (snapshot === undefined) {
        try {
          snapshot = captureKnowledgeSnapshot(workspaceRoot)
        } catch (error) {
          knowledgeProblem = errorText(error)
        }
      }
      if (snapshot !== undefined) {
        knowledgeSnapshot = snapshot
        if (knowledgeStore === undefined) {
          knowledgeProblem ??= 'knowledge store is unavailable'
        } else {
          const resolved = resolveKnowledgeSnapshot(pending === undefined ? snapshot : { ...snapshot, skills: pending.leasedSkills }, knowledgeStore)
          knowledgePaths = [...resolved.paths]
          knowledgeEntries = [...resolved.entries]
          if (resolved.problems.length > 0) knowledgeProblem = [...(knowledgeProblem === undefined ? [] : [knowledgeProblem]), ...resolved.problems].join('; ')
        }
      }
    }
    let nextKnowledgeBinding: CodingKnowledgeBindingView
    if (!knowledgeEnabled) {
      nextKnowledgeBinding = { status: 'unavailable', sessionId: runtime.id, skills: [] }
    } else if (startupPreview && !preparing) {
      nextKnowledgeBinding = { status: 'preview', sessionId: runtime.id, skills: [] }
    } else if (knowledgeSnapshot !== undefined) {
      nextKnowledgeBinding = knowledgeBindingViewFromSnapshot(knowledgeSnapshot, runtime.id, knowledgeProblem)
    } else {
      nextKnowledgeBinding = {
        status: 'unbound',
        sessionId: runtime.id,
        skills: [],
        ...(knowledgeProblem === undefined ? {} : { problem: knowledgeProblem }),
      }
    }
    if (!preparing) {
      sessionKnowledge.view = nextKnowledgeBinding
      sessionKnowledge.snapshot = knowledgeSnapshot
      sessionKnowledge.leaseProblem = undefined
      sessionKnowledge.clock = knowledgeSnapshot?.part === undefined || knowledgeSnapshot.packageName === undefined
        ? undefined
        : readProjectClockInputs(workspaceRoot, knowledgeSnapshot.part, knowledgeSnapshot.packageName)
    }
    const writeTools = new Set(['write_file', 'edit_file', 'move_file', 'delete_file', 'exec_command', 'update_goal', SESSION_PROJECT_TOOL])
    const allowsTool = (name: string): boolean => {
      if (!writeTools.has(name) && !name.startsWith('mcp__')) return true
      return !disposed && canMutate && !planMode && !queue.cancelling
        && permissionRank(permissionMode) >= permissionRank(executionMode)
    }
    const readManagedSkill = (skillFile: string, path: string) => {
      if (knowledgeStore === undefined) return undefined
      const managed = knowledgeEntries.find(entry => relative(join(knowledgeStore.directory(entry), 'SKILL.md'), skillFile) === '')
      if (managed === undefined) return undefined
      const entry = installedKnowledgePin(knowledgeStore, managed)
      return readVerifiedSkillText(knowledgeStore.directory(entry), knowledgeStore.manifest(entry), path)
    }
    const templateStoreForProject = openTemplateStore()
    const projectTemplatePin = readProjectTemplatePin(workspaceRoot)
    const projectTemplateEntry = (() => {
      if (templateStoreForProject === undefined || projectTemplatePin === undefined) return undefined
      try {
        const template = templateStoreForProject.get(projectTemplatePin.id, projectTemplatePin.version)
        return template?.contentFingerprint === projectTemplatePin.contentFingerprint ? template : undefined
      } catch {
        return undefined
      }
    })()
    const readProjectTemplateSkill = (name: string, path: string) => {
      if (projectTemplateEntry === undefined || projectTemplateEntry.skillName !== name) return undefined
      if (templateReviewFile !== undefined && reviewedForGenerator(readKnowledgeReviews(templateReviewFile), {
        skillId: projectTemplateEntry.templateId,
        version: projectTemplateEntry.version,
        contentFingerprint: projectTemplateEntry.contentFingerprint,
        generatorSha256: projectTemplateEntry.entry.sha256.replace(/^sha256:/u, ''),
      }) === undefined) throw new Error('此模板版本缺少受信的生成器审阅记录。')
      return readInstalledTemplateSkill(projectTemplateEntry, path)
    }
    let project: ReturnType<typeof sessionProjectTool> | undefined
    const readSessionSkill = (name: string, path: string) => {
      const selectedTemplate = runtime.handle === handle && !disposed ? project?.readTemplateSkill(name, path) : undefined
      if (selectedTemplate !== undefined) return selectedTemplate
      const installedTemplate = runtime.handle === handle && !disposed ? readProjectTemplateSkill(name, path) : undefined
      if (installedTemplate !== undefined) return installedTemplate
      if (knowledgeStore === undefined || runtime.handle !== handle || disposed) return undefined
      const selected = project?.selectedPin()
      const pin = selected?.skillId === name && /^references\/project\/.+\.md$/u.test(path) ? selected : undefined
      if (pin === undefined) return undefined
      const entry = installedKnowledgePin(knowledgeStore, pin)
      const directory = knowledgeStore.directory(entry)
      const manifest = knowledgeStore.manifest(entry)
      if (path !== manifest.entry) readVerifiedSkillText(directory, manifest, manifest.entry)
      return { ...readVerifiedSkillText(directory, manifest, path), filePath: join(directory, manifest.entry) }
    }
    const availableKnowledgePins = knowledgeSnapshot?.skills.filter(pin => knowledgeEntries.some(entry => sameKnowledgePin(pin, entry))) ?? []
    const queryKnowledgePins = availableKnowledgePins.filter(pin => knowledgeEntries.some(entry =>
      entry.querySha256 !== undefined && sameKnowledgePin(pin, entry)))
    const documentPins = availableKnowledgePins.length === 0 ? undefined : () => availableKnowledgePins
    let offeredGoal: Pick<CodingGoalView, 'id' | 'revision'> | null = null
    mkdirSync(dirname(runtime.file), { recursive: true })
    eventStore = eventStore ?? SemanticEventStore.open(join(stateRoot, 'events'))
    let preparedJobs: BackgroundJobManager | undefined
    const handle = await openHostSession({
      cwd: workspaceRoot,
      agentDir,
      resourceAgentDir: piAgentDir !== undefined ? piAgentDir
        : existsSync(defaultAgentDir()) ? defaultAgentDir() : agentDir,
      sessionFile: runtime.file,
      sessionId: runtime.id,
      runId: execution.run?.runId ?? config.runId,
      systemPrompt: buildCodingSystemPromptForPreset({
        preset: preset.promptVariant,
        mode: executionMode,
        planMode: executionPlanMode,
        subagents: env.MCU_CODING_SUBAGENTS === '1',
        knowledgeEnabled: preset.capabilities.knowledge !== 'none' && knowledgeEntries.length > 0,
      }),
      dynamicSuffix: [
        ...(knowledgeEntries.length === 0 || knowledgeSnapshot?.part === undefined || knowledgeSnapshot.packageName === undefined ? []
          : [
            `Knowledge binding target: device=${knowledgeSnapshot.part}; package=${knowledgeSnapshot.packageName}. This turn's target comes from \`mcustudio.json\` \`hardware\`.`,
            '`projectCreation` records the original selection. Before reporting current project settings, reread the live file or inspect the actual build target as appropriate.',
          ]),
        ...(knowledgeProblem === undefined ? [] : [
          'Some project knowledge is unavailable. If it affects the requested work, report the coverage gap and use verified project sources. Do not substitute another package version.',
        ]),
        ...(!embeddedSkills || projectTemplateEntry === undefined ? [] : [
          `Pinned project template Skill: ${projectTemplateEntry.skillName}@${projectTemplateEntry.version}. For firmware changes that depend on project layout, callbacks or build groups, use read_skill with name=${JSON.stringify(projectTemplateEntry.skillName)} before editing.`,
        ]),
        ...codingRuntimeContext(workspaceRoot, executionModelId, executionMode),
        ...(canMutate && embeddedSkills ? [python === undefined
          ? 'Embeddedskills Python 3.10+ was not found on startup. Use a matching native tool if available or report the missing interpreter and MCU_PYTHON override.'
          : `Embeddedskills Python executable: ${JSON.stringify(python)}. In exec_command use command "python" with the script path in args; do not put the absolute interpreter path in the command field.`] : []),
        ...(canMutate && toolConfig !== undefined && existsSync(toolConfig)
          ? [`Embeddedskills tool configuration: ${JSON.stringify(toolConfig)}. Pass it using --tool-config to workflow diagnose and keil_build.py. For other Skills, use their documented flags to pass verified tool paths.`] : []),
        ...(vendorSkills ? [
          projectVendorSkill
            ? `Use the authorized project Skill at ${vendorSkillPath}. If it is unavailable, report the project Skill problem and pause production until the maintainer restores the authorized file or approves the new digest.`
            : 'Use the bundled compatibility Skill for this workspace. Vendor registrations and tools stay in the workspace.',
        ] : []),
      ],
      contextSuffix: () => {
        // Bind reports to the goal this model request saw, including requests after a live resume.
        offeredGoal = goal?.phase === 'active' ? { id: goal.id, revision: goal.revision } : null
        const knowledgeGuidance = (): string | undefined => {
          if (knowledgeEntries.length === 0) return undefined
          const labels = (pins: readonly KnowledgeSkillPin[]) => pins.map(pin => `${pin.skillId}@${pin.version}`).join(', ')
          const sourcesOnly = availableKnowledgePins.filter(pin => !queryKnowledgePins.includes(pin))
          return [
            `Pinned knowledge skills: ${labels(availableKnowledgePins)}. Read the matching SKILL.md with read_skill.`,
            ...(queryKnowledgePins.length === 0 ? ['No pinned package provides a query script.'] : [
              `Query-enabled packages: ${labels(queryKnowledgePins)}.`,
              canMutate ? 'Use knowledge_query for these packages with the exact device and package from the knowledge binding target.'
                : 'knowledge_query is unavailable in this mode.',
            ]),
            ...(sourcesOnly.length === 0 ? [] : [`Sources-only packages: ${labels(sourcesOnly)}.`]),
            'Use find_files, search_files and read_file under knowledge://<skillId>/sdk and /manual for original evidence. Map sdk_path and line to a path under /sdk and a 1-based offset; map chunk_id to a .md file under /manual. Prefer these tools if a bundled Skill uses older source-tool names. Do not substitute another version by name.',
          ].join(' ')
        }
        const guidance = knowledgeGuidance()
        const turn = preset.id === 'mcu' ? execution.run?.turnId : undefined
        if (turn !== undefined && boardTurn?.id !== turn) boardTurn = { id: turn, board: readProjectBoard(workspaceRoot) }
        const boundBoard = boardTurn !== undefined && boardTurn.id === turn ? boardTurn.board : undefined
        const board = boundBoard === undefined ? undefined : boardContext(boundBoard)
        const netlist = preset.id === 'mcu' ? activeNetlist() : undefined
        return [
          ...(canMutate && executionMode === 'workspace-write' ? [commandApproval() === 'ask'
            ? 'Project commands require per-call user confirmation.'
            : 'Project commands normally run without per-call confirmation.'] : []),
          ...(guidance === undefined ? [] : [guidance]),
          ...(board === undefined ? [] : [board]),
          ...(netlist === undefined ? [] : [netlistContext(netlist, boundBoard?.status === 'ready' ? boundBoard.metadata.source.sha256 : undefined)]),
          ...(goal?.phase === 'active' ? [`The user's active goal is: ${goal.objective}. Keep this objective in mind.${allowsTool('update_goal') ? ' Use update_goal(status="complete") only when the requested work is complete, or status="blocked" with a reason when user input is required.' : ''}`] : []),
          ...(executionPlanMode ? ['Plan mode is active. Inspect and explain a concrete plan only. Do not modify files or execute project commands. Submit the plan with exit_plan_mode when ready.'] : []),
        ]
      },
      agentStatus: () => ({
        permission: executionMode,
        planMode: executionPlanMode,
        changedFiles: [...execution.changedFiles],
        ...(goal == null ? {} : { goal: { objective: goal.objective, phase: goal.phase } }),
        ...(goal?.blockedReason === undefined ? {} : { unresolved: [goal.blockedReason.message] }),
      }),
      codingContinuation: () => {
        if (disposed || queue.durableQueue.size > 0 || queue.submissionRecovery !== undefined || queue.recovery?.status === 'rebuilding' || (queue.recovery?.status === 'failed' && queue.recovery.acknowledgedAt === undefined)
          || !allowsTool('update_goal') || goal?.phase !== 'active' || goal.activation !== 'armed') return undefined
        if (goal.roundsStarted >= goal.maxGoalRounds) {
          goal = { ...goal, phase: 'blocked', activation: 'disarmed', revision: goal.revision + 1, updatedAt: Date.now(),
            blockedReason: { code: 'round-limit', message: '已达到目标自动推进轮次上限，请清除后重新设置目标。' } }
          persistCapabilities()
          notify()
          return undefined
        }
        goal = { ...goal, roundsStarted: goal.roundsStarted + 1, updatedAt: Date.now() }
        persistCapabilities()
        notify()
        return `Continue working towards the user's goal: ${goal.objective}. Check the actual work and verification results. Use update_goal to mark it complete or explain a blocker; do not stop at a progress summary.`
      },
      codingToolGuard: (name, args) => {
        if (name !== 'exec_command' || !isFlashCommand(args, workspaceRoot) || !hasBuildEntry(workspaceRoot)) return undefined
        return buildGateReason(execution.toolEvidence, execution.sourceChangedAfterBuild, workspaceRoot)
      },
      codingClaimGuard: finalText => {
        if (execution.claimGuardAttempts >= 2) return undefined
        const verdict = checkCodingClaims(finalText, execution.toolEvidence)
        if (!verdict.blocked) return undefined
        execution.claimGuardAttempts += 1
        if (execution.claimGuardAttempts >= 2) {
          status = { ...status, error: '最终回答包含缺少工具证据的成功声明；已要求模型重写。' }
          notify()
        }
        return verdict.correction
      },
      codingSettled: result => {
        if (execution.run?.turnId === undefined || execution.run.settlement !== undefined) return
        // Keep the run open until turnCompletion records changes and publishes
        // one stable turn/end + workspace/changes sequence.
        execution.run.settlement = { turnId: execution.run.turnId, ...result }
      },
      codingTurnId: () => execution.run?.turnId,
      skillCatalogBudget: env.MCU_CODING_SKILL_CATALOG_BUDGET !== '0',
      skillCarryover: env.MCU_CODING_SKILL_CARRYOVER !== '0',
      requestEvidenceV2: env.MCU_CODING_REQUEST_EVIDENCE_V2 !== '0',
      // 密钥放工作区外的用户级私有目录；工作区内或未注入时退回进程内随机密钥，不落工作区。
      ...(evidenceKeyDir === undefined || pathInsideOrUnknown(workspaceRoot, evidenceKeyDir)
        ? {} : { evidenceKeyDir }),
      projectResourceGrants,
      codingToolAllowed: allowsTool,
      ...(env.MCU_CODING_SUBAGENTS === '1' ? {
        subagents: {
          enabled: true,
          maxConcurrent: subagentMaxConcurrent(env),
          maxPerTurn: 2,
          maxTurns: 8,
          readOnlyToolNames: READ_ONLY_SUBAGENT_TOOL_NAMES,
          readOnlyTools: () => {
            const names = new Set<string>(READ_ONLY_SUBAGENT_TOOL_NAMES)
            const trustedPath = trustedPathOf(env)
            const tools = createCodingTools({
              workspaceRoot,
              ledger: new ApprovalLedger(),
              mode: 'read-only',
              planMode: false,
              readOnlyRoots: [
                ...(embeddedSkills ? [embeddedSkillsRoot] : []),
                ...(vendorSkills ? [vendorSkillsRoot] : []),
                ...externalReadOnlyRoots,
                ...(toolConfig === undefined ? [] : [dirname(toolConfig)]),
              ],
              ...(trustedPath === undefined ? {} : { trustedPath }),
              ...(env.MCU_RG_PATH === undefined || env.MCU_RG_PATH.trim() === '' ? {} : { rgPath: env.MCU_RG_PATH.trim() }),
            })
            return withKnowledgeDocuments(tools.filter(tool => names.has(tool.name)), knowledgeStore, documentPins)
          },
        },
      } : {}),
      ...(existsSync(runtime.file) ? { resume: true } : {}),
      modelRuntime: binding.runtime,
      model: binding.model,
      mode: 'coding',
      promptTemplatePaths: [globalPromptDir, projectPromptDir],
      readManagedSkill,
      readSessionSkill,
      skillPaths: [
        ...(embeddedSkills ? [embeddedSkillsRoot] : []),
        ...(vendorSkills ? [vendorSkillsRoot] : []),
        ...(embeddedSkills && projectTemplateEntry !== undefined ? [projectTemplateEntry.directory] : []),
        ...(embeddedSkills ? knowledgePaths : []),
      ],
      skillCatalogPriorityPaths: [
        ...(embeddedSkills ? ['firmware-workflow', 'keil', 'iar', 'gcc', 'makefile', 'openocd', 'jlink', 'probe-rs', 'serial', 'terminal-session']
          .map(name => join(embeddedSkillsRoot, name)) : []),
        ...(projectVendorSkill ? [join(workspaceRoot, dirname(vendorSkillPath))]
          : vendorSkills ? [join(vendorSkillsRoot, vendorSkillName)] : []),
        ...(embeddedSkills && projectTemplateEntry !== undefined ? [projectTemplateEntry.directory] : []),
        ...(embeddedSkills ? knowledgePaths : []),
      ],
      skillOverridePaths: vendorSkills ? [vendorSkillsRoot] : [],
      ...(projectVendorSkill ? { projectSkillOverrides: { [vendorSkillName]: vendorSkillPath } } : {}),
      codingTools: (ledger): readonly ToolDefinition[] => {
        const trustedPath = trustedPathOf(env)
        const sharedBackgroundJobs = runtime.jobs
        const afterFileWrite = createProjectHook(workspaceRoot, env.MCU_PREFERENCE_DIR)
        const tools: ToolDefinition[] = createCodingTools({
          workspaceRoot,
          ledger,
          askUser: (callId, params, signal) => questions.ask(execution.run?.turnId ?? 'inactive', callId, params, signal),
          mode: executionMode,
          planMode: executionPlanMode,
          ...(sharedBackgroundJobs === undefined ? {} : { backgroundJobs: sharedBackgroundJobs }),
          readOnlyRoots: [
            ...(embeddedSkills ? [embeddedSkillsRoot] : []),
            ...(vendorSkills ? [vendorSkillsRoot] : []),
            ...externalReadOnlyRoots,
            ...(toolConfig === undefined ? [] : [dirname(toolConfig)]),
          ],
          supportsImages: () => supportsImages(),
          onBackgroundJobs: manager => {
            if (preparing) {
              preparedJobs = manager
              return
            }
            const previous = runtime.jobs
            runtime.jobs = manager
            // A rebuild can replace the toolset without closing the session;
            // never leave the previous session's process manager unreachable.
            if (previous !== undefined && previous !== manager) void previous.dispose()
          },
          ...(env.MCU_COMMAND_ALLOWLIST === undefined || env.MCU_COMMAND_ALLOWLIST.trim() === ''
            ? {}
            : { commandAllowlist: env.MCU_COMMAND_ALLOWLIST.split(',').map((item) => item.trim()).filter(Boolean) }),
          ...(trustedPath === undefined ? {} : { trustedPath }),
          ...(env.MCU_RG_PATH === undefined || env.MCU_RG_PATH.trim() === '' ? {} : { rgPath: env.MCU_RG_PATH.trim() }),
          afterFileWrite: (tool, path, signal) => allowsTool(tool === 'Write' ? 'write_file' : 'edit_file')
            ? afterFileWrite(tool, path, signal) : Promise.resolve(undefined),
          onFileChanged: (path) => {
            const key = fileKey(path)
            execution.changedFiles.add(key)
            execution.fileSnapshotVersion += 1
            try {
              const absolute = visiblePath(key)
              const current = lstatSync(absolute, { throwIfNoEntry: false })
              if (current === undefined) execution.fileAfterChanges.set(key, null)
              else if (current.isFile()) execution.fileAfterChanges.set(key, readFileSync(absolute))
              else execution.fileAfterChanges.delete(key)
            } catch {
              execution.fileAfterChanges.delete(key)
            }
          },
          onFileBeforeChange: (path, before) => {
            const key = fileKey(path)
            if (!execution.fileBackups.has(key)) {
              execution.fileSnapshotVersion += 1
              execution.fileBackups.set(key, before)
              return true
            }
            // 同一路径已有首次备份时必须核对本次修改前内容；不相等/无法核对说明中间有外部修改，
            // 保留第一次备份但标记冲突，撤回不得覆盖这些外部内容。
            const expected = execution.fileAfterChanges.get(key)
            if (!execution.fileConflicts.has(key) && !sameSnapshotContent(before, expected)) {
              execution.fileConflicts.add(key)
              execution.fileSnapshotVersion += 1
              return false
            }
            return true
          },
          onFileConflict: (path) => {
            const key = fileKey(path)
            if (execution.fileConflicts.has(key)) return
            execution.fileConflicts.add(key)
            execution.fileSnapshotVersion += 1
          },
          onFileMove: (from, to) => {
            const fromKey = fileKey(from)
            const toKey = fileKey(to)
            if (execution.movePairs.some(pair => pair.to === toKey && pair.from !== fromKey)) {
              execution.fileConflicts.add(toKey)
              execution.fileSnapshotVersion += 1
            }
            execution.movePairs.push({ from: fromKey, to: toKey })
          },
          onEnforcement: (value: SandboxEnforcement) => {
            if (enforcementSummary.mode === value.mode && enforcementSummary.level === value.level
              && enforcementSummary.reasons.length === value.reasons.length
              && enforcementSummary.reasons.every((reason, index) => reason === value.reasons[index])) return
            enforcementSummary = value
            notify()
          },
          outputs: commandOutputs,
          ticketFor: (toolCallId) => approvals.ticketFor(toolCallId),
          onTodos: (todos) => runtime.handle?.appendMetadata('desktop.todos', { todos }),
          readTodos: () => runtime.handle === undefined ? undefined : latestStoredTodos(runtime.handle.readMetadata('desktop.todos')),
        })
        tools.push(sessionPresentTool(workspaceRoot, () => {
          if (runtime.handle === handle && !disposed && !queue.cancelling) return execution.run?.turnId
          return undefined
        }))
        if (preset.id === 'mcu') tools.push(sessionBoardTool(
          () => boardTurn !== undefined && boardTurn.id === execution.run?.turnId && runtime.handle === handle && !disposed ? boardTurn.board : undefined,
          knowledgeSnapshot,
          availableKnowledgePins,
        ))
        if (preset.id === 'mcu') {
          const current = () => runtime.handle === handle ? activeNetlist() : undefined
          const canPrepare = () => current() !== undefined && presetFor(runtime.id).id === 'mcu'
            && canMutate && permissionMode !== 'read-only' && !planMode && !queue.cancelling && !presetChanging
          tools.push(sessionNetlistTool(current), sessionBoardBindingTool({
            workspaceRoot, store: knowledgeStore, current, canPrepare,
            publish(draft, bindingProposal) {
              if (!canPrepare() || current() !== draft || draft.view.status !== 'ready') return false
              const { savedBinding: _saved, ...view } = draft.view
              sessionNetlist = { sessionId: runtime.id, draft: { ...draft, view: { ...view, bindingProposal } } }
              notify()
              return true
            },
          }))
        }
        if (canMutate && preset.id === 'mcu') {
          project = sessionProjectTool({
            workspaceRoot, store: knowledgeStore, templateStore: openTemplateStore(), reviewFile: knowledgeReviewFile, templateReviewFile, approval: approvals,
            preferenceDirectory: env.MCU_PREFERENCE_DIR,
            approvalTimeoutMs: APPROVAL_TIMEOUT_MS,
            activeTurn: () => runtime.handle === handle && allowsTool(SESSION_PROJECT_TOOL) ? execution.run?.turnId : undefined,
          })
          tools.push(project.tool)
        }
        if (mcp !== undefined && canMutate) {
          const manager = mcp
          for (const tool of manager.tools) {
            tools.push({
              name: tool.name,
              label: `MCP ${tool.serverId}/${tool.tool}`,
              description: tool.description,
              parameters: tool.inputSchema as never,
              async execute(toolCallId: string, params: unknown, signal: AbortSignal | undefined) {
                const args = structuredClone((params ?? {}) as Record<string, unknown>)
                const request = descriptor(executionMode).describe(args, tool.name, toolCallId)
                const decision = await approvals.request(request, signal, executionMode)
                if (decision.status !== 'approved') throw new Error(`MCP tool ${tool.name} ${decision.status}`)
                if (!allowsTool(tool.name) || signal?.aborted || mcp !== manager || Date.parse(request.expiresAt ?? '') <= Date.now()) {
                  throw new Error(`MCP tool ${tool.name} approval is no longer valid`)
                }
                const result = await manager.call(tool.name, args, { signal })
                const texts = result.content.filter((text): text is string => typeof text === 'string')
                const bounded = boundMcpContent(commandOutputs, toolCallId, tool.name, texts)
                const summary = {
                  ...(bounded.retained ? { previewClipped: true, omittedCharacters: bounded.omittedCharacters } : {}),
                  ...(bounded.error === undefined ? {} : { retentionError: bounded.error }),
                }
                return {
                  content: bounded.blocks,
                  ...(Object.keys(summary).length === 0 ? {} : { details: summary }),
                  ...(result.isError ? { isError: true } : {}),
                } as never
              },
            })
          }
        }
        if (canMutate && knowledgeStore !== undefined && knowledgeSnapshot !== undefined && queryKnowledgePins.length > 0) tools.push({
          name: 'knowledge_query',
          label: 'Query Knowledge Skill',
          description: 'Query a pinned project knowledge Skill that provides a query script. Read its SKILL.md first and pass the request fields declared by that Skill; the Host verifies the locked version and package integrity before executing. For action "pins", the returned candidates are the package\'s authoritative pin/AF data.',
          parameters: {
            type: 'object',
            additionalProperties: false,
            required: ['skill', 'request'],
            properties: {
              skill: { type: 'string', minLength: 1, maxLength: 128 },
              request: { type: 'object', additionalProperties: true },
            },
          } as never,
          async execute(_toolCallId, input, signal) {
            signal?.throwIfAborted()
            const params = recordOf(input)
            const skill = typeof params?.['skill'] === 'string' ? params['skill'] : ''
            const request = recordOf(params?.['request'])
            if (skill === '' || request === undefined) throw new Error('knowledge_query requires skill and request.')
            const pin = availableKnowledgePins.find(item => item.skillId === skill)
            if (pin === undefined) throw new Error(`knowledge_query_skill_not_in_snapshot: ${skill}`)
            const receipt = await executeBoundKnowledgeQuery({
              store: knowledgeStore, workspaceRoot, binding: knowledgeSnapshot, pin, request,
              ...(sessionKnowledge.clock === undefined ? { clockInputs: null } : { clockInputs: sessionKnowledge.clock }),
              ...(signal === undefined ? {} : { signal }),
              allowed: () => !disposed && runtime.handle === handle && !planMode && !queue.cancelling
                && permissionMode !== 'read-only' && presetFor(runtime.id).id === 'mcu',
            })
            return {
              content: [{
                type: 'text' as const,
                text: `Skill: ${pin.skillId}@${pin.version}\nContent fingerprint: ${pin.contentFingerprint}\n`
                  + (request['action'] === 'pins'
                    ? 'Pin candidates come from the pinned package\'s structured pins data; evidence_status describes prose evidence mapping, not whether the pin map is correct. Do not re-verify pin/AF mappings in the datasheet unless the query reports missing/unsupported or you have a specific conflict.\n'
                    : request['action'] === 'rcc'
                      ? 'RCC frequency and derivation come from the pinned package\'s structured clock data; evidence_refs are for citation. Do not re-read the same manual or SDK pages just to re-derive the arithmetic unless an input is missing, the path is unsupported, or you have a specific conflict.\n'
                      : request['action'] === 'nvic'
                        ? 'NVIC numbers, names and shared instances come from the pinned package\'s structured data. Do not re-read SDK headers or startup files just to verify them unless the query is missing or you have a specific conflict.\n'
                        : request['action'] === 'dma'
                          ? 'DMA requests, HAL/LL mapping and channel candidates come from the pinned package\'s structured data. Do not re-read the SDK just to verify the channel mapping unless the query is missing or you have a specific conflict.\n'
                          : '')
                  + JSON.stringify(receipt, null, 2),
              }],
              details: { ...pin, receipt, knowledgeEvidence: { pin, ...collectKnowledgeEvidence(receipt) } },
            }
          },
        })
        if (goal !== null && canMutate) tools.push({
          name: 'update_goal', label: 'Update Goal', description: 'Report the active goal complete, or blocked with a concrete reason. This records the model report; it is not independent verification.',
          parameters: { type: 'object', properties: { status: { type: 'string', enum: ['complete', 'blocked'] }, reason: { type: 'string', maxLength: 2048 } }, required: ['status'], additionalProperties: false } as never,
          async execute(_id, input) {
            const row = recordOf(input)
            if (offeredGoal === null || goal?.phase !== 'active' || goal.id !== offeredGoal.id || goal.revision !== offeredGoal.revision
              || (row?.['status'] !== 'complete' && row?.['status'] !== 'blocked')) throw new Error('Goal changed or is no longer active; the previous goal report was ignored')
            const reason = typeof row['reason'] === 'string' ? row['reason'].trim() : ''
            if (row['status'] === 'blocked' && (reason === '' || reason.length > 2048)) throw new Error('A blocker requires a concrete reason')
            const { blockedReason: _old, ...current } = goal
            goal = { ...current, phase: row['status'], activation: 'disarmed', revision: goal.revision + 1, updatedAt: Date.now(),
              ...(row['status'] === 'blocked' ? { blockedReason: { code: 'model-blocked', message: reason } } : {}) }
            persistCapabilities()
            notify()
            return { content: [{ type: 'text' as const, text: `Goal ${goal.phase}.` }], details: { goal } }
          },
        })
        return withKnowledgeDocuments(tools, knowledgeStore, documentPins).map(tool => !writeTools.has(tool.name) && !tool.name.startsWith('mcp__') ? tool : {
          ...tool,
          execute(...args) {
            if (!allowsTool(tool.name) || args[2]?.aborted) throw new Error('Tool is not available in the current permission mode')
            return tool.execute(...args)
          },
        })
      },
      sink: {
        append: (sessionId, type, payload, options) => eventStore?.append(sessionId, type, payload, options),
      },
      approval: { request: (request, signal) => approvals.request(request, signal, executionMode) },
      descriptor: descriptor(executionMode),
      hooks: {
        onApprovalRequested() {
          notify()
        },
        onApprovalDecided() {
          notify()
        },
      },
    }).catch(error => {
      if (preparedJobs !== undefined && preparedJobs !== runtime.jobs) void preparedJobs.dispose()
      throw error
    })
    handle.session.setThinkingLevel(resolvedReasoning(handle) as Parameters<HostSessionHandle['session']['setThinkingLevel']>[0])
    if (preparing) {
      return {
        handle,
        activate() {
          // The current session ID, submission journal and composer drafts stay live.
          // Background jobs also belong to the session, not to one resource generation.
          const previousJobs = runtime.jobs
          runtime.unsubscribe()
          runtime.disposeHandle()
          preparing = false
          runtime.jobs = preparedJobs
          if (previousJobs !== undefined && previousJobs !== preparedJobs) void previousJobs.dispose()
          runtime.attach(handle)
          resetEnforcementSummary()
          sessionKnowledge.view = nextKnowledgeBinding
          runtime.subscribe(handle, eventText)
        },
        dispose() {
          if (preparedJobs !== undefined && preparedJobs !== runtime.jobs) void preparedJobs.dispose()
          handle.dispose()
        },
      }
    }
    runtime.attach(handle)
    execution.history = handle.messageHistory()
    execution.historyTurnCount = new Set(projectCodingMessages(execution.history, undefined, false, []).map(message => message.turnId)).size
    sessionKnowledge.legacySnapshot = existsSync(runtime.file) ? readKnowledgeSnapshotFromSessionFile(runtime.file).snapshot : undefined
    updateSessionSummary()
    execution.modelRetries = restoreModelRetries(eventStore.read(runtime.id))
    execution.changesFor(runtime.id).restoreMarkers(readTurnChangesMarkers(handle.readMetadata(TURN_CHANGES_METADATA), turnChangesStore.owner, runtime.id))
    attachmentsState.restoreMetadata(handle.readMetadata(ATTACHMENT_METADATA))
    queue.restoreSubmissions(runtime.id, execution.history, (row, entry) => saveSubmissionAttachment(row, entry, handle))
    attachmentsState.restoreLegacyImages(execution.history)
    queue.restoreRecovery(handle.readMetadata(QUEUE_RECOVERY_METADATA).at(-1))
    queue.sync(handle.session.getSteeringMessages(), handle.session.getFollowUpMessages())
    const savedQuestions = handle.readMetadata(QUESTION_METADATA).at(-1)
    questions.restore(Array.isArray(savedQuestions) ? savedQuestions : [])
    const restored = handle.session.messages as readonly unknown[]
    if (restored.length > 0) execution.transcript = transcriptOf(restored)
    runtime.subscribe(handle, eventText)
  }

  const visiblePath = (input: string | undefined): string => {
    return workspacePath(workspaceRoot, input ?? '.')
  }

  const revertContext = () => ({ session: runtime.handle, sessionId: runtime.id, turnId: execution.run?.turnId, permissionMode, version: execution.fileSnapshotVersion })
  const sameRevertContext = (context: ReturnType<typeof revertContext>): boolean =>
    runtime.handle === context.session && runtime.id === context.sessionId && execution.run?.turnId === context.turnId
    && permissionMode === context.permissionMode && execution.fileSnapshotVersion === context.version
  const revertContextReason = (): string | undefined => {
    if (disposed || status.status !== 'ready' || runtime.handle === undefined) return '当前会话不可用。'
    if (compacting || execution.turnStarting || execution.turn !== undefined || execution.finalizing() || execution.run?.state === 'running') return '会话仍在执行。'
    if (permissionRank(permissionMode) < 1) return '当前会话没有写入权限。'
    return undefined
  }
  const revertUnavailableReason = (): string | undefined =>
    revertContextReason() ?? (execution.fileBackups.size === 0 ? '当前会话没有可信文件快照，重启后本轮快照不可恢复。' : undefined)

  const disposeSession: SessionLifecycleDeps['disposeSession'] = async options => {
    questions.closeAll('invalidated')
    queue.clearSession()
    approvals.closeSession()
    runtime.unsubscribe()
    await runtime.disposeJobs()
    runtime.disposeHandle()
    execution.clearSessionView()
    attachmentsState.closeSession(options.preserveAttachments)
  }

  const sessionOperationBlocked = (): string | undefined =>
    refreshingResources || compacting || execution.turnStarting || execution.turn !== undefined || execution.finalizing() || execution.running()
      ? 'The Coding session is not ready for a preset change.' : undefined

  const selectRuntimeSession = (id: string): void => {
    runtime.select(id)
    commandOutputs = createCommandOutputStore({ root: join(stateRoot, 'outputs'), sessionId: id })
    loadCapabilities(id)
    execution.resetRun(execution.run?.runId ?? config.runId)
  }

  const replaceSession: SessionLifecycleDeps['replaceSession'] = async (currentTarget, { savedPreset, newPreset }, close) => {
    const sessionId = currentTarget.id
    const previousActiveSessionId = runtime.id
    const previousSessionFile = runtime.file
    const previousModelConfig = modelConfig
    const previousStatus = status
    const preserveAttachments = previousActiveSessionId === sessionId
    const previousAttachments = preserveAttachments ? undefined : attachmentsState.drafts.snapshot()
    presetChanging = newPreset !== undefined
    let committed = false
    try {
      await close({ preserveAttachments })
      selectRuntimeSession(sessionId)
      const restore = async (): Promise<string | undefined> => {
        // A failed target open must never leave the candidate session active or a candidate preset in memory.
        if (sessions.get(sessionId) !== currentTarget) sessions.set(sessionId, currentTarget)
        await close({ preserveAttachments })
        selectRuntimeSession(previousActiveSessionId)
        try {
          const restoreRoute = previousModelConfig ?? configOfSelection(readSessionModelSelection(previousSessionFile))
            ?? await resolveDefaultRoute()
          if (restoreRoute === undefined) {
            status = { status: 'failed', mode: 'coding', reason: 'model-not-configured', error: 'The previous session has no configured model.' }
            notify()
            return 'previous model unavailable'
          }
          if (binding === undefined || modelConfig === undefined || !bindingConfigured || !sameModelRoute(modelConfig, restoreRoute)) {
            if (!await bindModel(restoreRoute)) {
              status = { status: 'failed', mode: 'coding', reason: 'model-credential-missing', error: 'The previous session model credential is unavailable.' }
              notify()
              return 'previous model credential unavailable'
            }
          }
          if (previousAttachments !== undefined) attachmentsState.drafts.restore(previousAttachments)
          await initializeMcp()
          await open()
          if (runtime.handle === undefined) throw new Error('The previous session did not open.')
          recordAgentPreset(runtime.handle, currentPreset())
          status = { status: 'ready', mode: 'coding', runId: execution.run?.runId ?? config.runId }
          notify()
          return undefined
        } catch (restoreError) {
          status = previousStatus.status === 'failed' && previousStatus.reason === 'agent-preset-unavailable'
            ? previousStatus
            : { status: 'failed', mode: 'coding', error: restoreError instanceof Error ? restoreError.message : String(restoreError) }
          notify()
          return errorText(restoreError)
        }
      }
      try {
        const sessionRoute = configOfSelection(readSessionModelSelection(runtime.file))
        const target = sessionRoute ?? await resolveDefaultRoute()
        if (target === undefined) throw new Error('The target session has no configured model.')
        if (binding === undefined || modelConfig === undefined || !sameModelRoute(modelConfig, target)
          || JSON.stringify(binding.config.metadataOverride) !== JSON.stringify(currentModelOverrides()(target.providerId, target.modelId))) {
          if (!await bindModel(target)) throw new Error('The target session model credential is unavailable.')
        }
        await initializeMcp()
        await open(newPreset)
        if (runtime.handle === undefined) throw new Error('The target session did not open.')
        if (newPreset !== undefined && queue.pendingFor(sessionId, runtime.id)) {
          throw new Error('The target session has an unresolved submission.')
        }
        if (newPreset !== undefined) {
          const { agentPresetBroken: _broken, ...clean } = currentTarget
          const nextRow: CodingSessionIndexRow = { ...clean, agentPreset: newPreset.id }
          // Write the index before publishing the candidate; a failed write leaves the old preset visible.
          persistCodingSessions(stateRoot, [...sessions.values()].map(row => row.id === sessionId ? nextRow : row))
          sessions.set(sessionId, nextRow)
        }
        recordAgentPreset(runtime.handle, newPreset ?? savedPreset)
        status = { status: 'ready', mode: 'coding', runId: execution.run?.runId ?? config.runId }
        committed = true
        notify()
        return { ok: true }
      } catch (error) {
        if (committed) return { ok: true }
        const restored = await restore()
        return { ok: false, code: 'agent-preset/unavailable',
          message: restored === undefined ? errorText(error) : `${errorText(error)}; restore failed: ${restored}` }
      }
    } finally {
      presetChanging = false
      notify()
    }
  }

  const refreshCapabilities = async (): Promise<boolean> => {
    if (execution.turn !== undefined || execution.run?.state === 'running') {
      capabilitiesRefreshPending = true
      notify()
      return true
    }
    runtime.unsubscribe()
    await runtime.disposeJobs()
    runtime.disposeHandle()
    try {
      await open()
      notify()
      return true
    } catch (error) {
      status = { status: 'failed', mode: 'coding', error: errorText(error) }
      notify()
      return false
    }
  }

  const initializeMcp = async (): Promise<void> => {
    if (mcp !== undefined) return
    const mcpConfigPath = absoluteEnvPath(env, 'MCU_MCP_CONFIG') ?? join(stateRoot, 'mcp.json')
    if (mcpConfigPath === '' || !existsSync(mcpConfigPath)) return
    const mcpConfig = loadMcpConfig(mcpConfigPath)
    const grants = readMcpTrustGrants(workspaceRoot, workspaceId, env)
    // 配置里的 `trusted` 字段可能由工作区写出，不能作为授权；只认用户级 grant。
    const servers = mcpConfig.servers.map(server => ({
      ...server,
      trusted: mcpServerTrusted(grants, server.id, mcpServerConfigHash(server)),
    }))
    mcp = await McpManager.open({
      servers,
      workspaceRoot,
      resolveExecutable: command => resolveExecutable(command, trustedPathOf(env) ?? env.PATH ?? process.env.PATH ?? '', process.platform),
    })
  }

  const removeStoredSession = (sessionId: string): void => {
    persistCodingSessions(stateRoot, [...sessions.values()].filter(row => row.id !== sessionId))
    sessions.delete(sessionId)
    execution.disposeChanges(sessionId)
    try { turnChangesStore.removeSession(sessionId) }
    catch { console.warn('workspace changes: failed to remove session snapshots') }
    if (sessionCapabilities.delete(sessionId)) writeCapabilities()
    try {
      // Verify the workspace-to-agentDir path before deleting session files.
      removeSubagentDirectory(workspaceRoot, agentDir, sessionId)
      discardSessionKnowledge(sessionId)
    } catch { /* The session has already been removed from the index. */ }
    notify()
  }

  const lifecycle = new SessionLifecycle({
    currentSession: () => runtime.id,
    session: id => sessions.get(id),
    replacementFor: id => [...sessions.keys()].find(key => key !== id),
    savedPresetProblem,
    switchBlockReason: sessionOperationBlocked,
    settleFinalizing: () => execution.finalizing() ? execution.settleFinalizing() : undefined,
    disposed: () => disposed,
    acquireFirstTurnGate: () => execution.acquireFirstTurnGate(),
    hasHistory: () => execution.history.length > 0,
    keepCurrent(preset) {
      if (runtime.handle === undefined || binding === undefined || status.status !== 'ready') return false
      recordAgentPreset(runtime.handle, preset)
      return true
    },
    delivering: () => queue.deliveryPending(),
    queuePending: id => queue.pendingFor(id, runtime.id),
    replaceSession,
    disposeSession,
    removeStoredSession,
  })

  const start = async (): Promise<void> => {
    if (started || disposed) return
    started = true
    status = { status: 'booting', mode: 'coding' }
    notify()
    try {
      if (statSync(workspaceRoot, { throwIfNoEntry: false })?.isDirectory() !== true) {
        status = { status: 'failed', mode: 'coding', reason: 'workspace-unavailable',
          error: `工程目录不存在或已移动（${workspaceRoot}）。请重新打开工程目录。` }
        notify()
        return
      }
      if (sessionIndexError !== undefined) {
        status = { status: 'failed', mode: 'coding', reason: 'session-index-invalid', error: sessionIndexError.message }
        notify()
        return
      }
      const summaries = await readCodingSessionCatalog(stateRoot, config.sessionId, initialSession)
      for (const entry of summaries) {
        if (Object.hasOwn(entry, 'agentPresetRaw')) {
          sessions.set(entry.id, { ...entry, agentPresetBroken: 'The saved Agent preset id is invalid.' })
          continue
        }
        if (entry.agentPreset === undefined) {
          sessions.set(entry.id, { ...entry, agentPreset: entry.id === startupBlankId ? preferredDefaultPreset().id : DEFAULT_AGENT_PRESET })
          continue
        }
        const resolved = resolveSavedAgentPreset(entry.agentPreset)
        sessions.set(entry.id, resolved.ok ? entry : { ...entry, agentPresetBroken: resolved.message })
      }
      persistCodingSessions(stateRoot, [...sessions.values()])
      writeAgentPresetMarker(stateRoot)
      try {
        const store = openKnowledgeStore()
        if (store !== undefined) syncProjectKnowledgeReference(store, workspaceRoot)
      } catch { /* Knowledge setup reports unreadable references without blocking the Host. */ }
      const activePresetProblem = savedPresetProblem(sessions.get(runtime.id))
      if (activePresetProblem !== undefined) {
        status = { status: 'failed', mode: 'coding', reason: 'agent-preset-unavailable', error: activePresetProblem }
        notify()
        return
      }
      sessionKnowledge.view = knowledgeBindingForDisplay(presetFor(runtime.id))
      notify()
      const sessionRoute = configOfSelection(readSessionModelSelection(runtime.file))
      const initial = sessionRoute ?? modelConfig ?? await resolveDefaultRoute()
      if (initial === undefined) {
        status = { status: 'idle', mode: 'coding', reason: 'model-not-configured' }
        notify()
        return
      }
      if (!await bindModel(initial)) {
        status = { status: 'idle', mode: 'coding', reason: 'model-credential-missing' }
        notify()
        return
      }
      if (disposed) {
        disposeModelBinding()
        return
      }
      await initializeMcp()
      execution.resetRun(config.runId)
      await open()
      if (runtime.handle === undefined) {
        status = { status: 'idle', mode: 'coding', reason: 'model-not-configured' }
        notify()
        return
      }
      recordAgentPreset(runtime.handle, currentPreset())
      status = { status: 'ready', mode: 'coding', runId: config.runId }
      notify()
      if (config.prompt !== undefined) void submit(config.prompt)
    } catch (error) {
      status = { status: 'failed', mode: 'coding', ...(error instanceof SessionIndexError ? { reason: 'session-index-invalid' } : {}), error: errorText(error) }
      notify()
    }
  }

  const IMAGE_MIME: Readonly<Record<string, string>> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
  }
  const MAX_IMAGES = 4
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024

  /** 文本附件拼进 prompt；图片单独作为 image content 交给 Pi。 */
  const collectAttachments = (
    text: string,
    attachments: readonly string[] | undefined,
  ): { text: string; images: { type: 'image'; data: string; mimeType: string }[] } => {
    if (attachments === undefined || attachments.length === 0) return { text, images: [] }
    const blocks: string[] = []
    const images: { type: 'image'; data: string; mimeType: string }[] = []
    for (const path of attachments) {
      const mime = IMAGE_MIME[extname(path).toLowerCase()]
      try {
        const absolute = visiblePath(path)
        const raw = readFileSync(absolute)
        if (mime !== undefined) {
          if (images.length >= MAX_IMAGES || raw.byteLength > MAX_IMAGE_BYTES) {
            blocks.push(`--- ${path} ---\n[图片未附加：超过数量或体积上限]`)
            continue
          }
          images.push({ type: 'image', data: raw.toString('base64'), mimeType: mime })
          blocks.push(`--- ${path} ---\n[图片已作为图像附件提供]`)
          continue
        }
        if (raw.includes(0)) {
          blocks.push(`--- ${path} ---\n[二进制内容未附加]`)
          continue
        }
        blocks.push(`--- ${path} ---\n${raw.toString('utf8').slice(0, 128 * 1024)}`)
      } catch {
        blocks.push(`--- ${path} ---\n[无法读取]`)
      }
    }
    return { text: `${text}\n\nAttached files:\n${blocks.join('\n\n')}`, images }
  }

  type PreparedKnowledgePrompt = {
    handle: HostSessionHandle
    commit(onAttempt?: () => void): void
    dispose(): void
  }

  const prepareKnowledgePrompt = async (handle: HostSessionHandle): Promise<PreparedKnowledgePrompt | undefined> => {
    const sessionId = runtime.id
    if (presetFor(sessionId).capabilities.knowledge === 'none') return undefined

    let snapshot: KnowledgeSnapshot
    let problem: string | undefined
    try {
      snapshot = captureKnowledgeSnapshot(workspaceRoot)
    } catch (error) {
      problem = errorText(error)
      snapshot = { format: KNOWLEDGE_SNAPSHOT_FORMAT, capturedAt: new Date().toISOString(), targets: [], skills: [] }
    }
    const clockInputs = snapshot.part === undefined || snapshot.packageName === undefined
      ? undefined
      : readProjectClockInputs(workspaceRoot, snapshot.part, snapshot.packageName)
    const store = snapshot.skills.length > 0 ? openKnowledgeStore() : undefined
    const releases: Array<() => void> = []
    const leasedSkills: KnowledgeSkillPin[] = []
    const leaseProblems: string[] = []
    try {
      if (store !== undefined) {
        for (const pin of snapshot.skills) {
          try {
            releases.push(store.acquireQueryReference(pin))
            leasedSkills.push(pin)
          } catch (error) {
            if (!(error instanceof KnowledgeSkillStoreError) || (error.code !== 'skill_unavailable' && error.code !== 'skill_fingerprint_mismatch')) throw error
            leaseProblems.push(error.code === 'skill_unavailable'
              ? `skill is not installed: ${pin.skillId}@${pin.version}` : `skill fingerprint mismatch: ${pin.skillId}@${pin.version}`)
          }
        }
      }
    } catch (error) {
      // A later pin can fail after earlier leases were written; roll them back so an
      // uninstall is not blocked by a turn that never acquired the whole set.
      for (const releaseOne of releases) {
        try { releaseOne() } catch { /* Best effort; the process lease is still reclaimed on exit. */ }
      }
      throw error
    }
    let released = false
    const release = () => {
      if (released) return
      released = true
      for (const releaseOne of releases) releaseOne()
    }

    const leaseProblem = snapshot.skills.length > 0 && store === undefined ? 'knowledge store is unavailable'
      : leaseProblems.length === 0 ? undefined : leaseProblems.join('; ')
    const unchanged = problem === undefined && leaseProblem === sessionKnowledge.leaseProblem
      && sameKnowledgeSnapshot(sessionKnowledge.snapshot, snapshot)
    if (unchanged) {
      sessionKnowledge.replaceTurnLease(release)
      sessionKnowledge.clock = clockInputs
      return undefined
    }

    let committed = false
    let candidate: PreparedKnowledgeSession | undefined
    const dispose = () => {
      if (!committed) {
        candidate?.dispose()
        release()
      }
    }
    try {
      // An empty or invalid lock must also replace a session that still holds the
      // previous skill catalog and query tools; otherwise unlocking would leave the
      // old version executable for later turns.
      if (snapshot.skills.length > 0 || (sessionKnowledge.snapshot?.skills.length ?? 0) > 0) {
        candidate = await open(undefined, { snapshot, leasedSkills, problem: problem ?? leaseProblem })
        if (candidate === undefined) throw new Error('Knowledge session could not be prepared')
      }
      return {
        handle: candidate?.handle ?? handle,
        commit(onAttempt) {
          onAttempt?.()
          committed = true
          sessionKnowledge.replaceTurnLease(release)
          sessionKnowledge.snapshot = snapshot
          sessionKnowledge.leaseProblem = leaseProblem
          sessionKnowledge.clock = clockInputs
          if (candidate === undefined) sessionKnowledge.view = knowledgeBindingViewFromSnapshot(snapshot, sessionId, problem)
          else candidate.activate()
        },
        dispose,
      }
    } catch (error) {
      dispose()
      throw error
    }
  }

  const submitInner = async (text: string, attachments?: readonly string[], prepared?: PreparedAttachments, delivery?: 'queue' | 'steer',
    promptTemplate?: Parameters<HostService['submit']>[3], identity?: Parameters<HostSessionHandle['promptSubmission']>[2],
    gateHeld = false, onAttempt?: () => void, boardImportPath?: string): ReturnType<HostService['submit']> => {
    if (disposed) return { accepted: false }
    if (execution.turn === undefined && execution.turnEnding !== undefined) await execution.turnEnding.catch(() => undefined)
    if (status.status !== 'ready' || runtime.handle === undefined || refreshingResources) return { accepted: false }
    const active = compacting || execution.turn !== undefined || execution.run?.state === 'running' || execution.turnStarting
    if (compacting || (active && (delivery === undefined || promptTemplate !== undefined))) return { accepted: false }
    if (execution.turnStarting) return { accepted: false }
    if (active) {
      return queue.serialize(async () => {
        const handle = runtime.handle
        if (disposed || status.status !== 'ready' || handle === undefined || !(execution.turn !== undefined || execution.run?.state === 'running')) return { accepted: false }
        try { text = handle.normalizeSkillCommand(text) } catch { return { accepted: false, skillError: 'skill-unavailable' } }
        const composed = prepared ?? collectAttachments(text, attachments)
        try {
          await handle.session.prompt(composed.text, { ...(composed.images.length === 0 ? {} : { images: composed.images as never }),
            streamingBehavior: delivery === 'steer' ? 'steer' : 'followUp' })
          notify()
          return { accepted: true, runId: execution.run?.runId ?? config.runId }
        } catch { return { accepted: false } }
      })
    }
    const start = { aborted: false }
    const originSessionId = runtime.id
    execution.pendingTurnStart = start
    execution.turnStarting = true
    const releaseFirstTurn = gateHeld ? undefined : await execution.acquireFirstTurnGate()
    let knowledge: PreparedKnowledgePrompt | undefined
    try {
      if (start.aborted || execution.pendingTurnStart !== start || disposed || status.status !== 'ready' || runtime.handle === undefined
        || runtime.id !== originSessionId || refreshingResources || compacting || execution.turn !== undefined || execution.running()) {
        if (execution.pendingTurnStart === start) execution.pendingTurnStart = undefined
        execution.turnStarting = false
        return { accepted: false }
      }
      refreshModelMetadata()
    // 本轮开始时的 Git 基线：在任何状态变更和首个模型/工具动作之前捕获一次。
    // 捕获期间不把 run 标成 running，避免 UI/队列把尚未启动的轮次当成已运行。
    const baseline = await (deps.baseline ?? (() => readGitWorktreeSnapshot(workspaceRoot)))()
    if (start.aborted || execution.pendingTurnStart !== start || disposed || status.status !== 'ready' || runtime.handle === undefined || compacting || execution.turn !== undefined || execution.running()) {
      if (execution.pendingTurnStart === start) execution.pendingTurnStart = undefined
      return { accepted: false }
    }
    try { knowledge = await prepareKnowledgePrompt(runtime.handle) } catch (error) {
      // 工程锁定的知识包版本缺失/指纹不符属于配置问题，必须让用户看到可操作的错误，
      // 不能退化成“当前无法安全受理消息”的静默失败。
      if (/(?:skill_unavailable|knowledge_skill_unavailable|is not installed|knowledge store is unavailable)/iu.test(error instanceof Error ? error.message : String(error))) {
        return { accepted: false, submissionError: 'knowledge-unavailable' }
      }
      return { accepted: false }
    }
    const draft = !start.aborted && isBoardImportPath(boardImportPath) && presetFor(originSessionId).id === 'mcu'
      ? await previewSessionNetlist(boardImportPath) : undefined
    if (start.aborted || execution.pendingTurnStart !== start || disposed || status.status !== 'ready' || runtime.handle === undefined
      || runtime.id !== originSessionId || refreshingResources || compacting || execution.turn !== undefined || execution.running()) return { accepted: false }
    const sourceText = text
    try { text = (knowledge?.handle ?? runtime.handle).normalizeSkillCommand(sourceText, promptTemplate) }
    catch {
      return promptTemplate === undefined ? { accepted: false, skillError: 'skill-unavailable' }
        : { accepted: false, submissionError: 'prompt-template-unavailable' }
    }
    const composed = prepared === undefined ? collectAttachments(text, attachments)
      : { ...prepared, text: text + prepared.text.slice(sourceText.length) }
    const options = composed.images.length === 0 ? undefined : { images: composed.images as never }
    const entry = sessions.get(runtime.id)
    if (execution.history.length === 0 && entry !== undefined && entry.titleSource !== 'user'
      && (entry.titleSource === 'auto' || entry.name === '当前会话' || /^会话 \d+$/u.test(entry.name))) {
      // Titles are plain, one-line labels; remove control and directional characters.
      // oxlint-disable-next-line no-control-regex -- 控制字符不能进入单行会话标题
      const title = Array.from(text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu, ' ')
        .replace(/\s+/gu, ' ').trim().split(' ').slice(0, 12).join(' ')).slice(0, 48).join('')
      const attachmentName = prepared?.display.attachments[0]?.attachment.name
      if (title !== '' || attachmentName !== undefined) {
        sessions.set(entry.id, { ...entry, name: title || attachmentName!, titleSource: 'auto' })
        persistCodingSessions(stateRoot, [...sessions.values()])
      }
    }
    try {
      if (knowledge === undefined) onAttempt?.()
      else knowledge.commit(onAttempt)
    } catch { return { accepted: false } }
    execution.pendingTurnStart = undefined
    if (draft !== undefined) sessionNetlist = { sessionId: originSessionId, draft }
    if (runtime.id === startupBlankId) startupBlankClaimed = true
    execution.transcript = [...execution.transcript, { role: 'user', text }]
    const runId = execution.run?.runId ?? config.runId
    execution.activeTurnKey = undefined
    const turnId = randomUUID()
    const turnNumber = execution.historyTurnCount
    try {
      await execution.changesFor(runtime.id).start(turnId, turnNumber, workspaceRoot, baseline)
    } catch (error) {
      console.warn('workspace changes: failed to capture the turn baseline', error)
    }
    execution.historyTurnCount = turnNumber + 1
    execution.run = { runId, turnId, state: 'running', startedAt: Date.now(),
      ...(prepared === undefined || identity !== undefined ? {} : { attachmentDisplay: prepared.display }) }
    execution.turnStarting = false
    execution.changedFiles.clear()
    execution.clearFileSnapshots()
    execution.turnBaseline = baseline
    execution.turnEndSnapshot = undefined
    execution.turnEnding = undefined
    execution.turnEndScan = undefined
    lastError = undefined
    if (status.error !== undefined) {
      const { error: _previousError, ...withoutError } = status
      status = withoutError
    }
    execution.turnFailure = undefined
    execution.streamingAssistant = ''
    execution.liveToolCalls.clear()
    execution.toolInputs.clear()
    execution.toolEvidence = []
    execution.claimGuardAttempts = 0
    execution.sourceChangedAfterBuild = false
    notify()
    const promptPromise = identity === undefined ? runtime.handle.session.prompt(composed.text, options) : runtime.handle.promptSubmission(composed.text, options, identity)
    // Keep the run marked running until turnCompletion records the change scan;
    // otherwise an unrelated notify can publish turn/end before
    // workspace/changes and shift the client's journal cursor.
    const startedTurn = promptPromise.catch((error: unknown) => {
      execution.turnFailure = error
      lastError = errorText(error)
      status = { ...status, error: lastError }
      if (execution.run !== undefined) {
        execution.run.state = 'failed'
        if (execution.run.turnId !== undefined) execution.run.settlement = { turnId: execution.run.turnId, outcome: 'failed' }
      }
    })
    const turnCompletion = startedTurn.finally(async () => {
      if (execution.turnEnding !== turnCompletion) return
      sessionKnowledge.releaseTurnLease()
      // 结束快照作为一个独立扫描阶段；模型运行期间不设置 turnEndScan，预览不会等待整个回合。
      const endScan = (async () => {
        const endSnapshot = disposed ? undefined : await readGitWorktreeSnapshot(workspaceRoot).catch(() => undefined)
        if (execution.turnEnding !== turnCompletion) return
        execution.turnEndSnapshot = endSnapshot
        execution.turnEndScan = undefined
      })()
      execution.turnEndScan = endScan
      await endScan
      if (execution.turnEnding !== turnCompletion) return
      // The recorder's journal key is the Pi message turn id, not the Host run
      // id. Resolve it once the turn's user message is durable.
      const projected = projectCodingMessages(execution.history, undefined, false, [])
      const completedTurnId = projected.find(message => message.id === execution.run?.messageTurnId)?.turnId
        ?? projected.filter(message => message.role === 'user').at(-1)?.turnId
      const originHandle = runtime.handle
      if (completedTurnId !== undefined && originHandle !== undefined && !disposed) {
        try {
          await execution.changesFor(originSessionId).finish(completedTurnId, execution.turnEndSnapshot, {
            isCurrent: () => !disposed && execution.turnEnding === turnCompletion
              && runtime.id === originSessionId && runtime.handle === originHandle,
            announce: saved => originHandle.appendMetadata(TURN_CHANGES_METADATA, turnChangesStore.marker(originSessionId, completedTurnId, saved)),
          })
        } catch (error) {
          console.warn('workspace changes: failed to record the turn', error)
        }
      }
      if (execution.run?.state === 'running') {
        execution.run.state = execution.run.settlement?.outcome === 'cancelled' ? 'cancelled' : 'idle'
      }
      execution.activeTurnKey = undefined
      execution.turnEnding = undefined
      notify()
      const journal = queue.submissions
      if (journal !== undefined && !disposed) {
        try {
          for (const id of queue.dispatched) {
            const row = journal.find(id)
            const entry = execution.history.find(item => item.submission?.token === row?.token && item.submission?.sessionId === runtime.id)
            if (entry !== undefined && runtime.handle !== undefined) reconcileSubmission(entry, runtime.handle)
            else if (row !== undefined) journal.requireRecovery(row, true)
          }
          queue.dispatched.clear()
          queue.durableSteering.clear()
          if (queue.cancelling) {
            for (const id of queue.durableQueue.keys()) {
              const row = journal.find(id)
              if (row !== undefined) journal.requireRecovery(row, false)
            }
            queue.durableQueue.clear()
          }
          queue.submissionRecovery = journal.recovery()
        } catch { status = { ...status, error: '提交恢复记录无法保存，请重新打开会话核对。' } }
      }
      queue.cancelling = false
      if (capabilitiesRefreshPending && !disposed) {
        capabilitiesRefreshPending = false
        status = { status: 'booting', mode: 'coding' }
        runtime.unsubscribe()
        await runtime.disposeJobs()
        runtime.disposeHandle()
        notify()
        try { await open(); status = { status: 'ready', mode: 'coding' } }
        catch (error) { status = { status: 'failed', mode: 'coding', error: errorText(error) } }
        notify()
      }
      refreshModelMetadata()
      void queue.serialize(drainDurableQueue)
      notify()
      // Keep the turn busy through the idle publication above; the prompt
      // promise resolves only after this completion has fully settled.
      execution.turn = undefined
      execution.turnEnding = undefined
      // Republish after releasing the turn so preset/settings locks derived
      // from `turn` update in the same settlement.
      notify()
    })
    execution.turn = startedTurn
    execution.turnEnding = turnCompletion
    return { accepted: true, runId }
    } finally {
      knowledge?.dispose()
      if (execution.turn === undefined) sessionKnowledge.releaseTurnLease()
      if (execution.pendingTurnStart === start) execution.pendingTurnStart = undefined
      execution.turnStarting = false
      releaseFirstTurn?.()
    }
  }

  /** A caller that already owns the first-turn gate passes its release back once the turn is committed. */
  const submit = async (text: string, attachments?: readonly string[], prepared?: PreparedAttachments, delivery?: 'queue' | 'steer',
    promptTemplate?: Parameters<HostService['submit']>[3], identity?: Parameters<HostSessionHandle['promptSubmission']>[2],
    heldGate?: () => void, onAttempt?: () => void, boardImportPath?: string): ReturnType<HostService['submit']> => {
    if (heldGate === undefined) return submitInner(text, attachments, prepared, delivery, promptTemplate, identity, false, onAttempt, boardImportPath)
    try {
      return await submitInner(text, attachments, prepared, delivery, promptTemplate, identity, true, onAttempt, boardImportPath)
    } finally {
      heldGate()
    }
  }

  const failSubmission = (id: string, attempted = true) => {
    const row = queue.submissions?.find(id)
    if (row !== undefined) queue.submissions?.requireRecovery(row, attempted)
    queue.dispatched.delete(id)
    queue.durableSteering.delete(id)
    queue.submissionRecovery = queue.submissions?.recovery()
    notify()
  }
  const submissionIdentity = (row: NonNullable<ReturnType<CodingSubmissions['find']>>) => ({ sessionId: runtime.id, requestId: row.requestId, token: row.token })
  const dispatchSubmission = async (id: string, heldGate?: () => void, onHandoff?: () => void,
    notDelivered: 'discard' | 'recover' = 'recover'): ReturnType<HostService['submit']> => {
    const row = queue.submissions?.find(id)
    const handle = runtime.handle
    if (row === undefined || queue.submissions === undefined || handle === undefined || row.state !== 'accepted') {
      heldGate?.()
      return { accepted: false }
    }
    const journal = queue.submissions
    let attempted = false
    let preparedForHandoff = false
    let gateHanded = false
    let result: Awaited<ReturnType<HostService['submit']>> = { accepted: false }
    try {
      const { text, attachment, boardImportPath } = journal.payload(row)
      if (attachment !== undefined && attachment.images.length > 0 && !supportsImages()) throw new Error('Model cannot receive images')
      preparedForHandoff = true
      const markAttempted = () => {
        deps.beforeMarkAttempted?.()
        journal.markAttempted(row)
        attempted = true
        queue.dispatched.add(id)
        onHandoff?.()
      }
      gateHanded = heldGate !== undefined
      result = await submit(text, undefined, attachment, undefined, undefined, submissionIdentity(row), heldGate, markAttempted, boardImportPath)
      if (result.accepted) return result
    } catch { /* An invalid asset or failed handoff needs explicit recovery. */ }
    if (heldGate !== undefined && !gateHanded) heldGate()
    if (!attempted) {
      if (!preparedForHandoff || notDelivered === 'recover') {
        // Invalid assets, journal write failures and queued deliveries never reached Pi: keep the body recoverable.
        failSubmission(id, false)
        return result
      }
      // A first-turn cancellation before the Pi handoff is not a delivery-unknown receipt.
      try {
        journal.discard(row)
        queue.submissionRecovery = journal.recovery()
        notify()
      } catch { failSubmission(id, false) }
      return result
    }
    // A failed handoff after Pi received the message needs explicit recovery.
    failSubmission(id, true)
    return result
  }
  const drainDurableQueue = async () => {
    if (disposed || status.status !== 'ready' || queue.submissions === undefined || compacting || refreshingResources || execution.turn !== undefined || execution.run?.state === 'running'
      || queue.submissions.awaitingRecovery || (queue.recovery?.status === 'failed' && queue.recovery.acknowledgedAt === undefined)) return
    const id = queue.durableQueue.keys().next().value
    if (id === undefined) return
    queue.durableQueue.delete(id)
    try { await dispatchSubmission(id) }
    catch { status = { ...status, error: '排队提交无法交付，请重新打开会话核对。' }; notify() }
  }

  const compactContextOutcome = async (instructions?: string): Promise<CompactContextOutcome> => {
    if (execution.finalizing()) await execution.settleFinalizing()
    const handle = runtime.handle
    if (disposed || status.status !== 'ready' || handle === undefined || refreshingResources || compacting
      || execution.turnStarting || execution.turn !== undefined || execution.finalizing() || execution.run?.state === 'running') return 'unavailable'
    // Pi rejects a second manual compaction when the branch tail is already a
    // compaction entry. Treat that as a no-op before Pi emits another failure.
    if (handle.session.sessionManager.getBranch().at(-1)?.type === 'compaction') return 'already-compacted'
    compacting = true
    notify()
    try {
      await handle.compact(instructions)
      return !disposed && runtime.handle === handle ? 'compacted' : 'unavailable'
    } catch (error) {
      if (!disposed && runtime.handle === handle && error instanceof Error) {
        const noop = compactionNoopOf(error.message)
        if (noop !== undefined) return noop
      }
      throw error
    } finally {
      compacting = false
      notify()
    }
  }

  return {
    mode: 'workspace',
    start,
    snapshot,
    boardImportChunk(id, index) {
      const draft = activeNetlist()
      return draft?.view.id === id ? sessionNetlistChunk(draft, index) : undefined
    },
    boardBindingSaved(previewId, receipt, proposalId) {
      const draft = activeNetlist()
      if (draft?.view.status !== 'ready' || draft.view.id !== previewId
        || proposalId !== undefined && draft.view.bindingProposal?.id !== proposalId) return false
      const { bindingProposal: _proposal, ...view } = draft.view
      sessionNetlist = { sessionId: runtime.id, draft: { ...draft, view: { ...view, savedBinding: receipt } } }
      // The user confirmed this binding through the session card, so the running turn
      // adopts it instead of continuing with the pre-save (often unbound) snapshot.
      const turnId = execution.run?.turnId
      if (turnId !== undefined) boardTurn = { id: turnId, board: readProjectBoard(workspaceRoot) }
      notify()
      return true
    },
    async knowledge(input) {
      const owner = runtime.handle
      const active = () => !disposed && owner !== undefined && runtime.handle === owner && status.status === 'ready'
        && input.context.workspaceId === workspaceId && input.context.sessionId === runtime.id
        && presetFor(runtime.id).id === 'mcu'
      if (!active()) throw new Error('knowledge_context_inactive: an active MCU session is required')
      const store = openKnowledgeStore()
      if (store === undefined) throw new Error('knowledge_store_unavailable')
      const sessionBinding = sessionKnowledge.view?.status === 'snapshot' ? sessionKnowledge.view : undefined
      const binding = input.kind === 'source' && input.binding === 'session'
        ? undefined : knowledgeSnapshotFromLock(syncProjectKnowledgeReference(store, workspaceRoot))
      if (input.kind === 'source') {
        const pin = input.binding === 'session'
          ? findKnowledgeReceiptPin(execution.history, input.pin)
            ?? sessionKnowledge.legacySnapshot?.skills.find(item => sameKnowledgePin(item, input.pin))
          : binding?.skills.find(item => sameKnowledgePin(item, input.pin))
        if (pin === undefined) throw new Error('knowledge_skill_unavailable: the selected pin has no matching receipt in this session')
        const entry = installedKnowledgePin(store, pin)
        const source = readKnowledgeEvidence({ directory: store.directory(entry), manifest: store.manifest(entry) }, input.evidenceRef,
          { ...(input.offset === undefined ? {} : { offset: input.offset }), limit: 'sdk_path' in input.evidenceRef ? 20 : 4000 })
        return source.scope === 'sdk'
          ? { kind: 'source', pin, label: `${source.path}:${source.lineStart}–${source.lineEnd}`, text: source.text }
          : { kind: 'source', pin, label: `${source.title || source.sourceId} · ${source.chunkId}`, text: source.text,
            ...(source.nextOffset === undefined ? {} : { nextOffset: source.nextOffset }) }
      }
      const requested = binding ?? sessionBinding
      const pin = requested?.skills.find(item => sameKnowledgePin(item, input.pin))
      if (pin === undefined) throw new Error('knowledge_skill_unavailable: the selected pin no longer belongs to this binding')
      const allowed = () => active() && permissionMode !== 'read-only' && !planMode && !presetChanging
      // Project previews follow the current engineering lock. The active session remains pinned independently.
      if (binding === undefined) throw new Error('knowledge_context_inactive: a project binding is required')
      const receipt = await executeBoundKnowledgeQuery({ store, workspaceRoot, binding,
        pin, request: input.request, preview: true, allowed })
      const latest = captureKnowledgeSnapshot(workspaceRoot)
      if (!allowed() || latest.part !== binding.part || latest.packageName !== binding.packageName
        || !latest.skills.some(item => sameKnowledgePin(item, pin))) throw new Error('knowledge_context_changed: the preview binding changed')
      const matchesSession = sessionBinding !== undefined && binding.part === sessionBinding.part && binding.packageName === sessionBinding.packageName
        && sessionBinding.skills.some(item => sameKnowledgePin(item, pin))
      return { kind: 'preview', pin, matchesSession, receipt }
    },
    decide(id, decision) {
      const accepted = approvals.decide(id, decision)
      if (accepted) notify()
      return accepted
    },
    human() {
      return false
    },
    subscribe(listener) {
      listeners.add(listener)
      listener(snapshot())
      return () => listeners.delete(listener)
    },
    async prompt(text: string, attachments?: readonly string[]): Promise<boolean> {
      const result = await submit(text, attachments)
      if (!result.accepted) return false
      const currentTurn = execution.turn
      const ending = execution.turnEnding
      await currentTurn?.catch(() => undefined)
      await ending?.catch(() => undefined)
      return !disposed && execution.run?.state !== 'failed' && execution.turnFailure === undefined
    },
    submit: (text, attachments, delivery, promptTemplate) => submit(text, attachments, undefined, delivery, promptTemplate),
    submitRequest(input) {
      const origin = runtime.id
      return queue.serialize(async () => {
        if (execution.finalizing()) await execution.settleFinalizing()
        const unavailable = { accepted: false, submissionError: 'submission-unavailable' } as const
        const recovery = { accepted: false, submissionError: 'recovery-required' } as const
        const journal = queue.submissions
        const handle = runtime.handle
        if (disposed || status.status !== 'ready' || handle === undefined || journal === undefined || runtime.id !== origin
          || input.requestId.length === 0 || input.requestId.length > 200) return unavailable
        let release: (() => void) | undefined
        let gateHanded = false
        try {
          const previous = journal.find(input.requestId)
          if (previous !== undefined) {
            if (previous.inputDigest !== submissionDigest(input)) return { accepted: false, submissionError: 'request-conflict' }
            const entry = handle.messageHistory().find(item => item.submission?.token === previous.token && item.submission?.sessionId === origin)
            if (entry !== undefined) reconcileSubmission(entry, handle)
            if (journal.find(input.requestId)?.state === 'consumed' || queue.durableQueue.has(input.requestId) || queue.dispatched.has(input.requestId)) {
              return { accepted: true, duplicate: true }
            }
            failSubmission(input.requestId)
            return recovery
          }
          if (journal.awaitingRecovery) return recovery
          if (execution.history.some(entry => entry.submission?.sessionId === origin && entry.submission.requestId === input.requestId)) {
            // The replay window expired but the old Pi entry still proves this ID was used.
            return { accepted: false, submissionError: 'request-conflict' }
          }
          if (refreshingResources || compacting || queue.cancelling) return unavailable
          let active = execution.turn !== undefined || execution.run?.state === 'running'
          // The acceptance receipt and the first-turn commit share one gate. A preset change
          // therefore cannot interleave between journal.accept and handing the message to Pi.
          if (!active) {
            release = await execution.acquireFirstTurnGate()
            if (disposed || status.status !== 'ready' || runtime.handle !== handle || runtime.id !== origin || journal !== queue.submissions) return unavailable
            active = execution.turn !== undefined || execution.run?.state === 'running'
            if (active) { release(); release = undefined }
          }
          const boardImportPath = presetFor(origin).id === 'mcu' && isBoardImportPath(input.boardImportPath) ? input.boardImportPath : undefined
          const steer = active && input.delivery === 'steer' && boardImportPath === undefined
          if (steer && input.receipts !== undefined) return { accepted: false, submissionError: 'attachment-steer-unavailable' }
          if (active && input.receipts !== undefined && env.MCU_CODING_ATTACHMENT_QUEUE === '0') return unavailable
          let text = input.text
          // A follow-up is a future turn: it must be validated against the catalog
          // captured when it is actually dispatched, not the current turn's handle.
          if (steer) {
            try { text = handle.normalizeSkillCommand(text) }
            catch { return { accepted: false, skillError: 'skill-unavailable' } }
          }
          if (steer && (!handle.session.isStreaming || text.startsWith('/'))) return unavailable
          if (queue.durableQueue.size >= SUBMISSION_LIMIT) return { accepted: false, submissionError: 'queue-full' }
          refreshModelMetadata()
          const attachment = input.receipts === undefined ? undefined : attachmentsState.drafts.consume(input.text, input.receipts, supportsImages(), false)
          if (typeof attachment === 'string') return { accepted: false, attachmentError: attachment }
          const row = journal.accept(input, { text: input.text, ...(attachment === undefined ? {} : { attachment }),
            ...(boardImportPath === undefined ? {} : { boardImportPath }) }, steer ? 'steer' : 'follow-up')
          if (row === undefined) return { accepted: false, submissionError: 'queue-full' }
          if (input.receipts !== undefined && (steer || active || queue.durableQueue.size > 0)) attachmentsState.drafts.release(input.receipts)
          if (steer) {
            queue.dispatched.add(input.requestId)
            try {
              handle.steerSubmission(text, submissionIdentity(row))
              queue.durableSteering.set(input.requestId, { token: row.token, text })
              notify()
            }
            catch { failSubmission(input.requestId); return recovery }
          } else if (active || queue.durableQueue.size > 0) {
            if (release !== undefined) { release(); release = undefined }
            queue.durableQueue.set(input.requestId, { token: row.token, text: input.text || '[附件消息]' })
            notify()
            if (!active) await drainDurableQueue()
          } else {
            const releaseReceipts = input.receipts === undefined ? undefined : () => attachmentsState.drafts.release(input.receipts!)
            gateHanded = release !== undefined
            const result = await dispatchSubmission(input.requestId, release, releaseReceipts, 'discard')
            if (!result.accepted) {
              const row = journal.find(input.requestId)
              if (row?.state === 'recovery_required' && row.acknowledgedAt === undefined) return recovery
              if (result.submissionError !== undefined) return { accepted: false, submissionError: result.submissionError }
              return result.skillError === undefined ? unavailable : { accepted: false, skillError: result.skillError }
            }
          }
          return { accepted: true }
        } catch {
          const row = journal.find(input.requestId)
          if (row?.state === 'accepted' && !queue.durableQueue.has(input.requestId) && !queue.dispatched.has(input.requestId)) {
            try { failSubmission(input.requestId) } catch { /* Fail closed if the receipt journal cannot be written. */ }
            return recovery
          }
          return unavailable
        } finally {
          if (!gateHanded) release?.()
        }
      })
    },
    async stageAttachment(upload) {
      const owner = runtime.handle
      if (execution.finalizing()) await execution.settleFinalizing()
      if (disposed || owner !== runtime.handle) return { kind: 'error', reason: 'FILE_NOT_STAGED' }
      refreshModelMetadata()
      return attachmentsState.drafts.stage(upload, supportsImages())
    },
    readImageAttachment(attachmentId) {
      return committedImage(execution.history, attachmentsState.messages, attachmentId) ?? committedToolImage(execution.history, attachmentId)
    },
    async submitAttachments(text, receipts) {
      const owner = runtime.handle
      if (execution.finalizing()) await execution.settleFinalizing()
      if (owner !== runtime.handle) return { accepted: false }
      if (disposed || status.status !== 'ready' || runtime.handle === undefined || refreshingResources || compacting || execution.turn !== undefined || execution.run?.state === 'running') return { accepted: false }
      refreshModelMetadata()
      const prepared = attachmentsState.drafts.consume(text, receipts, supportsImages(), false)
      if (typeof prepared === 'string') return { accepted: false, attachmentError: prepared }
      return submit(text, undefined, prepared, undefined, undefined, undefined, undefined, () => attachmentsState.drafts.release(receipts))
    },
    async abort() {
      questions.closeAll('cancelled')
      if (runtime.handle === undefined) return false
      if (execution.pendingTurnStart !== undefined) {
        execution.pendingTurnStart.aborted = true
        notify()
        return true
      }
      queue.cancelling = true
      if (goal?.activation === 'armed') { goal = { ...goal, activation: 'disarmed' }; persistCapabilities() }
      approvals.cancelAll()
      for (const call of execution.toolCalls) {
        if (call.status === 'running') call.status = 'cancelled'
      }
      await runtime.handle.session.abort()
      if (execution.turn === undefined) queue.cancelling = false
      if (execution.run !== undefined && execution.run.state === 'running') {
        execution.run.state = 'cancelled'
        if (execution.run.turnId !== undefined) execution.run.settlement = { turnId: execution.run.turnId, outcome: 'cancelled' }
      }
      notify()
      return true
    },
    activeTasks() {
      if (status.status === 'booting') return [{ sessionId: runtime.id, runId: config.runId, state: 'booting' }]
      if (compacting || execution.turnStarting || execution.turn !== undefined || execution.finalizing() || execution.run?.state === 'running'
        || queue.deliveryPending()) {
        return [{ sessionId: runtime.id, runId: execution.run?.runId ?? config.runId, state: 'running' }]
      }
      return []
    },
    buildLog() {
      return undefined
    },
    async configureModel(next: ModelProviderConfig): Promise<boolean> {
      if (execution.finalizing()) await execution.settleFinalizing()
      if (disposed || status.status === 'booting' || refreshingResources || compacting || execution.turnStarting || execution.turn !== undefined || execution.finalizing()
        || execution.run?.state === 'running' || queue.deliveryPending()) return false
      modelConfig = next
      persistModel(stateRoot, next)
      await lifecycle.close()
      disposeModelBinding()
      status = { status: 'idle', mode: 'coding' }
      started = false
      await start()
      return status.status === 'ready'
    },
    async setPermissionMode(mode): Promise<boolean> {
      if (execution.finalizing()) await execution.settleFinalizing()
      if (disposed || status.status !== 'ready' || binding === undefined || refreshingResources || compacting || execution.turnStarting || execution.finalizing()
        || !isPermissionMode(mode) || (readOnlyLimit && mode !== 'read-only')) return false
      if (mode === permissionMode) return true
      approvals.clearBuildPermissions()
      const previous = permissionMode
      const previousSource = permissionSource
      const loweringPermission = permissionRank(mode) < permissionRank(previous)
      const revert = (): void => { permissionMode = previous; permissionSource = previousSource }
      if (execution.turn !== undefined || execution.run?.state === 'running') {
        try {
          permissionMode = mode
          permissionSource = 'session'
          resetEnforcementSummary()
          recordSessionPermission(mode)
          capabilitiesRefreshPending = true
          if (loweringPermission) {
            queue.cancelling = true
            const activeSession = runtime.handle
            if (activeSession === undefined) throw new Error('无法安全停止当前会话轮次。')
            approvals.cancelAll()
            await runtime.disposeJobs()
            for (const call of execution.toolCalls) {
              if (call.status === 'running') call.status = 'cancelled'
            }
            await activeSession.session.abort()
          }
          if (!loweringPermission) status = { status: 'ready', mode: 'coding' }
          notify()
          return true
        } catch (error) {
          revert()
          capabilitiesRefreshPending = false
          try { recordSessionPermission(previous) } catch { /* 保留失败状态即可 */ }
          status = { status: 'ready', mode: 'coding', error: errorText(error) }
          notify()
          return false
        }
      }
      status = { status: 'booting', mode: 'coding' }
      notify()
      runtime.unsubscribe()
      await runtime.disposeJobs()
      runtime.disposeHandle()
      attachmentsState.drafts.clear()
      permissionMode = mode
      permissionSource = 'session'
      resetEnforcementSummary()
      try {
        recordSessionPermission(mode)
        await open()
        status = { status: 'ready', mode: 'coding' }
        notify()
        return true
      } catch (error) {
        revert()
        try { recordSessionPermission(previous) } catch { /* 保留失败状态即可 */ }
        status = { status: 'failed', mode: 'coding', error: errorText(error) }
        notify()
        return false
      }
    },
    async selectModel(providerId, modelId, reasoningEffort): Promise<boolean> {
      if (execution.finalizing()) await execution.settleFinalizing()
      const selectedSession = runtime.handle
      if (status.status !== 'ready' || selectedSession === undefined || refreshingResources || compacting || execution.turnStarting || execution.turn !== undefined || execution.finalizing() || execution.run?.state === 'running') return false
      const currentConfig = modelConfig
      if (currentConfig === undefined) return false
      refreshModelMetadata()
      const sameModel = providerId === currentConfig.providerId && modelId === currentConfig.modelId
      if (!sameModel) {
        // 切换到目录里的另一个模型：构建新配置并重建会话（历史在会话文件里，重开会恢复）。
        const catalog = await configuredCatalog()
        if (runtime.handle !== selectedSession || refreshingResources || compacting || execution.turnStarting || execution.turn !== undefined || execution.finalizing()
          || status.status !== 'ready' || queue.deliveryPending()) return false
        const entry = catalog.find((row) => row.providerId === providerId && row.modelId === modelId)
        if (entry === undefined) return false
        const levels = entry.reasoningEfforts
        if (reasoningEffort !== undefined && !levels.includes(reasoningEffort)) return false
        const next: ModelProviderConfig = {
          providerId, modelId,
          api: entry.api ?? 'openai-completions',
          ...(entry.baseUrl === undefined ? {} : { baseUrl: entry.baseUrl }),
          ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        }
        // 先写会话 v2 记录，再重建；这样即使进程重开，该会话也能恢复自己的路由。
        runtime.handle.appendMetadata('desktop.model-selection', { v: 2, providerId, modelId, api: next.api,
          ...(next.baseUrl === undefined ? {} : { baseUrl: next.baseUrl }),
          ...(reasoningEffort === undefined ? {} : { reasoningEffort }) })
        modelConfig = next
        persistModel(stateRoot, next)
        await lifecycle.close()
        disposeModelBinding()
        status = { status: 'idle', mode: 'coding' }
        started = false
        await start()
        if (status.status !== 'ready') return false
        notify()
        return true
      }
      // 同一模型：只调整推理等级；仍然写完整 v2 路由，避免旧记录只有 effort 时无法迁移。
      const levels = binding?.thinkingLevels ?? []
      if (reasoningEffort !== undefined && !levels.includes(reasoningEffort)) return false
      selectedSession.appendMetadata('desktop.model-selection', { v: 2, providerId, modelId, api: currentConfig.api ?? binding?.model.api,
        ...(currentConfig.baseUrl === undefined ? {} : { baseUrl: currentConfig.baseUrl }),
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }) })
      selectedSession.session.setThinkingLevel(resolvedReasoning(selectedSession) as Parameters<HostSessionHandle['session']['setThinkingLevel']>[0])
      notify()
      return true
    },
    async feedback(request): Promise<CodingFeedbackResult> {
      if (runtime.handle === undefined || disposed || status.status !== 'ready') throw new Error('Session unavailable')
      return sessionFeedback(runtime.handle, request, id => projectCodingMessages(execution.history, undefined, false, []).some(row => row.id === id && row.role === 'assistant'))
    },
    async createSession(name?: string, agentPreset?: string, reuseInitial = false): Promise<string | undefined> {
      if (execution.finalizing()) await execution.settleFinalizing()
      const recoverableStartup = status.status === 'failed' && status.reason === 'agent-preset-unavailable'
      if (disposed || refreshingResources || compacting || execution.turnStarting || execution.turn !== undefined
        || execution.finalizing() || execution.run?.state === 'running') return undefined
      if (status.status === 'idle' && (status.reason === 'model-not-configured' || status.reason === 'model-credential-missing')) {
        // Claim the current startup blank with its requested preset before a model is available.
        if (!reuseInitial || name !== undefined || agentPreset === undefined || runtime.id !== startupBlankId
          || runtime.handle !== undefined || queue.pendingFor(runtime.id, runtime.id)) return undefined
        const entry = sessions.get(runtime.id)
        const requested = resolveRequestedAgentPreset(agentPreset)
        if (entry?.blank !== true || savedPresetProblem(entry) !== undefined || !requested.ok) return undefined
        if (startupBlankClaimed) return entry.agentPreset === requested.preset.id ? entry.id : undefined
        const updated = { ...entry, agentPreset: requested.preset.id }
        persistCodingSessions(stateRoot, [...sessions.values()].map(row => row.id === entry.id ? updated : row))
        sessions.set(entry.id, updated)
        startupBlankClaimed = true
        sessionKnowledge.view = knowledgeBindingForDisplay(requested.preset)
        notify()
        return entry.id
      }
      if (status.status !== 'ready' && !recoverableStartup) return undefined
      const requested = resolveRequestedAgentPreset(agentPreset === undefined ? preferredDefaultPreset().id : agentPreset)
      if (!requested.ok) return undefined
      if (reuseInitial && name?.trim() === undefined && startupBlankId !== undefined && !startupBlankClaimed) {
        const entry = sessions.get(startupBlankId)
        if (entry?.blank === true && savedPresetProblem(entry) === undefined
          && (entry.agentPreset ?? DEFAULT_AGENT_PRESET) === requested.preset.id
          && !queue.pendingFor(startupBlankId, runtime.id)) {
          startupBlankClaimed = true
          const claimed = await lifecycle.switchTo(startupBlankId, undefined, true)
          if (claimed.ok) {
            notify()
            return startupBlankId
          }
          startupBlankClaimed = false
        }
      }
      const id = `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
      const now = Date.now()
      const entry: CodingSessionIndexRow = { id, name: name?.trim() || `会话 ${sessions.size + 1}`, titleSource: name?.trim() ? 'user' : 'auto', createdAt: now, updatedAt: now, blank: true,
        agentPreset: requested.preset.id }
      sessions.set(id, entry)
      persistCodingSessions(stateRoot, [...sessions.values()])
      // Knowledge is project-scoped; the first dispatched turn captures the current lock.
      if ((await lifecycle.switchTo(id)).ok) {
        return id
      }
      sessions.delete(id)
      try { persistCodingSessions(stateRoot, [...sessions.values()]) } catch { /* Keep the in-memory index consistent. */ }
      try { discardSessionKnowledge(id) } catch { /* Durable snapshots retain their references on cleanup failure. */ }
      return undefined
    },
    async forkSession(sourceMessageId): Promise<string | undefined> {
      if (execution.finalizing()) await execution.settleFinalizing()
      if (refreshingResources || compacting || execution.turnStarting || presetChanging || execution.turn !== undefined || execution.finalizing() || execution.run?.state === 'running' || runtime.handle === undefined || status.status !== 'ready') return undefined
      const source = sessions.get(runtime.id)
      if (savedPresetProblem(source) !== undefined) return undefined
      const sourcePreset = resolveSavedAgentPreset(source?.agentPreset)
      if (!sourcePreset.ok) return undefined
      const messages = projectCodingMessages(execution.history, undefined, false, [])
      const boundary = messages.find(row => row.sourceId === sourceMessageId)
      if (boundary?.role !== 'assistant' || boundary.state !== 'complete') return undefined
      const turnMessages = messages.filter(row => row.turnId === boundary.turnId)
      if (turnMessages.at(-1) !== boundary || turnMessages.some(row => row.blocks.some(block => block.type === 'tool-call' && (block.status === 'queued' || block.status === 'running')))) return undefined
      const id = `session-${randomUUID()}`
      const file = sessionFileFor(agentDir, id)
      const sourceFile = runtime.file
      let created = false
      let indexed = false
      try {
        await forkHostSession(sourceFile, file, sourceMessageId, workspaceRoot)
        created = true
        const now = Date.now()
        sessions.set(id, { id, name: `${source?.name ?? '会话'} · 分支`, titleSource: 'user', createdAt: now, updatedAt: now, blank: false,
          agentPreset: sourcePreset.preset.id })
        persistCodingSessions(stateRoot, [...sessions.values()])
        indexed = true
        if ((await lifecycle.switchTo(id)).ok) return id
      } catch { /* Keep the source session selected if the fork could not be committed. */ }
      sessions.delete(id)
      try {
        if (indexed) persistCodingSessions(stateRoot, [...sessions.values()])
        if (created) discardSessionKnowledge(id)
      } catch { /* Durable forks retain their state if cleanup cannot finish. */ }
      return undefined
    },
    async switchSession(sessionId: string, agentPreset?: string): Promise<boolean> {
      return (await lifecycle.switchTo(sessionId, agentPreset)).ok
    },
    switchSessionDetailed(sessionId: string, agentPreset?: string): Promise<AgentPresetChangeResult> {
      return lifecycle.switchTo(sessionId, agentPreset)
    },
    async selectAgentPreset(agentPreset: string): Promise<AgentPresetChangeResult> {
      if (execution.finalizing()) await execution.settleFinalizing()
      if (disposed || status.status !== 'ready' || runtime.handle === undefined) {
        return { ok: false, code: 'agent-preset/busy', message: 'The session is not ready for a preset change.' }
      }
      return lifecycle.switchTo(runtime.id, agentPreset)
    },
    async renameSession(sessionId: string, name: string): Promise<boolean> {
      const entry = sessions.get(sessionId)
      const trimmed = name.trim()
      if (entry === undefined || trimmed === '' || trimmed.length > 256) return false
      const renamed = { ...entry, name: trimmed, titleSource: 'user' as const }
      persistCodingSessions(stateRoot, [...sessions.values()].map(row => row.id === sessionId ? renamed : row))
      sessions.set(sessionId, renamed)
      notify()
      return true
    },
    removeSession(sessionId: string): Promise<boolean> {
      return lifecycle.remove(sessionId)
    },
    async listFiles(path?: string): Promise<readonly FileEntryView[]> {
      const absolute = visiblePath(path)
      return readdirSync(absolute, { withFileTypes: true })
        .filter(entry => !protectedWorkspaceName(entry.name) && !entry.isSymbolicLink())
        .map((entry) => ({
          name: entry.name,
          path: relative(workspaceRoot, join(absolute, entry.name)).replaceAll('\\', '/'),
          type: entry.isDirectory() ? 'directory' as const : 'file' as const,
        }))
        .sort((left, right) => {
          if (left.type !== right.type) return left.type === 'directory' ? -1 : 1
          return left.name.localeCompare(right.name)
        })
    },
    async readFile(path: string): Promise<{ path: string; text: string; truncated: boolean } | undefined> {
      const absolute = visiblePath(path)
      if (!statSync(absolute).isFile()) return undefined
      const raw = readFileSync(absolute, 'utf8')
      const max = 512 * 1024
      if (Buffer.byteLength(raw, 'utf8') <= max) {
        return { path: relative(workspaceRoot, absolute).replaceAll('\\', '/'), text: raw, truncated: false }
      }
      const text = Buffer.from(raw, 'utf8').subarray(0, max).toString('utf8')
      return { path: relative(workspaceRoot, absolute).replaceAll('\\', '/'), text, truncated: true }
    },
    goalGet(): CodingGoalView | null {
      return goal
    },
    async startGoal(ref): Promise<boolean> {
      if (disposed || status.status !== 'ready' || runtime.handle === undefined || refreshingResources || compacting || execution.turnStarting || planMode || goal?.id !== ref.id
        || goal.revision !== ref.revision || goal.phase !== 'active' || goal.roundsStarted >= goal.maxGoalRounds) return false
      goal = { ...goal, activation: 'armed' }
      if (execution.turn !== undefined || execution.run?.state === 'running') { notify(); return true }
      goal = { ...goal, roundsStarted: goal.roundsStarted + 1, updatedAt: Date.now() }
      persistCapabilities()
      const accepted = (await submit(goal.objective)).accepted
      if (!accepted && goal !== null) { goal = { ...goal, activation: 'disarmed' }; persistCapabilities(); notify() }
      return accepted
    },
    async goalCreate(objective, maxGoalRounds = 50): Promise<{ id: string; revision: number } | undefined> {
      const text = objective.trim()
      if (disposed || status.status !== 'ready' || runtime.handle === undefined || refreshingResources || compacting || execution.turn !== undefined || execution.run?.state === 'running'
        || text === '' || text.length > 8192 || !Number.isSafeInteger(maxGoalRounds) || maxGoalRounds < 1 || maxGoalRounds > GOAL_ROUND_LIMIT
        || (goal !== null && goal.phase !== 'complete')) return undefined
      const now = Date.now()
      goal = { id: `goal-${randomUUID()}`, revision: 1, objective: text, phase: 'active', activation: 'disarmed',
        roundsStarted: 0, maxGoalRounds, createdAt: now, updatedAt: now }
      persistCapabilities()
      if (!await refreshCapabilities() || goal === null) return undefined
      return { id: goal.id, revision: goal.revision }
    },
    async goalEdit(ref, objective): Promise<CodingGoalView | undefined> {
      const text = objective.trim()
      if (disposed || status.status !== 'ready' || runtime.handle === undefined || refreshingResources || compacting
        || goal === null || goal.id !== ref.id || goal.revision !== ref.revision || text === '' || text.length > 8192
        || goal.phase === 'complete') return undefined
      goal = { ...goal, objective: text, revision: goal.revision + 1, updatedAt: Date.now(), activation: 'disarmed' }
      persistCapabilities()
      if (!await refreshCapabilities()) return undefined
      return goal ?? undefined
    },
    async goalPause(ref): Promise<CodingGoalView | undefined> {
      if (disposed || status.status !== 'ready' || runtime.handle === undefined || compacting
        || goal === null || goal.id !== ref.id || goal.revision !== ref.revision || goal.phase !== 'active') return undefined
      goal = { ...goal, phase: 'paused', activation: 'disarmed', revision: goal.revision + 1, updatedAt: Date.now() }
      persistCapabilities()
      notify()
      return goal ?? undefined
    },
    async goalResume(ref): Promise<CodingGoalView | undefined> {
      if (disposed || status.status !== 'ready' || runtime.handle === undefined || refreshingResources || compacting
        || goal === null || goal.id !== ref.id || goal.revision !== ref.revision || goal.phase === 'complete') return undefined
      if (goal.roundsStarted >= goal.maxGoalRounds) return undefined
      const { blockedReason: _old, ...current } = goal
      goal = { ...current, phase: 'active', activation: 'disarmed', revision: goal.revision + 1, updatedAt: Date.now() }
      persistCapabilities()
      if (!await refreshCapabilities()) return undefined
      return goal ?? undefined
    },
    async goalClear(ref): Promise<{ id: string; revision: number } | undefined> {
      if (disposed || status.status !== 'ready' || runtime.handle === undefined || refreshingResources || compacting
        || goal === null || goal.id !== ref.id || goal.revision !== ref.revision) return undefined
      const cleared = { id: goal.id, revision: goal.revision + 1 }
      goal = null
      persistCapabilities()
      if (!await refreshCapabilities()) return undefined
      return cleared
    },
    async setPlanMode(active): Promise<boolean> {
      if (execution.finalizing()) await execution.settleFinalizing()
      if (disposed || status.status !== 'ready' || runtime.handle === undefined || refreshingResources || compacting || execution.turnStarting || execution.turn !== undefined || execution.finalizing() || execution.run?.state === 'running') return false
      if (planMode === active) return true
      planMode = active
      persistCapabilities()
      return refreshCapabilities()
    },
    async answerQuestion(input) { return questions.answer(input) },
    async cancelQuestion(ref) {
      const row = questions.views().find(question => question.questionId === ref.questionId)
      if (row?.turnId !== ref.turnId || row.callId !== ref.callId || row.revision !== ref.revision) return false
      return questions.close(ref.questionId, 'cancelled')
    },
    async codingQuery(query, trustedWorkspaces, signal) {
      if (query.kind === 'skills') {
        const handle = runtime.handle
        if (disposed || handle === undefined) return { kind: 'error', code: 'unavailable', message: 'No active Pi session.' }
        if (query.refresh) {
          if (status.status !== 'ready' || refreshingResources || compacting || execution.turnStarting || execution.turn !== undefined || execution.run?.state === 'running') {
            return { kind: 'error', code: 'unavailable', message: '会话空闲时才能刷新技能资源。' }
          }
          refreshingResources = true
          try { await handle.refreshResources() }
          catch { return { kind: 'error', code: 'unavailable', message: '刷新技能资源失败。' } }
          finally { refreshingResources = false }
          if (disposed || runtime.handle !== handle) return { kind: 'error', code: 'unavailable', message: '会话已切换，未更新技能目录。' }
        }
        return { kind: 'skills', ...handle.skillCatalog(), ...(query.refresh ? {
          promptTemplates: handle.promptTemplateCatalog(),
        } : {}) }
      }
      const result = await queryCodingSessions(trustedWorkspaces, query, signal === undefined ? undefined : { signal })
      // Paged history can carry `workspace/changes` events older than the live
      // snapshot tail; teach the recorder their sequences before the card asks
      // for the matching summaries.
      if (result.kind === 'history' && query.kind === 'history') {
        execution.changes(query.sessionId ?? query.context.sessionId)?.noteSequences(result.records)
      }
      return result
    },
    updateQueue(itemId, action): Promise<{ accepted: true } | { code: 'session/queue-item-not-found' | 'session/steer-unavailable' | 'session/update-queue-failed' }> {
      return queue.serialize(async () => {
      const handle = runtime.handle
      if (disposed || status.status !== 'ready' || handle === undefined) return { code: 'session/update-queue-failed' }
      if (queue.submissionRecovery !== undefined || ((queue.recovery?.status === 'failed' || queue.recovery?.status === 'rebuilding') && queue.recovery.acknowledgedAt === undefined)) return { code: 'session/update-queue-failed' }
      const id = [...queue.durableQueue].find(([, value]) => itemId === 's:' + value.token)?.[0]
      if (id !== undefined && queue.submissions !== undefined) {
        const row = queue.submissions.find(id)!
        try {
          if (action.type === 'remove') {
            queue.submissions.discard(row)
          } else {
            const payload = queue.submissions.payload(row)
            if (action.type === 'edit') {
              handle.normalizeSkillCommand(action.text)
              const attachment = payload.attachment
              const boardImportPath = presetFor(runtime.id).id === 'mcu' ? boardImportPathFromText(action.text) : undefined
              queue.submissions.edit(row, { text: action.text, ...(attachment === undefined ? {} : {
                attachment: { ...attachment, text: action.text + attachment.text.slice(payload.text.length), display: { ...attachment.display, text: action.text } },
              }), ...(boardImportPath === undefined ? {} : { boardImportPath }) })
              queue.durableQueue.set(id, { token: row.token, text: action.text })
              notify()
              return { accepted: true }
            }
            if (payload.attachment !== undefined || payload.boardImportPath !== undefined || !handle.session.isStreaming || payload.text.startsWith('/')) return { code: 'session/steer-unavailable' }
            queue.dispatched.add(id)
            handle.steerSubmission(payload.text, submissionIdentity(row))
            queue.durableSteering.set(id, { token: row.token, text: payload.text })
          }
          queue.durableQueue.delete(id)
          notify()
          return { accepted: true }
        } catch { return { code: 'session/update-queue-failed' } }
      }
      const index = queue.items.findIndex(item => item.id === itemId)
      if (index === -1) return { code: 'session/queue-item-not-found' }
      // Pi cannot remove just one Agent-core steering item. Legacy queue
      // reconstruction would clear the durable item as a side effect.
      if (queue.durableSteering.size > 0) return { code: 'session/update-queue-failed' }
      // 插话（steer）只在运行中可用：Pi 会把它投递到 steering 通道、先于下一轮 LLM。
      if (action.type === 'steer' && !(execution.run?.state === 'running' || execution.turn !== undefined)) return { code: 'session/steer-unavailable' }
      // 与 ThinkRail 一致的“排空 + 重建”算法：Pi 队列是纯文本、无 id，逐条 clearQueue 后按原顺序重投。
      if ((queue.recovery?.status === 'failed' || queue.recovery?.status === 'rebuilding') && queue.recovery.acknowledgedAt === undefined) return { code: 'session/update-queue-failed' }
      const original = queue.items.map(item => ({ ...item }))
      queue.rebuildingQueue = true
      try {
        const result = await rebuildCodingQueue(original, { itemId, action }, {
          persist: record => { handle.appendMetadata(QUEUE_RECOVERY_METADATA, record); queue.recovery = record },
          clear: () => { handle.session.clearQueue() },
          enqueue: async item => { if (item.lane === 'steer') await handle.session.steer(item.text); else await handle.session.followUp(item.text) },
          actual: () => ({ steering: handle.session.getSteeringMessages(), followUp: handle.session.getFollowUpMessages() }),
        })
        queue.recovery = result.recovery
        if (!result.accepted) {
          if (goal?.activation === 'armed') { goal = { ...goal, activation: 'disarmed' }; persistCapabilities() }
          return { code: 'session/update-queue-failed' }
        }
        return { accepted: true }
      } catch {
        if (goal?.activation === 'armed') { goal = { ...goal, activation: 'disarmed' }; persistCapabilities() }
        return { code: 'session/update-queue-failed' }
      } finally {
        queue.rebuildingQueue = false
        queue.sync(handle.session.getSteeringMessages(), handle.session.getFollowUpMessages())
        notify()
      }
      })
    },
    acknowledgeQueueRecovery(input): Promise<boolean> {
      return queue.serialize(async () => {
        const handle = runtime.handle
        if (disposed || status.status !== 'ready' || handle === undefined) return false
        if (queue.submissionRecovery?.id === input.recoveryId) {
          try {
            if (!queue.submissions?.acknowledge(input)) return false
            queue.submissionRecovery = queue.submissions.recovery()
            notify()
            await drainDurableQueue()
            return true
          } catch { return false }
        }
        const acknowledged = acknowledgeCodingQueueRecovery(queue.recovery, input, Date.now())
        if (acknowledged === undefined) return false
        try { handle.appendMetadata(QUEUE_RECOVERY_METADATA, acknowledged) }
        catch { return false }
        queue.recovery = acknowledged
        notify()
        await drainDurableQueue()
        return true
      })
    },
    compactContextOutcome,
    async compactContext(instructions?: string): Promise<boolean> {
      return (await compactContextOutcome(instructions)) === 'compacted'
    },
    async terminalOpen(): Promise<{ id: string }> {
      const view = terminal?.open()
      return { id: view?.id ?? '' }
    },
    async terminalInput(data: string): Promise<boolean> {
      return terminal?.input(data) ?? false
    },
    async terminalResize(cols: number, rows: number): Promise<boolean> {
      return terminal?.resize(cols, rows) ?? false
    },
    async terminalClose(): Promise<boolean> {
      return terminal?.close() ?? false
    },
    async searchFiles(query: string, path?: string): Promise<{ matches: readonly string[]; truncated: boolean }> {
      return searchWorkspace(workspaceRoot, query, path ?? '.')
    },
    async listModels(): Promise<readonly { providerId: string; modelId: string; name: string }[]> {
      const runtime = binding?.runtime
      if (runtime !== undefined) {
        const models = runtime.getModels()
        if (models.length > 0) {
          return models.map((model) => ({
            providerId: String(model.provider),
            modelId: model.id,
            name: model.name ?? model.id,
          }))
        }
      }
      // 尚未装配模型：只返回已配置的单条，避免把“无目录”说成“没有模型可用”。
      return modelConfig === undefined
        ? []
        : [{ providerId: modelConfig.providerId, modelId: modelConfig.modelId, name: modelConfig.displayName ?? modelConfig.modelId }]
    },
    async providerStatus(): Promise<ProviderStatusReportView> {
      return listProviderStatus(await getProviderRuntime(), providerPaths)
    },
    async modelCatalog(): Promise<readonly import('@mcustudio/runtime-pi').ModelCatalogEntryView[]> {
      if (execution.finalizing()) await execution.settleFinalizing()
      refreshModelMetadata()
      return configuredCatalog()
    },
    async refreshModelCatalog(providerId?: string) {
      if (execution.finalizing()) await execution.settleFinalizing()
      const result = await refreshProviderCatalogs(await getProviderRuntime(), providerId === undefined ? {} : { providerId })
      refreshModelMetadata()
      return { models: await configuredCatalog(), aborted: result.aborted, failedProviders: result.failedProviders }
    },
    async setProviderApiKey(providerId: string, apiKey: string): Promise<boolean> {
      const saved = await setProviderApiKey(await getProviderRuntime(), providerId, apiKey)
      if (saved && status.status === 'idle' && runtime.handle === undefined && runtime.id !== '') {
        await lifecycle.switchTo(runtime.id)
      }
      return saved
    },
    async clearProviderCredential(providerId: string): Promise<boolean> {
      return clearProviderCredential(await getProviderRuntime(), providerId)
    },
    listCustomEndpoints(): readonly CustomEndpointView[] {
      return listCustomEndpoints(providerPaths)
    },
    saveCustomEndpoint(input: SaveCustomEndpointInput): CustomEndpointView {
      const saved = saveCustomEndpoint(providerPaths, input)
      // models.json 变了：让缓存的 provider runtime 下次读取前重建目录。
      providerRuntime = undefined
      return saved
    },
    removeCustomEndpoint(id: string): readonly CustomEndpointView[] {
      const next = removeCustomEndpoint(providerPaths, id)
      providerRuntime = undefined
      return next
    },
    async probeCustomEndpoint(baseUrl: string, apiKey?: string): Promise<import('@mcustudio/runtime-pi').CustomEndpointModelView[]> {
      return probeCustomEndpoint({ baseUrl, ...(apiKey === undefined ? {} : { apiKey }) })
    },
    knowledgeBinding() {
      return sessionKnowledge.view
    },
    async readCommandOutput(toolCallId: string): Promise<{ command: string; exitCode: number | null; stdout: string; stderr: string } | undefined> {
      const entry = commandOutputs.get(toolCallId)
      if (entry === undefined) return undefined
      return { command: entry.command, exitCode: entry.exitCode, stdout: entry.stdout, stderr: entry.stderr }
    },
    async turnChangesList(): Promise<CodingTurnChangesList> {
      return execution.changes(runtime.id)?.list() ?? { entries: [], hasUnavailable: false, truncated: false }
    },
    async turnChangesSummary(seq: number): Promise<CodingTurnChangesSummaryResult | undefined> {
      return execution.changes(runtime.id)?.summary(seq)
    },
    async turnChangesDiff(seq: number, index: number): Promise<CodingTurnChangesDiffResult | undefined> {
      return execution.changes(runtime.id)?.diff(seq, index)
    },
    async gitStatus() {
      const bounded = (text: string, max: number) => ({ text: text.slice(0, max), truncated: text.length > max })
      try {
        if (await gitInfoAttributesUnsafe(workspaceRoot)) throw new Error('repository info/attributes enables a filter driver')
        const attrArgs = await gitAttributeSourceArgs(workspaceRoot)
        if (attrArgs === undefined) throw new Error('git version does not support safe attribute isolation')
        const query = (args: string[], timeout: number, maxBuffer = 1024 * 1024) => execFileAsync('git', [
          ...GIT_GLOBAL_ARGS, ...attrArgs, ...args, '--', '.', ':(exclude).mcu-desktop/**',
        ], { cwd: workspaceRoot, timeout, windowsHide: true, maxBuffer, env: GIT_SAFE_ENV })
        const diffArgs = ['--relative', '--no-ext-diff', '--no-textconv', '--no-renames']
        const [status, diff, staged, untracked] = await Promise.all([
          query(['-c', 'status.relativePaths=true', 'status', '--short', '--no-renames', '-uall'], 5_000),
          query(['diff', ...diffArgs], 10_000),
          query(['diff', '--cached', ...diffArgs], 10_000),
          query(['ls-files', '--others', '--exclude-standard', '-z'], 5_000, 256 * 1024),
        ])
        const statusText = status.stdout.split(/\r?\n/u).filter(line => line !== '' && !internalChangePath(line.slice(3))).join('\n')
        const s = bounded(statusText, 64 * 1024), d = bounded(diff.stdout, 256 * 1024), st = bounded(staged.stdout, 256 * 1024), u = bounded(untracked.stdout, 64 * 1024)
        // Drop the final empty field (or a partial path when output was clipped); service state is not user content.
        const paths = u.text.split('\0').slice(0, -1)
        const validPaths = paths.filter(path => path.length > 0 && path.length <= MAX_PATH_CHARS && !internalChangePath(path))
        return { state: 'available' as const, status: s.text, diff: d.text, stagedDiff: st.text, untracked: validPaths, truncated: s.truncated || d.truncated || st.truncated || u.truncated || validPaths.length !== paths.length }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        const message = gitSnapshotErrorText(error)
        if (code === 'ENOENT' || /not recognized|not found/iu.test(message)) return { state: 'unavailable' as const, status: '', diff: '', stagedDiff: '', untracked: [], truncated: false, message: 'Git is unavailable.' }
        if (/not a git repository/iu.test(message)) return { state: 'not-repository' as const, status: '', diff: '', stagedDiff: '', untracked: [], truncated: false }
        return { state: 'failed' as const, status: '', diff: '', stagedDiff: '', untracked: [], truncated: false, message: 'Unable to read Git status.' }
      }
    },
    async previewRevert(): Promise<CodingChangePreview> {
      // 只等待结算扫描阶段；模型仍运行时立即返回当前状态和不可撤回原因，不能挂住面板刷新。
      const scanning = execution.turnEndScan
      if (scanning !== undefined) await scanning.catch(() => undefined)
      const context = revertContext()
      const baseline = execution.turnBaseline
      const current = await readGitWorktreeSnapshot(workspaceRoot)
      // 归类以回合结束快照为准；实时状态只用于验证文件工具路径现在是否仍可撤回。
      const classification = execution.turnEndSnapshot ?? current
      const scan = gitScanOf(baseline, classification)
      const baselineEntries = baseline?.state === 'available' ? baseline.entries : undefined
      const endEntries = classification.state === 'available' ? classification.entries : undefined
      const baselineIndex = baseline?.state === 'available' ? baseline.index : undefined
      const indexKnown = baseline !== undefined && baseline.state === 'available' && !baseline.indexTruncated
        && current.state === 'available' && !current.indexTruncated
      const headChanged = baseline?.state === 'available' && current.state === 'available'
        && (baseline.head ?? null) !== (current.head ?? null)
      let reason = headChanged ? '本轮期间创建了 Git 提交；撤回旧快照会与提交内容冲突，不能自动撤回。' : revertContextReason()
      let stale = false
      const files: CodingChangePreview['files'][number][] = []
      for (const path of execution.fileBackups.keys()) {
        const backup = execution.fileBackups.get(path)
        const conflicted = execution.fileConflicts.has(path)
        let revertible = false
        let blockedReason: string | undefined
        if (reason === undefined && !conflicted) {
          const expected = execution.fileAfterChanges.get(path)
          try {
            if (expected !== undefined) {
              // 目录只能恢复到“仍然不存在”的状态；若同路径后来变成文件，删除文件会丢失用户内容。
              revertible = backup === 'directory'
                ? expected === null && await matchesFileSnapshot(visiblePath(path), null)
                : await matchesFileSnapshot(visiblePath(path), expected)
            }
          } catch { /* 无法核对的内容按不可撤回处理 */ }
          if (!sameRevertContext(context)) { reason = '会话或文件快照已变化，请重新预览。'; stale = true; break }
        }
        const currentCode = current.state === 'available' ? current.entries.get(path) : undefined
        // `??` 是未跟踪文件，不属于暂存；索引可用时比较 mode:object:stage，识别已有 M 再次 git add 的漏报。
        // 索引不可确认时必须禁止候选路径自动撤回，不能用状态字母猜测“未暂存”。
        const stagedThisTurn = currentCode !== undefined && currentCode !== '??' && (
          indexKnown
            ? current.index.get(path) !== baselineIndex?.get(path)
            : true
        )
        if (revertible && stagedThisTurn) {
          revertible = false
          blockedReason = indexKnown
            ? '该文件的暂存区在本轮发生变化，撤回只恢复工作区会留下暂存内容，无法安全撤回。'
            : 'Git 索引过大或不可读，无法确认暂存状态，不能自动撤回。'
        }
        files.push({ path, revertible, origin: 'file-tool',
          ...(baselineEntries?.has(path) === true ? { preexisting: true } : {}),
          ...(revertible ? {} : { reason: blockedReason ?? (conflicted
            ? '该文件在两次文件工具修改之间被命令或外部操作改动，无法安全撤回。'
            : reason ?? '当前文件内容已变化或快照缺失。') }) })
      }
      if (stale) files.length = 0
      // 移动链是连通组：组内任一路径缺失或不可撤回，所有路径都不能单独删除或覆盖。
      if (!stale) {
        const positions = new Map<string, number>()
        for (let index = 0; index < files.length; index++) if (files[index]!.origin === 'file-tool') positions.set(files[index]!.path, index)
        for (const group of moveGroups()) {
          const members = group.flatMap(path => {
            const index = positions.get(path)
            return index === undefined ? [] : [{ index, file: files[index]! }]
          })
          if (members.length === 0) continue
          const blocked = members.length !== group.length || members.some(member => !member.file.revertible || execution.fileConflicts.has(member.file.path))
          if (!blocked) continue
          for (const { index, file } of members) {
            if (!file.revertible && file.reason !== undefined) continue
            files[index] = { ...file, revertible: false, reason: '移动组内有路径无法安全撤回。' }
          }
        }
      }
      // 结算快照中的其余路径只用于告知用户来源；只有 file-tool 快照可以自动撤回。
      if (!stale && endEntries !== undefined) {
        for (const path of endEntries.keys()) {
          if (execution.fileBackups.has(path) || internalChangePath(path)) continue
          const preexisting = baseline === undefined || baselineEntries?.has(path) === true
          files.push({ path, revertible: false, origin: preexisting ? 'preexisting' : 'turn-change',
            reason: preexisting ? '轮次开始前已有改动，不能自动撤回。'
              : baselineEntries === undefined ? '本轮 Git 基线不可用，无法确认改动来源，不能自动撤回。'
              : '该改动不是文件工具写入的，来源不明，不能自动撤回。' })
        }
      }
      const hasRevertible = files.some(file => file.origin === 'file-tool' && file.revertible)
      if (reason === undefined && !hasRevertible) {
        reason = execution.fileBackups.size === 0
          ? files.length === 0 ? '当前会话没有可信文件快照，重启后本轮快照不可恢复。' : '本轮没有可撤回的文件工具改动。'
          : '没有可撤回的文件工具改动；文件内容可能已变化或快照缺失。'
      }
      const { sessionId, turnId, permissionMode: mode, version } = context
      const revision = createHash('sha256').update(JSON.stringify({ sessionId, turnId, mode, version, files, scan })).digest('hex')
      return { revision, allowed: hasRevertible && reason === undefined, ...(reason === undefined ? {} : { reason }), files, scan }
    },
    async revertChanges(revision?: string) {
      const context = revertContext()
      const preview = await this.previewRevert()
      const fileToolFiles = preview.files.filter(file => file.origin === 'file-tool')
      const available = preview.allowed && sameRevertContext(context) && revertUnavailableReason() === undefined
      if (!available || revision === undefined || revision !== preview.revision) {
        return { reverted: [], conflicts: fileToolFiles.map(file => file.path), code: !available ? 'changes/revert-unavailable' : 'changes/revision-stale' }
      }
      const reverted: string[] = []
      const conflicts: string[] = []
      const restoreOne = (file: CodingChangePreview['files'][number]): void => {
        const backup = execution.fileBackups.get(file.path)
        const expectedAfter = execution.fileAfterChanges.get(file.path)
        if (backup === undefined || expectedAfter === undefined) throw new Error('snapshot missing')
        const absolute = visiblePath(file.path)
        if (backup === 'directory') mkdirSync(absolute)
        else if (backup === null) { if (expectedAfter !== null) rmSync(absolute) }
        else atomicWriteFile(absolute, backup)
        reverted.push(file.path)
        execution.changedFiles.delete(file.path)
      }
      const canRestore = (file: CodingChangePreview['files'][number]): boolean => {
        if (!file.revertible || execution.fileConflicts.has(file.path)) return false
        const backup = execution.fileBackups.get(file.path)
        const expectedAfter = execution.fileAfterChanges.get(file.path)
        if (backup === undefined || expectedAfter === undefined) return false
        if (backup === 'directory' && expectedAfter !== null) return false
        return matchesFileSnapshotForWrite(visiblePath(file.path), expectedAfter)
      }
      const handledGroups = new Set<string>()
      const groupFor = new Map<string, readonly string[]>()
      for (const group of moveGroups()) for (const path of group) groupFor.set(path, group)
      for (const file of preview.files) {
        // preexisting / turn-change 不属于文件工具快照，既不撤回也不当作待处理冲突。
        if (file.origin !== 'file-tool') continue
        const group = groupFor.get(file.path)
        if (group !== undefined) {
          const key = group[0]!
          if (handledGroups.has(key)) continue
          handledGroups.add(key)
          const members = group.map(path => preview.files.find(row => row.origin === 'file-tool' && row.path === path))
          if (members.some(member => member === undefined) || members.some(member => member !== undefined && !canRestore(member))) {
            for (const member of members) if (member !== undefined && !conflicts.includes(member.path)) conflicts.push(member.path)
            continue
          }
          try {
            // 组内先恢复所有源路径，再删除/恢复目标路径；任何一步失败都不遗漏其他路径的备份。
            for (const member of members) restoreOne(member!)
          } catch {
            for (const member of members) if (member !== undefined && !conflicts.includes(member.path)) conflicts.push(member.path)
          }
          continue
        }
        if (!canRestore(file)) { conflicts.push(file.path); continue }
        try { restoreOne(file) } catch { conflicts.push(file.path) }
      }
      if (conflicts.length === 0) {
        execution.clearFileSnapshots(true)
        execution.turnEndSnapshot = undefined
      } else {
        // 部分成功时只清掉已恢复路径，冲突路径保留首次备份供用户核对/重试，基线继续保留。
        for (const path of reverted) {
          execution.fileBackups.delete(path)
          execution.fileAfterChanges.delete(path)
          execution.fileConflicts.delete(path)
        }
        execution.fileSnapshotVersion += 1
      }
      notify()
      return { reverted, conflicts }
    },
    async dispose() {
      questions.closeAll('invalidated')
      if (disposed) return
      disposed = true
      sessionKnowledge.releaseTurnLease()
      attachmentsState.closeSession()
      approvals.cancelAll()
      try {
        await runtime.handle?.session.abort()
      } catch {
        // 关闭失败不阻塞清理
      }
      runtime.unsubscribe()
      await runtime.disposeJobs()
      terminal?.dispose()
      terminal = undefined
      runtime.disposeHandle()
      disposeModelBinding()
      await mcp?.close()
      mcp = undefined
      await execution.disposeAllChanges()
      listeners.clear()
    },
  }
}
