import { acknowledgeCodingQueueRecovery, rebuildCodingQueue, QUEUE_RECOVERY_METADATA } from './coding-queue-recovery.js'
import { CodingSubmissions, SUBMISSION_LIMIT, submissionDigest, type CodingSubmission } from './coding-submissions.js'
import { codingQueueRecoveryAt, type CodingChangePreview, type CodingQuestionRef, type CodingQuestionSubmission,
  type CodingQueueRecovery, type CodingQuery, type CodingQueryResult, type CodingTurnChangesDiff,
  type CodingTurnChangesSummary, type ApprovalView as ProtocolApprovalView, type CommandApprovalPolicy } from '@agent-desktop/desktop-protocol'
import { CodingQuestions, QUESTION_METADATA } from './coding-questions.js'
import { queryCodingSessions, type CodingQueryWorkspace } from './coding-session-queries.js'
import { MAX_PATH_CHARS, type ModelMetadataOverride } from '@agent-desktop/desktop-protocol'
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
  workspacePath,
  protectedWorkspaceName,
  searchWorkspace,
  transcriptOf,
  type BackgroundJobManager,
  type TranscriptMessage,
} from '@agent-desktop/agent-host'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { loadMcpConfig, mcpServerConfigHash, McpManager } from '@agent-desktop/mcp-client'
import { mcpServerTrusted, readMcpTrustGrants } from './mcp-trust.js'
import { isPathInside, optionalAbsolutePath } from '@agent-desktop/agent-host/path-safety'
import { workspaceIdForRoot } from '@agent-desktop/agent-host/workspace-identity'
import { resolveStateRoot } from './state-root.js'
import type { CodingApprovalDecision, CodingAttachmentError, CodingAttachmentStage, CodingAttachmentUpload, CodingImageBytes, CodingSubmissionError,
  CodingGoalView, CodingKnowledgeBindingView, CodingPermissionMode, CodingPromptAttachments, CodingQueueAction, CodingSettlementView, CodingTerminalView, CodingToolCallView, FileEntryView } from '@agent-desktop/desktop-protocol'
import {
  createModelBinding,
  defaultAgentDir,
  forkHostSession,
  openHostSession,
  readModelConfig,
  reconfigureModelMetadata,
  formatAgentStatus,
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
} from '@agent-desktop/runtime-pi'
import { BACKGROUND_COMMAND_TIMEOUT_MS, resolveExecutable, type SandboxEnforcement } from '@agent-desktop/sandbox'
import { persistModel, readPersistedModel } from './model-config.js'
import { isPermissionMode, readHostPreferences, readProjectResourceGrants, readSessionPermissionGrant, writeSessionPermissionGrant } from './preferences.js'
import { buildCodingSystemPromptForPreset, codingRuntimeContext } from './coding-system-prompt.js'
import { DEFAULT_AGENT_PRESET, agentPresetRoster, isAgentPresetId, resolveRequestedAgentPreset, resolveSavedAgentPreset, type AgentPresetDefinition } from './agent-presets/index.js'
import { createProjectHook } from './project-hooks.js'
import { resolveEmbeddedPython } from './embedded-python.js'
import { sessionFeedback } from './coding-feedback.js'
import type { CodingAgentPresetErrorCode, CodingFeedbackRequest, CodingFeedbackResult } from '@agent-desktop/desktop-protocol'
import { collectKnowledgeEvidence, type CodingKnowledgePin, type CodingKnowledgeRequest, type CodingKnowledgeResult } from '@agent-desktop/desktop-protocol'
import { executeBoundKnowledgeQuery, installedKnowledgePin, sameKnowledgePin } from './knowledge/bound-query.js'
import { SESSION_PROJECT_TOOL, sessionProjectTool } from './knowledge/session-project.js'
import { boardContext, sessionBoardTool } from './board/session-board.js'
import { netlistContext, previewSessionNetlist, sessionNetlistChunk, sessionNetlistTool, type SessionNetlist } from './board/session-netlist.js'
import { boardImportPathFromText, isBoardImportPath, type CodingBoardImportChunk } from '@agent-desktop/desktop-protocol'
import { readProjectBoard, type ProjectBoard } from './board/snapshot.js'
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
  type ClockInputs,
} from './knowledge/index.js'
import { removeStoredKnowledgeBinding } from './knowledge/session-binding.js'
import { CodingTerminalManager } from './coding-terminal.js'
import { latestStoredTodos, projectCodingMessages, restoreModelRetries, toolResultFields, toolViewArgs } from './coding-messages.js'
import { checkCodingClaims, type ToolRunEvidence } from './claim-guard.js'
import { buildGateReason, hasBuildEntry, isFlashCommand, isSourceEditTool, isSuccessfulBuild } from './build-gate.js'
import { requiresDeviceApproval } from './command-approval.js'
import { classifyCommand } from './command-operation.js'
import { buildCommandApproval, type BuildCommandApproval } from './build-command-approval.js'
import { createCodingSnapshotProjection } from './coding-snapshot-projection.js'
import { TurnChangesRecorder } from './turn-changes.js'
import { ATTACHMENT_METADATA, CodingAttachmentDrafts, committedImage, committedToolImage, restoreAttachmentMetadata, restoreLegacyImageMetadata, type PreparedAttachments } from './coding-attachments.js'
import {
  sessionFileFor,
  type HostService,
  type HostSnapshot,
  type SessionStatusView,
} from './service.js'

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

/** Failure returned when a preset cannot be applied to the current session. */
export type AgentPresetActionFailure = {
  readonly ok: false
  readonly code: CodingAgentPresetErrorCode
  readonly message: string
}
export type AgentPresetChangeResult = { readonly ok: true } | AgentPresetActionFailure

/** Coding 服务在通用 HostService 之上的必需能力。 */
const execFileAsync = promisify(execFile)

function permissionRank(mode: CodingPermissionMode): number {
  return mode === 'read-only' ? 0 : mode === 'workspace-write' ? 1 : 2
}

export interface CodingService extends HostService {
  decide(id: string, decision: CodingApprovalDecision): boolean
  boardImportChunk(id: string, index: number): CodingBoardImportChunk | undefined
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
  terminalOpen(): Promise<{ id: string }>
  terminalInput(data: string): Promise<boolean>
  terminalResize(cols: number, rows: number): Promise<boolean>
  terminalClose(): Promise<boolean>
  gitStatus(): Promise<{ state: 'available' | 'not-repository' | 'unavailable' | 'failed'; status: string; diff: string; stagedDiff: string; untracked: readonly string[]; truncated: boolean; message?: string }>
  searchFiles(query: string, path?: string): Promise<{ matches: readonly string[]; truncated: boolean }>
  readCommandOutput(toolCallId: string): Promise<{ command: string; exitCode: number | null; stdout: string; stderr: string } | undefined>
  listModels(): Promise<readonly { providerId: string; modelId: string; name: string }[]>
  modelCatalog(): Promise<readonly import('@agent-desktop/runtime-pi').ModelCatalogEntryView[]>
  providerStatus(): Promise<ProviderStatusReportView>
  setProviderApiKey(providerId: string, apiKey: string): Promise<boolean>
  clearProviderCredential(providerId: string): Promise<boolean>
  listCustomEndpoints(): readonly CustomEndpointView[]
  saveCustomEndpoint(input: SaveCustomEndpointInput): CustomEndpointView
  removeCustomEndpoint(id: string): readonly CustomEndpointView[]
  probeCustomEndpoint(baseUrl: string, apiKey?: string): Promise<import('@agent-desktop/runtime-pi').CustomEndpointModelView[]>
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
    // 非仓库仍要走到 git status 的“not a repository”判定；默认对象格式是 sha1。
    const text = gitSnapshotErrorText(error)
    return /not a git repository/iu.test(text) ? ['--attr-source', GIT_EMPTY_TREE.sha1!] : undefined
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

type GitSnapshotState = 'available' | 'not-repository' | 'unavailable' | 'failed'
interface GitWorktreeSnapshot {
  readonly state: GitSnapshotState
  readonly entries: ReadonlyMap<string, string>
  /** 归一化键对应的原始路径拼写，供 Windows 大小写不敏感比较后仍按真实文件名读取。 */
  readonly names?: ReadonlyMap<string, string>
  readonly index: ReadonlyMap<string, string>
  readonly truncated: boolean
  readonly indexTruncated: boolean
  /** 读取时的 HEAD 提交；用于识别轮次内产生的提交（撤回不能跨提交恢复）。 */
  readonly head?: string
  /** 工作区相对仓库根的前缀；用于把状态路径还原成 `rev:path`。 */
  readonly prefix?: string
  readonly message?: string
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
  const attrArgs = await gitAttributeSourceArgs(workspaceRoot)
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

interface CodingRunState {
  runId: string
  turnId?: string
  messageTurnId?: string
  settlement?: CodingSettlementView
  attachmentDisplay?: CodingPromptAttachments
  state: 'idle' | 'running' | 'cancelled' | 'failed'
  startedAt: number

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
  const discardSessionKnowledge = (id: string, store = openKnowledgeStore()): void => {
    const file = sessionFileFor(agentDir, id)
    rmSync(file, { force: true })
    removeStoredKnowledgeBinding(stateRoot, id)
    store?.removeReference(file, 'session')
  }
  const globalPromptDir = join(piAgentDir ?? defaultAgentDir(), 'prompts')
  const projectPromptDir = join(workspaceRoot, '.pi', 'prompts')
  const embeddedSkillsRoot = absoluteEnvPath(env, 'MCU_EMBEDDED_SKILLS_ROOT')
    ?? resolve(import.meta.dirname, '../resources/embeddedskills')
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
  let activeSessionId = sessions.has(config.sessionId) ? config.sessionId : (initialSessions[0]?.id ?? config.sessionId)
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
  const currentPreset = (): AgentPresetDefinition => presetFor(activeSessionId)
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
  let goal = sessionCapabilities.get(activeSessionId)?.goal ?? null
  let planMode = sessionCapabilities.get(activeSessionId)?.planMode ?? false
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
    sessionCapabilities.set(activeSessionId, { goal: goal === null ? null : { ...goal, activation: 'disarmed' }, planMode })
    writeCapabilities()
  }
  /** 权限只写工作区外的用户级授权文件，不进入工作区可伪造的能力文件。 */
  const recordSessionPermission = (mode: CodingPermissionMode): void => {
    grantedSessionPermissions.set(activeSessionId, mode)
    writeSessionPermissionGrant(workspaceRoot, workspaceId, activeSessionId, mode, env)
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
  let sessionFile = sessionFileFor(agentDir, activeSessionId)
  let knowledgeBindingView: CodingKnowledgeBindingView | undefined
  let activeKnowledgeSnapshot: KnowledgeSnapshot | undefined
  let activeKnowledgeLeaseProblem: string | undefined
  let activeKnowledgeClock: ClockInputs | undefined
  let legacyKnowledgeSnapshot: KnowledgeSnapshot | undefined
  let knowledgeTurnLease: (() => void) | undefined
  const releaseKnowledgeTurnLease = (): void => {
    const release = knowledgeTurnLease
    knowledgeTurnLease = undefined
    try { release?.() } catch { /* A stale lease is harmless; uninstall fails closed. */ }
  }
  const listeners = new Set<(snapshot: HostSnapshot) => void>()
  const commandApproval = (): CommandApprovalPolicy => readHostPreferences(workspaceRoot, env).defaultCommandApproval ?? 'auto'
  const approvals = new CodingApprovalGate(workspaceRoot, commandApproval, request => permissionMode === 'workspace-write' ? buildCommandApproval(
    workspaceRoot, request, embeddedSkillsRoot, trustedPathOf(env) ?? env.PATH ?? process.env.PATH ?? '',
  ) : undefined)
  let mcp: McpManager | undefined
  let commandOutputs = createCommandOutputStore({ root: join(stateRoot, 'outputs'), sessionId: activeSessionId })
  const toolCalls: Array<{ -readonly [K in keyof CodingToolCallView]: CodingToolCallView[K] }> = []
  const liveToolCalls = new Map<string, typeof toolCalls[number]>()
  const toolInputs = new Map<string, Pick<ToolRunEvidence, 'args' | 'operation'>>()
  let toolEvidence: ToolRunEvidence[] = []
  let claimGuardAttempts = 0
  let sourceChangedAfterBuild = false
  let transcript: TranscriptMessage[] = []
  const changedFiles = new Set<string>()
  /** Per-session changed-file summaries; like DSH they live until the Session or Host is disposed. */
  const turnChangeRecorders = new Map<string, TurnChangesRecorder>()
  const turnChangesFor = (sessionId: string): TurnChangesRecorder => {
    let recorder = turnChangeRecorders.get(sessionId)
    if (recorder === undefined) {
      const root = workspaceRoot
      recorder = new TurnChangesRecorder({
        readBlob: (rev, path, prefix) => readGitBlob(root, prefix, rev, path),
        warn: message => { console.warn(message) },
      })
      turnChangeRecorders.set(sessionId, recorder)
    }
    return recorder
  }
  const disposeTurnChanges = (sessionId: string): void => {
    const recorder = turnChangeRecorders.get(sessionId)
    if (recorder === undefined) return
    turnChangeRecorders.delete(sessionId)
    void recorder.dispose()
  }
  const fileBackups = new Map<string, Buffer | null | 'directory'>()
  const fileAfterChanges = new Map<string, Buffer | null>()
  const fileConflicts = new Set<string>()
  const movePairs: Array<{ from: string; to: string }> = []
  let fileSnapshotVersion = 0
  /** 每轮 submit 开始时的 Git 工作区状态；非 Git 工作区也可能是 unavailable/not-repository。 */
  let turnBaseline: GitWorktreeSnapshot | undefined
  /** 轮次结算时的 Git 工作区快照；用于固定本轮改动归类，后续刷新不能把它改成“本轮出现”。 */
  let turnEndSnapshot: GitWorktreeSnapshot | undefined
  const clearFileSnapshots = (keepBaseline = false): void => {
    fileSnapshotVersion += 1
    fileBackups.clear()
    fileAfterChanges.clear()
    fileConflicts.clear()
    movePairs.length = 0
    // 撤回只结束本轮快照；保留基线和结算快照，面板刷新后仍能正确归类。
    if (!keepBaseline) {
      turnBaseline = undefined
      turnEndSnapshot = undefined
    }
  }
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
    for (const pair of movePairs) { parent.set(pair.from, parent.get(pair.from) ?? pair.from); parent.set(pair.to, parent.get(pair.to) ?? pair.to); union(pair.from, pair.to) }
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
  let session: HostSessionHandle | undefined
  let unsubscribeEvents: (() => void) | undefined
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
  let run: CodingRunState | undefined
  /** Pi's turn id for the active user message; `run.messageTurnId` is the message id. */
  let activeTurnKey: string | undefined
  const runIsRunning = (): boolean => run?.state === 'running'
  let started = false
  let disposed = false
  let streamingAssistant = ''
  let history: readonly HostMessageEntry[] = []
  /** Completed top-level turns in the active Pi session; the next prompt is one more. */
  let historyTurnCount = 0
  let modelRetries = restoreModelRetries([])
  const attachmentDrafts = new CodingAttachmentDrafts()
  let attachmentMetadata = new Map<string, CodingPromptAttachments>()
  let backgroundJobs: BackgroundJobManager | undefined
  const projectSnapshot = createCodingSnapshotProjection()
  const supportsImages = () => session?.session.model?.input.includes('image') === true
  let streamingMessage: Extract<HostMessageEntry['message'], { role: 'assistant' }> | undefined
  let lastError: string | undefined
  let turn: Promise<void> | undefined
/** 回合结束后的清理；不计入“仍在执行”，但 prompt 要等它完成再返回。 */
let turnEnding: Promise<void> | undefined
/** 仅在结算扫描 Git 结束快照期间存在；运行中的模型回合不设置。 */
let turnEndScan: Promise<void> | undefined
/**
 * Serializes first-turn submission with preset changes. The gate is held until
 * the first run is committed or the preparation fails, so a preset rebuild and
 * a prompt cannot interleave between validation and Pi session creation.
 */
let firstTurnQueue: Promise<void> = Promise.resolve()
const acquireFirstTurnGate = async (): Promise<() => void> => {
  let release!: () => void
  const slot = new Promise<void>((resolve) => { release = resolve })
  const previous = firstTurnQueue
  firstTurnQueue = slot
  await previous
  return release
}
/** 仅在 `turn` 已清空、结算清理尚未完成的阶段为真；运行中的回合不设置。 */
const finalizing = (): boolean => turn === undefined && turnEnding !== undefined
const settleFinalizing = async (): Promise<void> => {
  if (!finalizing()) return
  const ending = turnEnding
  if (ending !== undefined) await ending.catch(() => undefined)
}
  /** 新轮次正在捕获 Git 基线；此时不能把 run 标成 running，也不能接收下一条消息。 */
  let turnStarting = false
  /** 等待基线期间到达的停止请求；基线结束后必须让本次提交失效。 */
  let pendingTurnStart: { aborted: boolean } | undefined
  let capabilitiesRefreshPending = false
  let compacting = false
  let refreshingResources = false
  /** A preset rebuild is in progress; do not publish the candidate before its index commit. */
  let presetChanging = false
  let turnFailure: unknown
  /**
   * Pi 队列（运行中发送的 followUp / steer 消息）的镜像，供 DSH 队列条渲染与 updateQueue 定位。
   * 来自 Pi 的 `queue_update` 事件；字符串无 id，这里以通道、同文本序号与摘要构造有界稳定 id。
   */
  const questions = new CodingQuestions(rows => { session?.appendMetadata(QUESTION_METADATA, rows) }, question => {
    if (question.status === 'cancelled') {
      if (goal?.activation === 'armed') { goal = { ...goal, activation: 'disarmed' }; persistCapabilities() }
      void session?.session.abort()
    }
    notify()
  })
  let queueItems: { id: string; text: string; lane: 'follow-up' | 'steer' }[] = []
  let queueRecovery: CodingQueueRecovery | undefined
  let submissions: CodingSubmissions | undefined
  let sessionNetlist: { sessionId: string; draft: SessionNetlist } | undefined
  const activeNetlist = () => sessionNetlist?.sessionId === activeSessionId && !disposed ? sessionNetlist.draft : undefined
  let submissionRecovery: CodingQueueRecovery | undefined
  /** An unreadable submission journal must keep the preset locked (fail closed). */
  let submissionJournalBroken = false
  const durableQueue = new Map<string, { token: string; text: string }>()
  const dispatchedSubmissions = new Set<string>()
  const durableSteering = new Map<string, { token: string; text: string }>()
  let cancelPendingSubmissions = false
  let rebuildingQueue = false
  let queueOperations: Promise<void> = Promise.resolve()
  const serializeQueueOperation = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = queueOperations.then(operation, operation)
    queueOperations = result.then(() => undefined, () => undefined)
    return result
  }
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
    const contextUsage = session?.contextUsage()
    const modelApi = modelConfig?.api ?? binding?.model.api
    const activeEntry = sessions.get(activeSessionId)
    const activePresetProblem = savedPresetProblem(activeEntry)
    const runState = run?.state === 'running'
      ? 'running'
      : run?.state === 'cancelled'
        ? 'cancelled'
        : run?.state === 'failed'
          ? 'failed'
          : 'idle'
    const turnChanges = turnChangeRecorders.get(activeSessionId)
    const { messages, journal } = projectSnapshot([
      history, streamingMessage, runState === 'running', liveToolCalls.values(), attachmentMetadata, modelRetries, supportsImages(),
    ], {
      ...(runState === 'running' && run?.turnId !== undefined ? { activeTurnId: run.turnId } : {}),
      ...(runState === 'running' && activeTurnKey !== undefined ? { activeMessageTurnId: activeTurnKey } : {}),
      ...(turnChanges === undefined ? {} : { changesByTurnId: turnChanges.changedTurns, changesRevision: turnChanges.revision }),
    })
    turnChanges?.noteSequences(journal.records)
    const todos = session === undefined ? undefined : latestStoredTodos(session.readMetadata('desktop.todos'))
    const agentStatus = formatAgentStatus({
      permission: permissionMode,
      planMode,
      changedFiles: [...changedFiles],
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
    const visibleRecovery = queueRecovery?.status === 'failed' && queueRecovery.acknowledgedAt === undefined
      ? queueRecovery : submissionRecovery ?? queueRecovery
    const visibleQueue = [...[...durableSteering].map(([requestId, { token, text }]) => ({ id: 's:' + token, requestId, text, lane: 'steer' as const })),
      ...queueItems, ...[...durableQueue].map(([requestId, { token, text }]) => ({ id: 's:' + token,
      text, requestId, lane: 'follow-up' as const }))]
    const boardImport = activeNetlist()?.view
    return {
      connected: true,
      runState,
      enforcement: {
        mode: enforcementSummary.mode,
        level: enforcementSummary.level,
        reasons: [...enforcementSummary.reasons],
      },
      pending: approvals.views().map((view) => ({ ...view, runId: run?.runId ?? config.runId })),
      changedFiles: [...changedFiles],
      mcp: mcp?.health() ?? [],
      session: { ...status },
      recovery: { orphanRuns: [], unknownExecutions: [] },
      transcript: [...transcript],
      coding: {
        workspaceRoot,
        workspaceId,
        sessionId: activeSessionId,
        ...(boardImport === undefined ? {} : { boardImport }),
        ...(runState === 'running' && run?.turnId !== undefined ? { activeTurnId: run.turnId } : {}),
        ...(runState === 'running' && activeTurnKey !== undefined ? { activeMessageTurnId: activeTurnKey } : {}),
        // A settlement exists as soon as the model loop ends, but the Host still
        // records changes and refreshes model capabilities. Publish it with the
        // first idle view so observers cannot act on a half-finalized turn.
        ...(run?.settlement === undefined || runState === 'running' ? {} : { settlement: run.settlement }),
        ...(modelConfig === undefined
          ? {}
          : {
              model: {
                providerId: modelConfig.providerId,
                modelId: modelConfig.modelId,
                reasoningEfforts: binding?.thinkingLevels ?? [],
                ...(explicitReasoning(session) === undefined ? {} : { reasoningEffort: explicitReasoning(session)! }),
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
        questions: questions.views(),
        submissionReceipts: true,
        toolCalls: toolCalls.map((call) => ({ ...call })),
        messages: messagesWithStatus,
        journal,
        sessions: [...sessions.values()].map(({ agentPresetRaw: _raw, ...row }) => row),
        ...(activeEntry?.agentPreset === undefined ? {} : { agentPreset: activeEntry.agentPreset }),
        ...(activePresetProblem === undefined && activeEntry?.agentPreset === undefined
          ? { agentPreset: DEFAULT_AGENT_PRESET } : {}),
        agentPresets: agentPresetRoster(),
        agentPresetLocked: history.length > 0 || turnStarting || turn !== undefined || run?.state === 'running' || presetChanging || submissions?.pending === true || submissionJournalBroken,
        agentPresetReusable: startupBlankId !== undefined && !startupBlankClaimed && activeSessionId === startupBlankId
          && session !== undefined && status.status === 'ready'
          && history.length === 0 && !turnStarting && turn === undefined && run?.state !== 'running' && !compacting
          && !refreshingResources && !finalizing() && !presetChanging && submissions?.pending !== true
          && !submissionJournalBroken
          && durableQueue.size === 0 && activeEntry?.blank !== false && activePresetProblem === undefined,
        ...(activePresetProblem === undefined ? {} : { agentPresetBroken: activePresetProblem }),
        ...(knowledgeBindingView === undefined ? {} : { knowledgeBinding: knowledgeBindingView }),
        ...(contextUsage === undefined ? {} : { contextUsage: {
          ...contextUsage,
          percent: contextUsage.percent === null ? null : Math.min(100, Math.max(0, Math.round(contextUsage.percent))),
        } }),
        ...(compacting ? { compacting: true } : {}),
        goal,
        planMode,
        ...(todos === undefined ? {} : { todos }),
        ...(terminal?.view() === undefined ? {} : { terminal: terminal?.view() as CodingTerminalView }),
        ...(streamingAssistant === '' ? {} : { streamingText: streamingAssistant }),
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
    const row = identity === undefined ? undefined : submissions?.find(identity.requestId)
    if (row === undefined || submissions === undefined || identity?.sessionId !== activeSessionId || row.token !== identity.token || row.state === 'consumed') return
    saveSubmissionAttachment(row, entry, handle)
    submissions.reconcile(row, entry)
    dispatchedSubmissions.delete(row.requestId)
    durableSteering.delete(row.requestId)
    submissionRecovery = submissions.recovery()
  }
  const saveSubmissionAttachment = (row: NonNullable<ReturnType<CodingSubmissions['find']>>, entry: HostMessageEntry, handle: HostSessionHandle): void => {
    if (attachmentMetadata.has(entry.id)) return
    let display: CodingPromptAttachments | undefined
    try { display = submissions?.payload(row)?.attachment?.display } catch { /* Pi retains any embedded bytes. */ }
    if (display !== undefined) {
      handle.appendMetadata(ATTACHMENT_METADATA, { messageId: entry.id, display })
      attachmentMetadata.set(entry.id, display)
    }
  }
  /**
   * Pi 队列字符串 → 稳定 id 的队列镜像（steering 先于 followUp，与 Pi 投递顺序一致）。
   * id 由「通道 + 文本 + 同文本序号」确定性派生，使 clearQueue/重投后的 queue_update 仍得到
   * 相同 id，前端在编辑/删除/插话期间保持稳定定位。
   */
  const syncQueue = (steering: readonly string[], followUp: readonly string[]): void => {
    const next: { id: string; text: string; lane: 'follow-up' | 'steer' }[] = []
    const seen = new Map<string, number>()
    const take = (text: string, lane: 'follow-up' | 'steer') => {
      const key = `${lane}\u0000${text}`
      const occurrence = seen.get(key) ?? 0
      seen.set(key, occurrence + 1)
      const digest = createHash('sha256').update(text).digest('hex').slice(0, 32)
      next.push({ id: `q:${lane}:${occurrence}:${digest}`, text, lane })
    }
    for (const text of steering) take(text, 'steer')
    for (const text of followUp) take(text, 'follow-up')
    queueItems = next
  }
  const updateSessionSummary = () => {
    const entry = sessions.get(activeSessionId)
    if (entry === undefined) return
    const createdAt = entry.createdAt ?? Date.now()
    const updatedAt = history.reduce((latest, row) => Math.max(latest,
      'timestamp' in row.message && typeof row.message.timestamp === 'number' ? row.message.timestamp : 0), entry.updatedAt ?? createdAt)
    const blank = history.length === 0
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
    const handle = session
    const current = binding
    if (disposed || status.status !== 'ready' || handle === undefined || current === undefined
      || refreshingResources || compacting || turnStarting || turn !== undefined || finalizing() || run?.state === 'running') return
    const override = currentModelOverrides()(current.config.providerId, current.config.modelId)
    if (JSON.stringify(current.config.metadataOverride) === JSON.stringify(override)) return
    const next = reconfigureModelMetadata(current, override)
    if (!handle.updateModelMetadata(next.model)) return
    binding = next
    handle.session.setThinkingLevel(resolvedReasoning(handle) as Parameters<HostSessionHandle['session']['setThinkingLevel']>[0])
    notify()
  }
  /** 装配模型 binding；无凭据时回退到目录里已配置凭据的模型，仍失败才保留未配置原因。 */
  const bindModel = async (next: ModelProviderConfig, allowFallback = true): Promise<boolean> => {
    binding?.dispose()
    binding = undefined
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
      const handle = session
      queueMicrotask(() => {
        if (session !== handle || handle === undefined) return
        history = handle.messageHistory()
        modelRetries = restoreModelRetries(eventStore?.read(activeSessionId) ?? [])
        notify()
      })
      return
    }
    if (event.type === 'tool_execution_start') {
      const { toolCallId: id, toolName: name } = event
      const input = event.args ?? {}
      const args = toolViewArgs(name, input)
      const index = toolCalls.findIndex((call) => call.id === id)
      const call = { id, name, status: 'running' as const, args }
      if (index === -1) toolCalls.push(call)
      else toolCalls[index] = call
      liveToolCalls.set(id, call)
      toolInputs.set(id, name === 'exec_command'
        ? { args: input, operation: classifyCommand(input, workspaceRoot).kind }
        : { args })
      notify()
      return
    }
    if (event.type === 'tool_execution_update') {
      const call = liveToolCalls.get(event.toolCallId)
      if (call !== undefined) {
        call.args = toolViewArgs(call.name, event.args ?? call.args)
        Object.assign(call, toolResultFields(event.partialResult, false, false, event.toolCallId), { status: 'running' })
      }
      notify()
      return
    }
    if (event.type === 'tool_execution_end') {
      const call = liveToolCalls.get(event.toolCallId)
      const fields = toolResultFields(event.result, event.isError, false, event.toolCallId)
      if (call !== undefined) Object.assign(call, fields)
      const input = toolInputs.get(event.toolCallId) ?? { args: {} }
      const evidence: ToolRunEvidence = {
        tool: event.toolName,
        ...input,
        status: fields.status,
        ...(fields.exitCode === undefined ? {} : { exitCode: fields.exitCode }),
        ...(fields.result === undefined ? {} : { output: fields.result }),
      }
      toolEvidence.push(evidence)
      if (isSourceEditTool(event.toolName)) sourceChangedAfterBuild = true
      if (isSuccessfulBuild(evidence, workspaceRoot)) sourceChangedAfterBuild = false
      toolInputs.delete(event.toolCallId)
      notify()
      return
    }
    if (event.type === 'message_start' || event.type === 'message_update') {
      if (event.message.role !== 'assistant') return
      streamingMessage = event.message
      if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
        streamingAssistant += event.assistantMessageEvent.delta
      }
      notify()
      return
    }
    if (event.type === 'message_end') {
      const handle = session
      if (handle === undefined) return
      const { message } = event
      // Pi emits message_end immediately before appending the entry to the active branch.
      queueMicrotask(() => {
        if (session !== handle) return
        history = handle.messageHistory()
        updateSessionSummary()
        if (message.role === 'user' && run?.state === 'running') {
          const persisted = history.at(-1)
          if (persisted?.message.role === 'user') {
            run.messageTurnId = persisted.id
            activeTurnKey = projectCodingMessages([persisted], undefined, false, [])[0]?.turnId
            try { reconcileSubmission(persisted, handle) }
            catch { status = { ...status, error: '无法保存提交回执；重试时将核对会话记录。' } }
            if (run.attachmentDisplay !== undefined) {
              const display = run.attachmentDisplay
              delete run.attachmentDisplay
              attachmentMetadata.set(persisted.id, display)
              try { handle.appendMetadata(ATTACHMENT_METADATA, { messageId: persisted.id, display }) }
              catch { status = { ...status, error: 'Attachment display metadata could not be saved' } }
            }
          }
        }
        if (message.role === 'toolResult') liveToolCalls.delete(message.toolCallId)
        if (message.role === 'assistant') {
          const text = toolText(message)
          if (text !== '') transcript = [...transcript, { role: 'assistant', text }]
          streamingMessage = undefined
          streamingAssistant = ''
        }
        notify()
      })
      return
    }
    if (event.type === 'agent_start') {
      if (run !== undefined) run.state = 'running'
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
      if (rebuildingQueue) return
      syncQueue(event.steering, event.followUp)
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
    if (preset.capabilities.knowledge === 'none') return { status: 'unavailable', sessionId: activeSessionId, skills: [] }
    if (activeSessionId === startupBlankId && !startupBlankClaimed) {
      return { status: 'preview', sessionId: activeSessionId, skills: [] }
    }
    try {
      return knowledgeBindingViewFromSnapshot(captureKnowledgeSnapshot(workspaceRoot), activeSessionId)
    } catch (error) {
      return { status: 'unbound', sessionId: activeSessionId, skills: [], problem: errorText(error) }
    }
  }

  type PreparedKnowledgeSession = { handle: HostSessionHandle; activate(): void; dispose(): void }
  type PendingKnowledge = { snapshot: KnowledgeSnapshot; leasedSkills: readonly KnowledgeSkillPin[]; problem: string | undefined }
  const open = async (presetOverride?: AgentPresetDefinition, pending?: PendingKnowledge): Promise<PreparedKnowledgeSession | undefined> => {
    let preparing = pending !== undefined
    if (!preparing) {
      resetEnforcementSummary()
      knowledgeBindingView = undefined
    }
    const preset = presetOverride ?? presetFor(activeSessionId)
    const knowledgeEnabled = preset.capabilities.knowledge !== 'none'
    const startupPreview = activeSessionId === startupBlankId && !startupBlankClaimed
    if (binding === undefined) {
      knowledgeBindingView = knowledgeBindingForDisplay(preset)
      return
    }
    if (!preparing) loadPermission(activeSessionId)
    const executionMode = permissionMode
    const executionPlanMode = planMode
    const executionModelId = binding.model.id
    const canMutate = executionMode !== 'read-only' && !executionPlanMode
    const embeddedSkills = preset.capabilities.embeddedSkills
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
      nextKnowledgeBinding = { status: 'unavailable', sessionId: activeSessionId, skills: [] }
    } else if (startupPreview && !preparing) {
      nextKnowledgeBinding = { status: 'preview', sessionId: activeSessionId, skills: [] }
    } else if (knowledgeSnapshot !== undefined) {
      nextKnowledgeBinding = knowledgeBindingViewFromSnapshot(knowledgeSnapshot, activeSessionId, knowledgeProblem)
    } else {
      nextKnowledgeBinding = {
        status: 'unbound',
        sessionId: activeSessionId,
        skills: [],
        ...(knowledgeProblem === undefined ? {} : { problem: knowledgeProblem }),
      }
    }
    if (!preparing) {
      knowledgeBindingView = nextKnowledgeBinding
      activeKnowledgeSnapshot = knowledgeSnapshot
      activeKnowledgeLeaseProblem = undefined
      activeKnowledgeClock = knowledgeSnapshot?.part === undefined || knowledgeSnapshot.packageName === undefined
        ? undefined
        : readProjectClockInputs(workspaceRoot, knowledgeSnapshot.part, knowledgeSnapshot.packageName)
    }
    const writeTools = new Set(['write_file', 'edit_file', 'move_file', 'delete_file', 'exec_command', 'update_goal', SESSION_PROJECT_TOOL])
    const allowsTool = (name: string): boolean => {
      if (!writeTools.has(name) && !name.startsWith('mcp__')) return true
      return !disposed && canMutate && !planMode && !cancelPendingSubmissions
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
      const selectedTemplate = session === handle && !disposed ? project?.readTemplateSkill(name, path) : undefined
      if (selectedTemplate !== undefined) return selectedTemplate
      const installedTemplate = session === handle && !disposed ? readProjectTemplateSkill(name, path) : undefined
      if (installedTemplate !== undefined) return installedTemplate
      if (knowledgeStore === undefined || session !== handle || disposed) return undefined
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
    const documentPins = availableKnowledgePins.length === 0 ? undefined : () => availableKnowledgePins
    let offeredGoal: Pick<CodingGoalView, 'id' | 'revision'> | null = null
    let boardTurn: { id: string; board: ProjectBoard } | undefined
    mkdirSync(dirname(sessionFile), { recursive: true })
    eventStore = eventStore ?? SemanticEventStore.open(join(stateRoot, 'events'))
    let preparedJobs: BackgroundJobManager | undefined
    const handle = await openHostSession({
      cwd: workspaceRoot,
      agentDir,
      resourceAgentDir: piAgentDir !== undefined ? piAgentDir
        : existsSync(defaultAgentDir()) ? defaultAgentDir() : agentDir,
      sessionFile,
      sessionId: activeSessionId,
      runId: run?.runId ?? config.runId,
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
            `Knowledge binding target: device=${knowledgeSnapshot.part}; package=${knowledgeSnapshot.packageName}. This turn's target comes from \`mcustudio.json\` \`hardware\`. Use these exact values for knowledge_query.`,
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
          ? [`Embeddedskills tool configuration: ${JSON.stringify(toolConfig)}. Pass it to workflow diagnose with --tool-config and pass verified tool paths to the selected Skill using its documented flags.`] : []),
      ],
      contextSuffix: () => {
        // Bind reports to the goal this model request saw, including requests after a live resume.
        offeredGoal = goal?.phase === 'active' ? { id: goal.id, revision: goal.revision } : null
        const knowledgeGuidance = (): string | undefined => {
          if (knowledgeEntries.length === 0) return undefined
          const queryAvailable = canMutate && knowledgeEntries.some(entry => {
            const current = knowledgeStore?.get(entry.skillId, entry.version)
            return current !== undefined && current.contentFingerprint === entry.contentFingerprint
          })
          const tools = queryAvailable
            ? 'Use knowledge_query for structured facts.'
            : 'knowledge_query is unavailable in this mode.'
          return `Pinned knowledge skills: ${knowledgeEntries.map(entry => `${entry.skillId}@${entry.version}`).join(', ')}. Read the matching SKILL.md with read_skill. ${tools} Use find_files, search_files and read_file under knowledge://<skillId>/sdk and /manual for original evidence. Map sdk_path and line to a path under /sdk and a 1-based offset; map chunk_id to a .md file under /manual. Prefer these tools if a bundled Skill uses older source-tool names. Do not substitute another version by name.`
        }
        const guidance = knowledgeGuidance()
        const turn = preset.id === 'mcu' ? run?.turnId : undefined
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
        changedFiles: [...changedFiles],
        ...(goal == null ? {} : { goal: { objective: goal.objective, phase: goal.phase } }),
        ...(goal?.blockedReason === undefined ? {} : { unresolved: [goal.blockedReason.message] }),
      }),
      codingContinuation: () => {
        if (disposed || durableQueue.size > 0 || submissionRecovery !== undefined || queueRecovery?.status === 'rebuilding' || (queueRecovery?.status === 'failed' && queueRecovery.acknowledgedAt === undefined)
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
        return buildGateReason(toolEvidence, sourceChangedAfterBuild, workspaceRoot)
      },
      codingClaimGuard: finalText => {
        if (claimGuardAttempts >= 2) return undefined
        const verdict = checkCodingClaims(finalText, toolEvidence)
        if (!verdict.blocked) return undefined
        claimGuardAttempts += 1
        if (claimGuardAttempts >= 2) {
          status = { ...status, error: '最终回答包含缺少工具证据的成功声明；已要求模型重写。' }
          notify()
        }
        return verdict.correction
      },
      codingSettled: result => {
        if (run?.turnId === undefined || run.settlement !== undefined) return
        // Keep the run open until turnCompletion records changes and publishes
        // one stable turn/end + workspace/changes sequence.
        run.settlement = { turnId: run.turnId, ...result }
      },
      codingTurnId: () => run?.turnId,
      skillCatalogBudget: env.MCU_CODING_SKILL_CATALOG_BUDGET !== '0',
      skillCarryover: env.MCU_CODING_SKILL_CARRYOVER !== '0',
      requestEvidenceV2: env.MCU_CODING_REQUEST_EVIDENCE_V2 !== '0',
      // 密钥放工作区外的用户级私有目录；工作区内或未注入时退回进程内随机密钥，不落工作区。
      ...(evidenceKeyDir === undefined || pathInsideOrUnknown(workspaceRoot, evidenceKeyDir)
        ? {} : { evidenceKeyDir }),
      projectResourceGrants: deps.projectResourceGrants ?? (() => readProjectResourceGrants(workspaceRoot, env)),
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
      ...(existsSync(sessionFile) ? { resume: true } : {}),
      modelRuntime: binding.runtime,
      model: binding.model,
      mode: 'coding',
      promptTemplatePaths: [globalPromptDir, projectPromptDir],
      readManagedSkill,
      readSessionSkill,
      skillPaths: embeddedSkills ? [
        embeddedSkillsRoot,
        ...(projectTemplateEntry === undefined ? [] : [projectTemplateEntry.directory]),
        ...knowledgePaths,
      ] : [],
      skillCatalogPriorityPaths: embeddedSkills ? [
        ...['firmware-workflow', 'keil', 'iar', 'gcc', 'makefile', 'openocd', 'jlink', 'probe-rs', 'serial', 'terminal-session']
          .map(name => join(embeddedSkillsRoot, name)),
        ...(projectTemplateEntry === undefined ? [] : [projectTemplateEntry.directory]),
        ...knowledgePaths,
      ] : [],
      codingTools: (ledger): readonly ToolDefinition[] => {
        const trustedPath = trustedPathOf(env)
        const sharedBackgroundJobs = backgroundJobs
        const afterFileWrite = createProjectHook(workspaceRoot, env.MCU_PREFERENCE_DIR)
        const tools: ToolDefinition[] = createCodingTools({
          workspaceRoot,
          ledger,
          askUser: (callId, params, signal) => questions.ask(run?.turnId ?? 'inactive', callId, params, signal),
          mode: executionMode,
          planMode: executionPlanMode,
          ...(sharedBackgroundJobs === undefined ? {} : { backgroundJobs: sharedBackgroundJobs }),
          readOnlyRoots: [
            ...(embeddedSkills ? [embeddedSkillsRoot] : []),
            ...externalReadOnlyRoots,
            ...(toolConfig === undefined ? [] : [dirname(toolConfig)]),
          ],
          supportsImages: () => supportsImages(),
          onBackgroundJobs: manager => {
            if (preparing) {
              preparedJobs = manager
              return
            }
            const previous = backgroundJobs
            backgroundJobs = manager
            // A rebuild can replace the toolset without going through closeCurrent;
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
            changedFiles.add(key)
            fileSnapshotVersion += 1
            try {
              const absolute = visiblePath(key)
              const current = lstatSync(absolute, { throwIfNoEntry: false })
              if (current === undefined) fileAfterChanges.set(key, null)
              else if (current.isFile()) fileAfterChanges.set(key, readFileSync(absolute))
              else fileAfterChanges.delete(key)
            } catch {
              fileAfterChanges.delete(key)
            }
          },
          onFileBeforeChange: (path, before) => {
            const key = fileKey(path)
            if (!fileBackups.has(key)) {
              fileSnapshotVersion += 1
              fileBackups.set(key, before)
              return true
            }
            // 同一路径已有首次备份时必须核对本次修改前内容；不相等/无法核对说明中间有外部修改，
            // 保留第一次备份但标记冲突，撤回不得覆盖这些外部内容。
            const expected = fileAfterChanges.get(key)
            if (!fileConflicts.has(key) && !sameSnapshotContent(before, expected)) {
              fileConflicts.add(key)
              fileSnapshotVersion += 1
              return false
            }
            return true
          },
          onFileConflict: (path) => {
            const key = fileKey(path)
            if (fileConflicts.has(key)) return
            fileConflicts.add(key)
            fileSnapshotVersion += 1
          },
          onFileMove: (from, to) => {
            const fromKey = fileKey(from)
            const toKey = fileKey(to)
            if (movePairs.some(pair => pair.to === toKey && pair.from !== fromKey)) {
              fileConflicts.add(toKey)
              fileSnapshotVersion += 1
            }
            movePairs.push({ from: fromKey, to: toKey })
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
          onTodos: (todos) => session?.appendMetadata('desktop.todos', { todos }),
          readTodos: () => session === undefined ? undefined : latestStoredTodos(session.readMetadata('desktop.todos')),
        })
        if (preset.id === 'mcu') tools.push(sessionBoardTool(
          () => boardTurn !== undefined && boardTurn.id === run?.turnId && session === handle && !disposed ? boardTurn.board : undefined,
          knowledgeSnapshot,
          availableKnowledgePins,
        ))
        if (preset.id === 'mcu') tools.push(sessionNetlistTool(() => session === handle ? activeNetlist() : undefined))
        if (canMutate && preset.id === 'mcu') {
          project = sessionProjectTool({
            workspaceRoot, store: knowledgeStore, templateStore: openTemplateStore(), reviewFile: knowledgeReviewFile, templateReviewFile, approval: approvals,
            preferenceDirectory: env.MCU_PREFERENCE_DIR,
            approvalTimeoutMs: APPROVAL_TIMEOUT_MS,
            activeTurn: () => session === handle && allowsTool(SESSION_PROJECT_TOOL) ? run?.turnId : undefined,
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
        // 受控开关：知识工具是只读工具，按原工具注册处加入，不改变其它工具语义。
        if (canMutate && knowledgeStore !== undefined && knowledgeSnapshot !== undefined && knowledgeEntries.length > 0) tools.push({
          name: 'knowledge_query',
          label: 'Query Knowledge Skill',
          description: 'Query a pinned project knowledge Skill. Read its SKILL.md first and pass the request fields declared by that Skill; the Host verifies the locked version and package integrity before executing. For action "pins", the returned candidates are the package\'s authoritative pin/AF data.',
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
              ...(activeKnowledgeClock === undefined ? { clockInputs: null } : { clockInputs: activeKnowledgeClock }),
              ...(signal === undefined ? {} : { signal }),
              allowed: () => !disposed && session === handle && !planMode && !cancelPendingSubmissions
                && permissionMode !== 'read-only' && presetFor(activeSessionId).id === 'mcu',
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
      if (preparedJobs !== undefined && preparedJobs !== backgroundJobs) void preparedJobs.dispose()
      throw error
    })
    handle.session.setThinkingLevel(resolvedReasoning(handle) as Parameters<HostSessionHandle['session']['setThinkingLevel']>[0])
    if (preparing) {
      return {
        handle,
        activate() {
          // The current session ID, submission journal and composer drafts stay live.
          // Background jobs also belong to the session, not to one resource generation.
          const previousJobs = backgroundJobs
          unsubscribeEvents?.()
          session?.dispose()
          preparing = false
          backgroundJobs = preparedJobs
          if (previousJobs !== undefined && previousJobs !== preparedJobs) void previousJobs.dispose()
          session = handle
          resetEnforcementSummary()
          knowledgeBindingView = nextKnowledgeBinding
          unsubscribeEvents = handle.session.subscribe(eventText)
        },
        dispose() {
          if (preparedJobs !== undefined && preparedJobs !== backgroundJobs) void preparedJobs.dispose()
          handle.dispose()
        },
      }
    }
    session = handle
    history = handle.messageHistory()
    historyTurnCount = new Set(projectCodingMessages(history, undefined, false, []).map(message => message.turnId)).size
    legacyKnowledgeSnapshot = existsSync(sessionFile) ? readKnowledgeSnapshotFromSessionFile(sessionFile).snapshot : undefined
    updateSessionSummary()
    modelRetries = restoreModelRetries(eventStore.read(activeSessionId))
    attachmentMetadata = restoreAttachmentMetadata(handle.readMetadata(ATTACHMENT_METADATA))
    try {
      submissions = new CodingSubmissions(stateRoot, activeSessionId)
      submissions.restore(history, (row, entry) => saveSubmissionAttachment(row, entry, handle), new Set([...durableQueue.keys(), ...dispatchedSubmissions]))
      submissionRecovery = submissions.recovery()
    } catch {
      submissions = undefined
      submissionRecovery = undefined
      submissionJournalBroken = true
    }
    restoreLegacyImageMetadata(history, attachmentMetadata)
    const savedQueue = handle.readMetadata(QUEUE_RECOVERY_METADATA).at(-1)
    queueRecovery = undefined
    if (savedQueue !== undefined) {
      try {
        const saved = codingQueueRecoveryAt(savedQueue, 'queueRecovery')
        const { acknowledgedAt: _acknowledged, ...savedEvidence } = saved
        queueRecovery = saved.status === 'recovered' ? saved : { ...savedEvidence, revision: saved.revision + 1, status: 'failed',
          // An interrupted rebuild has no durable per-item attempt receipts. Even not-restored rows may have run.
          items: saved.items.map(item => ({ ...item, status: saved.status === 'failed' && item.status === 'not-restored' ? 'not-restored' : 'delivery-unknown' })) }
      } catch { /* An invalid journal cannot authorize replay. */ }
    }
    syncQueue(handle.session.getSteeringMessages(), handle.session.getFollowUpMessages())
    const savedQuestions = handle.readMetadata(QUESTION_METADATA).at(-1)
    questions.restore(Array.isArray(savedQuestions) ? savedQuestions : [])
    const restored = handle.session.messages as readonly unknown[]
    if (restored.length > 0) transcript = transcriptOf(restored)
    unsubscribeEvents = handle.session.subscribe(eventText)
  }

  const visiblePath = (input: string | undefined): string => {
    return workspacePath(workspaceRoot, input ?? '.')
  }

  const revertContext = () => ({ session, sessionId: activeSessionId, turnId: run?.turnId, permissionMode, version: fileSnapshotVersion })
  const sameRevertContext = (context: ReturnType<typeof revertContext>): boolean =>
    session === context.session && activeSessionId === context.sessionId && run?.turnId === context.turnId
    && permissionMode === context.permissionMode && fileSnapshotVersion === context.version
  const revertContextReason = (): string | undefined => {
    if (disposed || status.status !== 'ready' || session === undefined) return '当前会话不可用。'
    if (compacting || turnStarting || turn !== undefined || finalizing() || run?.state === 'running') return '会话仍在执行。'
    if (permissionRank(permissionMode) < 1) return '当前会话没有写入权限。'
    return undefined
  }
  const revertUnavailableReason = (): string | undefined =>
    revertContextReason() ?? (fileBackups.size === 0 ? '当前会话没有可信文件快照，重启后本轮快照不可恢复。' : undefined)

  let closeCurrentPromise: Promise<void> | undefined
  const closeCurrent = (options: { preserveAttachments?: boolean } = {}): Promise<void> => {
    if (closeCurrentPromise !== undefined) return closeCurrentPromise
    closeCurrentPromise = (async (): Promise<void> => {
      questions.closeAll('invalidated')
      queueItems = []
      queueRecovery = undefined
      durableQueue.clear()
      dispatchedSubmissions.clear()
      durableSteering.clear()
      submissions = undefined
      submissionRecovery = undefined
      submissionJournalBroken = false
      cancelPendingSubmissions = false
      approvals.cancelAll()
      approvals.clearBuildPermissions()
      unsubscribeEvents?.()
      unsubscribeEvents = undefined
      await backgroundJobs?.dispose()
      backgroundJobs = undefined
      session?.dispose()
      session = undefined
      transcript = []
      activeTurnKey = undefined
      changedFiles.clear()
      clearFileSnapshots()
      turnBaseline = undefined
      toolCalls.length = 0
      liveToolCalls.clear()
      streamingAssistant = ''
      history = []
      historyTurnCount = 0
      modelRetries = restoreModelRetries([])
      // A same-session preset rebuild keeps composer drafts and their receipts.
      if (options.preserveAttachments !== true) {
        attachmentDrafts.clear()
        attachmentMetadata = new Map()
      }
      streamingMessage = undefined
    })().finally(() => { closeCurrentPromise = undefined })
    return closeCurrentPromise
  }

  /** Read another session's submission journal without switching the active Pi session. */
  const targetSubmissionPending = (sessionId: string): boolean => {
    if (sessionId === activeSessionId) return submissions?.pending === true || submissionJournalBroken
    try { return new CodingSubmissions(stateRoot, sessionId).pending }
    catch { return true }
  }
  const queueDeliveryPending = (): boolean => durableQueue.size > 0 || queueItems.length > 0 || submissions?.delivering === true

  /** 会话切换和删除共享队列，等待新会话打开期间保留源会话。 */
  let switchQueue: Promise<unknown> = Promise.resolve()
  const enqueueSessionChange = <T>(change: () => Promise<T>): Promise<T> => {
    const next = switchQueue.then(change)
    switchQueue = next.catch(() => undefined)
    return next
  }
  const switchTo = (sessionId: string, agentPreset?: string, forceReopen = false): Promise<AgentPresetChangeResult> =>
    enqueueSessionChange(() => switchOne(sessionId, agentPreset, { forceReopen }))
  const switchOne = async (sessionId: string, agentPreset?: string,
    { forceReopen = false, removingActiveSession = false } = {}): Promise<AgentPresetChangeResult> => {
    if (finalizing()) await settleFinalizing()
    const busy = (): AgentPresetChangeResult => ({ ok: false, code: 'agent-preset/busy', message: 'The Coding session is not ready for a preset change.' })
    if (refreshingResources || compacting || turnStarting || turn !== undefined || finalizing() || run?.state === 'running') return busy()
    const targetEntry = sessions.get(sessionId)
    if (targetEntry === undefined) return { ok: false, code: 'agent-preset/not-found', message: 'The target session does not exist.' }
    const targetProblem = savedPresetProblem(targetEntry)
    if (targetProblem !== undefined) return { ok: false, code: 'agent-preset/unavailable', message: targetProblem }
    const targetPreset = resolveSavedAgentPreset(targetEntry.agentPreset)
    if (!targetPreset.ok) return { ok: false, code: 'agent-preset/unavailable', message: targetPreset.message }
    const requested = agentPreset === undefined ? undefined : resolveRequestedAgentPreset(agentPreset)
    if (requested !== undefined && !requested.ok) return { ok: false, code: requested.code, message: requested.message }
    const candidate = requested?.ok === true ? requested.preset : undefined
    const changingPreset = candidate !== undefined && candidate.id !== targetPreset.preset.id
    if (changingPreset && sessionId !== activeSessionId && targetEntry.blank !== true) {
      return { ok: false, code: 'agent-preset/locked', message: 'Only a blank target session can change preset.' }
    }
    if (changingPreset && sessionId === activeSessionId && history.length > 0) {
      return { ok: false, code: 'agent-preset/locked', message: 'The first turn has started; the preset is locked.' }
    }
    if (changingPreset && targetSubmissionPending(sessionId)) return busy()
    const releaseFirstTurn = await acquireFirstTurnGate()
    let switching = false
    try {
      if (finalizing()) await settleFinalizing()
      if (refreshingResources || compacting || turnStarting || turn !== undefined || finalizing() || runIsRunning()) return busy()
      const currentTarget = sessions.get(sessionId)
      if (currentTarget === undefined) return { ok: false, code: 'agent-preset/not-found', message: 'The target session does not exist.' }
      const currentProblem = savedPresetProblem(currentTarget)
      if (currentProblem !== undefined) return { ok: false, code: 'agent-preset/unavailable', message: currentProblem }
      const currentPresetResolution = resolveSavedAgentPreset(currentTarget.agentPreset)
      if (!currentPresetResolution.ok) return { ok: false, code: 'agent-preset/unavailable', message: currentPresetResolution.message }
      const currentChanging = candidate !== undefined && candidate.id !== currentPresetResolution.preset.id
      if (currentChanging && sessionId === activeSessionId && history.length > 0) {
        return { ok: false, code: 'agent-preset/locked', message: 'The first turn has started; the preset is locked.' }
      }
      if (currentChanging && sessionId !== activeSessionId && currentTarget.blank !== true) {
        return { ok: false, code: 'agent-preset/locked', message: 'Only a blank target session can change preset.' }
      }
      if (currentChanging && targetSubmissionPending(sessionId)) return busy()
      if (sessionId === activeSessionId && !currentChanging && session !== undefined && binding !== undefined
        && status.status === 'ready' && !forceReopen) {
        recordAgentPreset(session, currentPresetResolution.preset)
        return { ok: true }
      }
      if (queueDeliveryPending() || (removingActiveSession && targetSubmissionPending(activeSessionId))) {
        return { ok: false, code: 'agent-preset/busy', message: '当前会话仍有待投递消息，请先处理队列。' }
      }
      const previousActiveSessionId = activeSessionId
      const previousSessionFile = sessionFile
      const previousModelConfig = modelConfig
      const previousStatus = status
      const previousAttachments = previousActiveSessionId === sessionId ? undefined : attachmentDrafts.snapshot()
      presetChanging = currentChanging
      switching = true
      let committed = false
      await closeCurrent({ preserveAttachments: previousActiveSessionId === sessionId })
      activeSessionId = sessionId
      commandOutputs = createCommandOutputStore({ root: join(stateRoot, 'outputs'), sessionId: activeSessionId })
      loadCapabilities(sessionId)
      sessionFile = sessionFileFor(agentDir, activeSessionId)
      run = { runId: run?.runId ?? config.runId, state: 'idle', startedAt: Date.now() }
      const restore = async (): Promise<string | undefined> => {
        // A failed target open must never leave the candidate session active or a candidate preset in memory.
        if (sessions.get(sessionId) !== currentTarget) sessions.set(sessionId, currentTarget)
        await closeCurrent({ preserveAttachments: previousActiveSessionId === sessionId })
        activeSessionId = previousActiveSessionId
        commandOutputs = createCommandOutputStore({ root: join(stateRoot, 'outputs'), sessionId: activeSessionId })
        loadCapabilities(activeSessionId)
        sessionFile = previousSessionFile
        run = { runId: run?.runId ?? config.runId, state: 'idle', startedAt: Date.now() }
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
          if (previousAttachments !== undefined) attachmentDrafts.restore(previousAttachments)
          await initializeMcp()
          await open()
          if (session === undefined) throw new Error('The previous session did not open.')
          recordAgentPreset(session, currentPreset())
          status = { status: 'ready', mode: 'coding', runId: run.runId }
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
        const sessionRoute = configOfSelection(readSessionModelSelection(sessionFile))
        const target = sessionRoute ?? await resolveDefaultRoute()
        if (target === undefined) throw new Error('The target session has no configured model.')
        if (binding === undefined || modelConfig === undefined || !sameModelRoute(modelConfig, target)
          || JSON.stringify(binding.config.metadataOverride) !== JSON.stringify(currentModelOverrides()(target.providerId, target.modelId))) {
          if (!await bindModel(target)) throw new Error('The target session model credential is unavailable.')
        }
        await initializeMcp()
        await open(currentChanging ? candidate : undefined)
        if (session === undefined) throw new Error('The target session did not open.')
        if (currentChanging && targetSubmissionPending(sessionId)) {
          throw new Error('The target session has an unresolved submission.')
        }
        if (currentChanging && candidate !== undefined) {
          const { agentPresetBroken: _broken, ...clean } = currentTarget
          const nextRow: CodingSessionIndexRow = { ...clean, agentPreset: candidate.id }
          // Write the index before publishing the candidate; a failed write leaves the old preset visible.
          persistCodingSessions(stateRoot, [...sessions.values()].map(row => row.id === sessionId ? nextRow : row))
          sessions.set(sessionId, nextRow)
        }
        recordAgentPreset(session, currentChanging && candidate !== undefined ? candidate : currentPresetResolution.preset)
        status = { status: 'ready', mode: 'coding', runId: run.runId }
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
      if (switching) notify()
      releaseFirstTurn()
    }
  }

  const refreshCapabilities = async (): Promise<boolean> => {
    if (turn !== undefined || run?.state === 'running') {
      capabilitiesRefreshPending = true
      notify()
      return true
    }
    unsubscribeEvents?.()
    unsubscribeEvents = undefined
    await backgroundJobs?.dispose()
    backgroundJobs = undefined
    session?.dispose()
    session = undefined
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
      const activePresetProblem = savedPresetProblem(sessions.get(activeSessionId))
      if (activePresetProblem !== undefined) {
        status = { status: 'failed', mode: 'coding', reason: 'agent-preset-unavailable', error: activePresetProblem }
        notify()
        return
      }
      knowledgeBindingView = knowledgeBindingForDisplay(presetFor(activeSessionId))
      notify()
      const sessionRoute = configOfSelection(readSessionModelSelection(sessionFile))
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
        binding?.dispose()
        binding = undefined
        return
      }
      await initializeMcp()
      run = { runId: config.runId, state: 'idle', startedAt: Date.now() }
      await open()
      if (session === undefined) {
        status = { status: 'idle', mode: 'coding', reason: 'model-not-configured' }
        notify()
        return
      }
      recordAgentPreset(session, currentPreset())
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
    const sessionId = activeSessionId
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
    const unchanged = problem === undefined && leaseProblem === activeKnowledgeLeaseProblem
      && sameKnowledgeSnapshot(activeKnowledgeSnapshot, snapshot)
    if (unchanged) {
      releaseKnowledgeTurnLease()
      knowledgeTurnLease = release
      activeKnowledgeClock = clockInputs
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
      if (snapshot.skills.length > 0 || (activeKnowledgeSnapshot?.skills.length ?? 0) > 0) {
        candidate = await open(undefined, { snapshot, leasedSkills, problem: problem ?? leaseProblem })
        if (candidate === undefined) throw new Error('Knowledge session could not be prepared')
      }
      return {
        handle: candidate?.handle ?? handle,
        commit(onAttempt) {
          onAttempt?.()
          committed = true
          releaseKnowledgeTurnLease()
          knowledgeTurnLease = release
          activeKnowledgeSnapshot = snapshot
          activeKnowledgeLeaseProblem = leaseProblem
          activeKnowledgeClock = clockInputs
          if (candidate === undefined) knowledgeBindingView = knowledgeBindingViewFromSnapshot(snapshot, sessionId, problem)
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
    identity?: Parameters<HostSessionHandle['promptSubmission']>[2], gateHeld = false, onAttempt?: () => void,
    boardImportPath?: string): ReturnType<HostService['submit']> => {
    if (disposed) return { accepted: false }
    if (turn === undefined && turnEnding !== undefined) await turnEnding.catch(() => undefined)
    if (status.status !== 'ready' || session === undefined || refreshingResources) return { accepted: false }
    const active = compacting || turn !== undefined || run?.state === 'running' || turnStarting
    if (compacting || (active && delivery === undefined)) return { accepted: false }
    if (turnStarting) return { accepted: false }
    if (active) {
      return serializeQueueOperation(async () => {
        const handle = session
        if (disposed || status.status !== 'ready' || handle === undefined || !(turn !== undefined || run?.state === 'running')) return { accepted: false }
        try { text = handle.normalizeSkillCommand(text) } catch { return { accepted: false, skillError: 'skill-unavailable' } }
        const composed = prepared ?? collectAttachments(text, attachments)
        try {
          await handle.session.prompt(composed.text, { ...(composed.images.length === 0 ? {} : { images: composed.images as never }),
            streamingBehavior: delivery === 'steer' ? 'steer' : 'followUp' })
          notify()
          return { accepted: true, runId: run?.runId ?? config.runId }
        } catch { return { accepted: false } }
      })
    }
    const start = { aborted: false }
    const originSessionId = activeSessionId
    pendingTurnStart = start
    turnStarting = true
    const releaseFirstTurn = gateHeld ? undefined : await acquireFirstTurnGate()
    let knowledge: PreparedKnowledgePrompt | undefined
    try {
      if (start.aborted || pendingTurnStart !== start || disposed || status.status !== 'ready' || session === undefined
        || activeSessionId !== originSessionId || refreshingResources || compacting || turn !== undefined || runIsRunning()) {
        if (pendingTurnStart === start) pendingTurnStart = undefined
        turnStarting = false
        return { accepted: false }
      }
      refreshModelMetadata()
    // 本轮开始时的 Git 基线：在任何状态变更和首个模型/工具动作之前捕获一次。
    // 捕获期间不把 run 标成 running，避免 UI/队列把尚未启动的轮次当成已运行。
    const baseline = await (deps.baseline ?? (() => readGitWorktreeSnapshot(workspaceRoot)))()
    if (start.aborted || pendingTurnStart !== start || disposed || status.status !== 'ready' || session === undefined || compacting || turn !== undefined || runIsRunning()) {
      if (pendingTurnStart === start) pendingTurnStart = undefined
      return { accepted: false }
    }
    try { knowledge = await prepareKnowledgePrompt(session) } catch (error) {
      // 工程锁定的知识包版本缺失/指纹不符属于配置问题，必须让用户看到可操作的错误，
      // 不能退化成“当前无法安全受理消息”的静默失败。
      if (/(?:skill_unavailable|knowledge_skill_unavailable|is not installed|knowledge store is unavailable)/iu.test(error instanceof Error ? error.message : String(error))) {
        return { accepted: false, submissionError: 'knowledge-unavailable' }
      }
      return { accepted: false }
    }
    const draft = !start.aborted && isBoardImportPath(boardImportPath) && presetFor(originSessionId).id === 'mcu'
      ? await previewSessionNetlist(boardImportPath) : undefined
    if (start.aborted || pendingTurnStart !== start || disposed || status.status !== 'ready' || session === undefined
      || activeSessionId !== originSessionId || refreshingResources || compacting || turn !== undefined || runIsRunning()) return { accepted: false }
    const sourceText = text
    try { text = (knowledge?.handle ?? session).normalizeSkillCommand(sourceText) }
    catch { return { accepted: false, skillError: 'skill-unavailable' } }
    const composed = prepared === undefined ? collectAttachments(text, attachments)
      : { ...prepared, text: text + prepared.text.slice(sourceText.length) }
    const options = composed.images.length === 0 ? undefined : { images: composed.images as never }
    const entry = sessions.get(activeSessionId)
    if (history.length === 0 && entry !== undefined && entry.titleSource !== 'user'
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
    pendingTurnStart = undefined
    turnStarting = false
    if (draft !== undefined) sessionNetlist = { sessionId: originSessionId, draft }
    if (activeSessionId === startupBlankId) startupBlankClaimed = true
    transcript = [...transcript, { role: 'user', text }]
    const runId = run?.runId ?? config.runId
    activeTurnKey = undefined
    const turnId = randomUUID()
    const turnNumber = historyTurnCount
    try {
      await turnChangesFor(activeSessionId).start(turnId, turnNumber, workspaceRoot, baseline)
    } catch (error) {
      console.warn('workspace changes: failed to capture the turn baseline', error)
    }
    historyTurnCount = turnNumber + 1
    run = { runId, turnId, state: 'running', startedAt: Date.now(),
      ...(prepared === undefined || identity !== undefined ? {} : { attachmentDisplay: prepared.display }) }
    changedFiles.clear()
    clearFileSnapshots()
    turnBaseline = baseline
    turnEndSnapshot = undefined
    turnEnding = undefined
    turnEndScan = undefined
    lastError = undefined
    if (status.error !== undefined) {
      const { error: _previousError, ...withoutError } = status
      status = withoutError
    }
    turnFailure = undefined
    streamingAssistant = ''
    liveToolCalls.clear()
    toolInputs.clear()
    toolEvidence = []
    claimGuardAttempts = 0
    sourceChangedAfterBuild = false
    notify()
    const promptPromise = identity === undefined ? session.session.prompt(composed.text, options) : session.promptSubmission(composed.text, options, identity)
    // Keep the run marked running until turnCompletion records the change scan;
    // otherwise an unrelated notify can publish turn/end before
    // workspace/changes and shift the client's journal cursor.
    const startedTurn = promptPromise.catch((error: unknown) => {
      turnFailure = error
      lastError = errorText(error)
      status = { ...status, error: lastError }
      if (run !== undefined) {
        run.state = 'failed'
        if (run.turnId !== undefined) run.settlement = { turnId: run.turnId, outcome: 'failed' }
      }
    })
    const turnCompletion = startedTurn.finally(async () => {
      if (turnEnding !== turnCompletion) return
      releaseKnowledgeTurnLease()
      // 结束快照作为一个独立扫描阶段；模型运行期间不设置 turnEndScan，预览不会等待整个回合。
      const endScan = (async () => {
        const endSnapshot = disposed ? undefined : await readGitWorktreeSnapshot(workspaceRoot).catch(() => undefined)
        if (turnEnding !== turnCompletion) return
        turnEndSnapshot = endSnapshot
        turnEndScan = undefined
      })()
      turnEndScan = endScan
      await endScan
      if (turnEnding !== turnCompletion) return
      // The recorder's journal key is the Pi message turn id, not the Host run
      // id. Resolve it once the turn's user message is durable.
      const projected = projectCodingMessages(history, undefined, false, [])
      const completedTurnId = projected.find(message => message.id === run?.messageTurnId)?.turnId
        ?? projected.filter(message => message.role === 'user').at(-1)?.turnId
      if (completedTurnId !== undefined && !disposed) {
        try {
          await turnChangesFor(originSessionId).finish(completedTurnId, turnEndSnapshot)
        } catch (error) {
          console.warn('workspace changes: failed to record the turn', error)
        }
      }
      if (run?.state === 'running') {
        run.state = run.settlement?.outcome === 'cancelled' ? 'cancelled' : 'idle'
      }
      activeTurnKey = undefined
      turnEnding = undefined
      notify()
      const journal = submissions
      if (journal !== undefined && !disposed) {
        try {
          for (const id of dispatchedSubmissions) {
            const row = journal.find(id)
            const entry = history.find(item => item.submission?.token === row?.token && item.submission?.sessionId === activeSessionId)
            if (entry !== undefined && session !== undefined) reconcileSubmission(entry, session)
            else if (row !== undefined) journal.requireRecovery(row, true)
          }
          dispatchedSubmissions.clear()
          durableSteering.clear()
          if (cancelPendingSubmissions) {
            for (const id of durableQueue.keys()) {
              const row = journal.find(id)
              if (row !== undefined) journal.requireRecovery(row, false)
            }
            durableQueue.clear()
          }
          submissionRecovery = journal.recovery()
        } catch { status = { ...status, error: '提交恢复记录无法保存，请重新打开会话核对。' } }
      }
      cancelPendingSubmissions = false
      if (capabilitiesRefreshPending && !disposed) {
        capabilitiesRefreshPending = false
        status = { status: 'booting', mode: 'coding' }
        unsubscribeEvents?.()
        await backgroundJobs?.dispose()
        backgroundJobs = undefined
        session?.dispose()
        session = undefined
        notify()
        try { await open(); status = { status: 'ready', mode: 'coding' } }
        catch (error) { status = { status: 'failed', mode: 'coding', error: errorText(error) } }
        notify()
      }
      refreshModelMetadata()
      void serializeQueueOperation(drainDurableQueue)
      notify()
      // Keep the turn busy through the idle publication above; the prompt
      // promise resolves only after this completion has fully settled.
      turn = undefined
      turnEnding = undefined
      // Republish after releasing the turn so preset/settings locks derived
      // from `turn` update in the same settlement.
      notify()
    })
    turn = startedTurn
    turnEnding = turnCompletion
    return { accepted: true, runId }
    } finally {
      knowledge?.dispose()
      if (turn === undefined) releaseKnowledgeTurnLease()
      if (pendingTurnStart === start) pendingTurnStart = undefined
      turnStarting = false
      releaseFirstTurn?.()
    }
  }

  /** A caller that already owns the first-turn gate passes its release back once the turn is committed. */
  const submit = async (text: string, attachments?: readonly string[], prepared?: PreparedAttachments, delivery?: 'queue' | 'steer',
    identity?: Parameters<HostSessionHandle['promptSubmission']>[2], heldGate?: () => void, onAttempt?: () => void,
    boardImportPath?: string): ReturnType<HostService['submit']> => {
    if (heldGate === undefined) return submitInner(text, attachments, prepared, delivery, identity, false, onAttempt, boardImportPath)
    try {
      return await submitInner(text, attachments, prepared, delivery, identity, true, onAttempt, boardImportPath)
    } finally {
      heldGate()
    }
  }

  const failSubmission = (id: string, attempted = true) => {
    const row = submissions?.find(id)
    if (row !== undefined) submissions?.requireRecovery(row, attempted)
    dispatchedSubmissions.delete(id)
    durableSteering.delete(id)
    submissionRecovery = submissions?.recovery()
    notify()
  }
  const submissionIdentity = (row: NonNullable<ReturnType<CodingSubmissions['find']>>) => ({ sessionId: activeSessionId, requestId: row.requestId, token: row.token })
  const dispatchSubmission = async (id: string, heldGate?: () => void, onHandoff?: () => void,
    notDelivered: 'discard' | 'recover' = 'recover'): ReturnType<HostService['submit']> => {
    const row = submissions?.find(id)
    const handle = session
    if (row === undefined || submissions === undefined || handle === undefined || row.state !== 'accepted') {
      heldGate?.()
      return { accepted: false }
    }
    const journal = submissions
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
        dispatchedSubmissions.add(id)
        onHandoff?.()
      }
      gateHanded = heldGate !== undefined
      result = await submit(text, undefined, attachment, undefined, submissionIdentity(row), heldGate, markAttempted, boardImportPath)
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
        submissionRecovery = journal.recovery()
        notify()
      } catch { failSubmission(id, false) }
      return result
    }
    // A failed handoff after Pi received the message needs explicit recovery.
    failSubmission(id, true)
    return result
  }
  const drainDurableQueue = async () => {
    if (disposed || status.status !== 'ready' || submissions === undefined || compacting || refreshingResources || turn !== undefined || run?.state === 'running'
      || submissions.awaitingRecovery || (queueRecovery?.status === 'failed' && queueRecovery.acknowledgedAt === undefined)) return
    const id = durableQueue.keys().next().value
    if (id === undefined) return
    durableQueue.delete(id)
    try { await dispatchSubmission(id) }
    catch { status = { ...status, error: '排队提交无法交付，请重新打开会话核对。' }; notify() }
  }

  return {
    mode: 'workspace',
    start,
    snapshot,
    boardImportChunk(id, index) {
      const draft = activeNetlist()
      return draft?.view.id === id ? sessionNetlistChunk(draft, index) : undefined
    },
    async knowledge(input) {
      const owner = session
      const active = () => !disposed && owner !== undefined && session === owner && status.status === 'ready'
        && input.context.workspaceId === workspaceId && input.context.sessionId === activeSessionId
        && presetFor(activeSessionId).id === 'mcu'
      if (!active()) throw new Error('knowledge_context_inactive: an active MCU session is required')
      const store = openKnowledgeStore()
      if (store === undefined) throw new Error('knowledge_store_unavailable')
      const sessionBinding = knowledgeBindingView?.status === 'snapshot' ? knowledgeBindingView : undefined
      const binding = input.kind === 'source' && input.binding === 'session'
        ? undefined : knowledgeSnapshotFromLock(syncProjectKnowledgeReference(store, workspaceRoot))
      if (input.kind === 'source') {
        const pin = input.binding === 'session'
          ? findKnowledgeReceiptPin(history, input.pin)
            ?? legacyKnowledgeSnapshot?.skills.find(item => sameKnowledgePin(item, input.pin))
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
      const currentTurn = turn
      const ending = turnEnding
      await currentTurn?.catch(() => undefined)
      await ending?.catch(() => undefined)
      return !disposed && run?.state !== 'failed' && turnFailure === undefined
    },
    submit: (text, attachments, delivery) => submit(text, attachments, undefined, delivery),
    submitRequest(input) {
      const origin = activeSessionId
      return serializeQueueOperation(async () => {
        if (finalizing()) await settleFinalizing()
        const unavailable = { accepted: false, submissionError: 'submission-unavailable' } as const
        const recovery = { accepted: false, submissionError: 'recovery-required' } as const
        const journal = submissions
        const handle = session
        if (disposed || status.status !== 'ready' || handle === undefined || journal === undefined || activeSessionId !== origin
          || input.requestId.length === 0 || input.requestId.length > 200) return unavailable
        let release: (() => void) | undefined
        let gateHanded = false
        try {
          const previous = journal.find(input.requestId)
          if (previous !== undefined) {
            if (previous.inputDigest !== submissionDigest(input)) return { accepted: false, submissionError: 'request-conflict' }
            const entry = handle.messageHistory().find(item => item.submission?.token === previous.token && item.submission?.sessionId === origin)
            if (entry !== undefined) reconcileSubmission(entry, handle)
            if (journal.find(input.requestId)?.state === 'consumed' || durableQueue.has(input.requestId) || dispatchedSubmissions.has(input.requestId)) {
              return { accepted: true, duplicate: true }
            }
            failSubmission(input.requestId)
            return recovery
          }
          if (journal.awaitingRecovery) return recovery
          if (history.some(entry => entry.submission?.sessionId === origin && entry.submission.requestId === input.requestId)) {
            // The replay window expired but the old Pi entry still proves this ID was used.
            return { accepted: false, submissionError: 'request-conflict' }
          }
          if (refreshingResources || compacting || cancelPendingSubmissions) return unavailable
          let active = turn !== undefined || run?.state === 'running'
          // The acceptance receipt and the first-turn commit share one gate. A preset change
          // therefore cannot interleave between journal.accept and handing the message to Pi.
          if (!active) {
            release = await acquireFirstTurnGate()
            if (disposed || status.status !== 'ready' || session !== handle || activeSessionId !== origin || journal !== submissions) return unavailable
            active = turn !== undefined || run?.state === 'running'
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
          if (durableQueue.size >= SUBMISSION_LIMIT) return { accepted: false, submissionError: 'queue-full' }
          refreshModelMetadata()
          const attachment = input.receipts === undefined ? undefined : attachmentDrafts.consume(input.text, input.receipts, supportsImages(), false)
          if (typeof attachment === 'string') return { accepted: false, attachmentError: attachment }
          const row = journal.accept(input, { text: input.text, ...(attachment === undefined ? {} : { attachment }),
            ...(boardImportPath === undefined ? {} : { boardImportPath }) }, steer ? 'steer' : 'follow-up')
          if (row === undefined) return { accepted: false, submissionError: 'queue-full' }
          if (input.receipts !== undefined && (steer || active || durableQueue.size > 0)) attachmentDrafts.release(input.receipts)
          if (steer) {
            dispatchedSubmissions.add(input.requestId)
            try {
              handle.steerSubmission(text, submissionIdentity(row))
              durableSteering.set(input.requestId, { token: row.token, text })
              notify()
            }
            catch { failSubmission(input.requestId); return recovery }
          } else if (active || durableQueue.size > 0) {
            if (release !== undefined) { release(); release = undefined }
            durableQueue.set(input.requestId, { token: row.token, text: input.text || '[附件消息]' })
            notify()
            if (!active) await drainDurableQueue()
          } else {
            const releaseReceipts = input.receipts === undefined ? undefined : () => attachmentDrafts.release(input.receipts!)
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
          if (row?.state === 'accepted' && !durableQueue.has(input.requestId) && !dispatchedSubmissions.has(input.requestId)) {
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
      const owner = session
      if (finalizing()) await settleFinalizing()
      if (disposed || owner !== session) return { kind: 'error', reason: 'FILE_NOT_STAGED' }
      refreshModelMetadata()
      return attachmentDrafts.stage(upload, supportsImages())
    },
    readImageAttachment(attachmentId) {
      return committedImage(history, attachmentMetadata, attachmentId) ?? committedToolImage(history, attachmentId)
    },
    async submitAttachments(text, receipts) {
      const owner = session
      if (finalizing()) await settleFinalizing()
      if (owner !== session) return { accepted: false }
      if (disposed || status.status !== 'ready' || session === undefined || refreshingResources || compacting || turn !== undefined || run?.state === 'running') return { accepted: false }
      refreshModelMetadata()
      const prepared = attachmentDrafts.consume(text, receipts, supportsImages(), false)
      if (typeof prepared === 'string') return { accepted: false, attachmentError: prepared }
      return submit(text, undefined, prepared, undefined, undefined, undefined, () => attachmentDrafts.release(receipts))
    },
    async abort() {
      questions.closeAll('cancelled')
      if (session === undefined) return false
      if (pendingTurnStart !== undefined) {
        pendingTurnStart.aborted = true
        notify()
        return true
      }
      cancelPendingSubmissions = true
      if (goal?.activation === 'armed') { goal = { ...goal, activation: 'disarmed' }; persistCapabilities() }
      approvals.cancelAll()
      for (const call of toolCalls) {
        if (call.status === 'running') call.status = 'cancelled'
      }
      await session.session.abort()
      if (turn === undefined) cancelPendingSubmissions = false
      if (run !== undefined && run.state === 'running') {
        run.state = 'cancelled'
        if (run.turnId !== undefined) run.settlement = { turnId: run.turnId, outcome: 'cancelled' }
      }
      notify()
      return true
    },
    activeTasks() {
      if (status.status === 'booting') return [{ sessionId: activeSessionId, runId: config.runId, state: 'booting' }]
      if (compacting || turnStarting || turn !== undefined || finalizing() || run?.state === 'running'
        || queueDeliveryPending()) {
        return [{ sessionId: activeSessionId, runId: run?.runId ?? config.runId, state: 'running' }]
      }
      return []
    },
    buildLog() {
      return undefined
    },
    async configureModel(next: ModelProviderConfig): Promise<boolean> {
      if (finalizing()) await settleFinalizing()
      if (disposed || status.status === 'booting' || refreshingResources || compacting || turnStarting || turn !== undefined || finalizing()
        || run?.state === 'running' || queueDeliveryPending()) return false
      modelConfig = next
      persistModel(stateRoot, next)
      await closeCurrent()
      binding?.dispose()
      binding = undefined
      status = { status: 'idle', mode: 'coding' }
      started = false
      await start()
      return status.status === 'ready'
    },
    async setPermissionMode(mode): Promise<boolean> {
      if (finalizing()) await settleFinalizing()
      if (disposed || status.status !== 'ready' || binding === undefined || refreshingResources || compacting || turnStarting || finalizing()
        || !isPermissionMode(mode) || (readOnlyLimit && mode !== 'read-only')) return false
      if (mode === permissionMode) return true
      approvals.clearBuildPermissions()
      const previous = permissionMode
      const previousSource = permissionSource
      const loweringPermission = permissionRank(mode) < permissionRank(previous)
      const revert = (): void => { permissionMode = previous; permissionSource = previousSource }
      if (turn !== undefined || run?.state === 'running') {
        try {
          permissionMode = mode
          permissionSource = 'session'
          resetEnforcementSummary()
          recordSessionPermission(mode)
          capabilitiesRefreshPending = true
          if (loweringPermission) {
            cancelPendingSubmissions = true
            const activeSession = session
            if (activeSession === undefined) throw new Error('无法安全停止当前会话轮次。')
            approvals.cancelAll()
            await backgroundJobs?.dispose()
            backgroundJobs = undefined
            for (const call of toolCalls) {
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
      unsubscribeEvents?.()
      await backgroundJobs?.dispose()
      backgroundJobs = undefined
      session?.dispose()
      session = undefined
      attachmentDrafts.clear()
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
      if (finalizing()) await settleFinalizing()
      const selectedSession = session
      if (status.status !== 'ready' || selectedSession === undefined || refreshingResources || compacting || turnStarting || turn !== undefined || finalizing() || run?.state === 'running') return false
      const currentConfig = modelConfig
      if (currentConfig === undefined) return false
      refreshModelMetadata()
      const sameModel = providerId === currentConfig.providerId && modelId === currentConfig.modelId
      if (!sameModel) {
        // 切换到目录里的另一个模型：构建新配置并重建会话（历史在会话文件里，重开会恢复）。
        const catalog = await configuredCatalog()
        if (session !== selectedSession || refreshingResources || compacting || turnStarting || turn !== undefined || finalizing()
          || status.status !== 'ready' || queueDeliveryPending()) return false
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
        session.appendMetadata('desktop.model-selection', { v: 2, providerId, modelId, api: next.api,
          ...(next.baseUrl === undefined ? {} : { baseUrl: next.baseUrl }),
          ...(reasoningEffort === undefined ? {} : { reasoningEffort }) })
        modelConfig = next
        persistModel(stateRoot, next)
        await closeCurrent()
        binding?.dispose()
        binding = undefined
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
      if (session === undefined || disposed || status.status !== 'ready') throw new Error('Session unavailable')
      return sessionFeedback(session, request, id => projectCodingMessages(history, undefined, false, []).some(row => row.id === id && row.role === 'assistant'))
    },
    async createSession(name?: string, agentPreset?: string, reuseInitial = false): Promise<string | undefined> {
      if (finalizing()) await settleFinalizing()
      const recoverableStartup = status.status === 'failed' && status.reason === 'agent-preset-unavailable'
      if (refreshingResources || compacting || turnStarting || turn !== undefined || finalizing() || run?.state === 'running'
        || (status.status !== 'ready' && !recoverableStartup)) return undefined
      const requested = resolveRequestedAgentPreset(agentPreset === undefined ? preferredDefaultPreset().id : agentPreset)
      if (!requested.ok) return undefined
      if (reuseInitial && name?.trim() === undefined && startupBlankId !== undefined && !startupBlankClaimed) {
        const entry = sessions.get(startupBlankId)
        if (entry?.blank === true && savedPresetProblem(entry) === undefined
          && (entry.agentPreset ?? DEFAULT_AGENT_PRESET) === requested.preset.id
          && !targetSubmissionPending(startupBlankId)) {
          startupBlankClaimed = true
          const claimed = await switchTo(startupBlankId, undefined, true)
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
      if ((await switchTo(id)).ok) {
        return id
      }
      sessions.delete(id)
      try { persistCodingSessions(stateRoot, [...sessions.values()]) } catch { /* Keep the in-memory index consistent. */ }
      try { discardSessionKnowledge(id) } catch { /* Durable snapshots retain their references on cleanup failure. */ }
      return undefined
    },
    async forkSession(sourceMessageId): Promise<string | undefined> {
      if (finalizing()) await settleFinalizing()
      if (refreshingResources || compacting || turnStarting || presetChanging || turn !== undefined || finalizing() || run?.state === 'running' || session === undefined || status.status !== 'ready') return undefined
      const source = sessions.get(activeSessionId)
      if (savedPresetProblem(source) !== undefined) return undefined
      const sourcePreset = resolveSavedAgentPreset(source?.agentPreset)
      if (!sourcePreset.ok) return undefined
      const messages = projectCodingMessages(history, undefined, false, [])
      const boundary = messages.find(row => row.sourceId === sourceMessageId)
      if (boundary?.role !== 'assistant' || boundary.state !== 'complete') return undefined
      const turnMessages = messages.filter(row => row.turnId === boundary.turnId)
      if (turnMessages.at(-1) !== boundary || turnMessages.some(row => row.blocks.some(block => block.type === 'tool-call' && (block.status === 'queued' || block.status === 'running')))) return undefined
      const id = `session-${randomUUID()}`
      const file = sessionFileFor(agentDir, id)
      const sourceFile = sessionFile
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
        if ((await switchTo(id)).ok) return id
      } catch { /* Keep the source session selected if the fork could not be committed. */ }
      sessions.delete(id)
      try {
        if (indexed) persistCodingSessions(stateRoot, [...sessions.values()])
        if (created) discardSessionKnowledge(id)
      } catch { /* Durable forks retain their state if cleanup cannot finish. */ }
      return undefined
    },
    async switchSession(sessionId: string, agentPreset?: string): Promise<boolean> {
      return (await switchTo(sessionId, agentPreset)).ok
    },
    switchSessionDetailed(sessionId: string, agentPreset?: string): Promise<AgentPresetChangeResult> {
      return switchTo(sessionId, agentPreset)
    },
    async selectAgentPreset(agentPreset: string): Promise<AgentPresetChangeResult> {
      if (finalizing()) await settleFinalizing()
      if (disposed || status.status !== 'ready' || session === undefined) {
        return { ok: false, code: 'agent-preset/busy', message: 'The session is not ready for a preset change.' }
      }
      return switchTo(activeSessionId, agentPreset)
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
      return enqueueSessionChange(async () => {
        if (finalizing()) await settleFinalizing()
        if (disposed || refreshingResources || compacting || turnStarting || turn !== undefined || finalizing()
          || run?.state === 'running' || !sessions.has(sessionId) || sessions.size <= 1) return false
        if (sessionId === activeSessionId) {
          const replacement = [...sessions.keys()].find(id => id !== sessionId)
          if (replacement === undefined || !(await switchOne(replacement, undefined, { removingActiveSession: true })).ok) return false
        }
        persistCodingSessions(stateRoot, [...sessions.values()].filter(row => row.id !== sessionId))
        sessions.delete(sessionId)
        disposeTurnChanges(sessionId)
        if (sessionCapabilities.delete(sessionId)) writeCapabilities()
        try {
          // 先验证工作区到 agentDir 的完整真实路径链，避免删除会话文件时跟随上层链接。
          removeSubagentDirectory(workspaceRoot, agentDir, sessionId)
          discardSessionKnowledge(sessionId)
        } catch { /* The session has already been removed from the index. */ }
        notify()
        return true
      })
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
      if (disposed || status.status !== 'ready' || session === undefined || refreshingResources || compacting || turnStarting || planMode || goal?.id !== ref.id
        || goal.revision !== ref.revision || goal.phase !== 'active' || goal.roundsStarted >= goal.maxGoalRounds) return false
      goal = { ...goal, activation: 'armed' }
      if (turn !== undefined || run?.state === 'running') { notify(); return true }
      goal = { ...goal, roundsStarted: goal.roundsStarted + 1, updatedAt: Date.now() }
      persistCapabilities()
      const accepted = (await submit(goal.objective)).accepted
      if (!accepted && goal !== null) { goal = { ...goal, activation: 'disarmed' }; persistCapabilities(); notify() }
      return accepted
    },
    async goalCreate(objective, maxGoalRounds = 50): Promise<{ id: string; revision: number } | undefined> {
      const text = objective.trim()
      if (disposed || status.status !== 'ready' || session === undefined || refreshingResources || compacting || turn !== undefined || run?.state === 'running'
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
      if (disposed || status.status !== 'ready' || session === undefined || refreshingResources || compacting
        || goal === null || goal.id !== ref.id || goal.revision !== ref.revision || text === '' || text.length > 8192
        || goal.phase === 'complete') return undefined
      goal = { ...goal, objective: text, revision: goal.revision + 1, updatedAt: Date.now(), activation: 'disarmed' }
      persistCapabilities()
      if (!await refreshCapabilities()) return undefined
      return goal ?? undefined
    },
    async goalPause(ref): Promise<CodingGoalView | undefined> {
      if (disposed || status.status !== 'ready' || session === undefined || compacting
        || goal === null || goal.id !== ref.id || goal.revision !== ref.revision || goal.phase !== 'active') return undefined
      goal = { ...goal, phase: 'paused', activation: 'disarmed', revision: goal.revision + 1, updatedAt: Date.now() }
      persistCapabilities()
      notify()
      return goal ?? undefined
    },
    async goalResume(ref): Promise<CodingGoalView | undefined> {
      if (disposed || status.status !== 'ready' || session === undefined || refreshingResources || compacting
        || goal === null || goal.id !== ref.id || goal.revision !== ref.revision || goal.phase === 'complete') return undefined
      if (goal.roundsStarted >= goal.maxGoalRounds) return undefined
      const { blockedReason: _old, ...current } = goal
      goal = { ...current, phase: 'active', activation: 'disarmed', revision: goal.revision + 1, updatedAt: Date.now() }
      persistCapabilities()
      if (!await refreshCapabilities()) return undefined
      return goal ?? undefined
    },
    async goalClear(ref): Promise<{ id: string; revision: number } | undefined> {
      if (disposed || status.status !== 'ready' || session === undefined || refreshingResources || compacting
        || goal === null || goal.id !== ref.id || goal.revision !== ref.revision) return undefined
      const cleared = { id: goal.id, revision: goal.revision + 1 }
      goal = null
      persistCapabilities()
      if (!await refreshCapabilities()) return undefined
      return cleared
    },
    async setPlanMode(active): Promise<boolean> {
      if (finalizing()) await settleFinalizing()
      if (disposed || status.status !== 'ready' || session === undefined || refreshingResources || compacting || turnStarting || turn !== undefined || finalizing() || run?.state === 'running') return false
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
        const handle = session
        if (disposed || handle === undefined) return { kind: 'error', code: 'unavailable', message: 'No active Pi session.' }
        if (query.refresh) {
          if (status.status !== 'ready' || refreshingResources || compacting || turnStarting || turn !== undefined || run?.state === 'running') {
            return { kind: 'error', code: 'unavailable', message: '会话空闲时才能刷新技能资源。' }
          }
          refreshingResources = true
          try { await handle.refreshResources() }
          catch { return { kind: 'error', code: 'unavailable', message: '刷新技能资源失败。' } }
          finally { refreshingResources = false }
          if (disposed || session !== handle) return { kind: 'error', code: 'unavailable', message: '会话已切换，未更新技能目录。' }
        }
        return { kind: 'skills', ...handle.skillCatalog() }
      }
      const result = await queryCodingSessions(trustedWorkspaces, query, {
        ...(signal === undefined ? {} : { signal }),
        changesBySessionId: sessionId => turnChangeRecorders.get(sessionId)?.changedTurns,
      })
      // Paged history can carry `workspace/changes` events older than the live
      // snapshot tail; teach the recorder their sequences before the card asks
      // for the matching summaries.
      if (result.kind === 'history' && query.kind === 'history') {
        turnChangeRecorders.get(query.sessionId ?? query.context.sessionId)?.noteSequences(result.records)
      }
      return result
    },
    updateQueue(itemId, action): Promise<{ accepted: true } | { code: 'session/queue-item-not-found' | 'session/steer-unavailable' | 'session/update-queue-failed' }> {
      return serializeQueueOperation(async () => {
      const handle = session
      if (disposed || status.status !== 'ready' || handle === undefined) return { code: 'session/update-queue-failed' }
      if (submissionRecovery !== undefined || ((queueRecovery?.status === 'failed' || queueRecovery?.status === 'rebuilding') && queueRecovery.acknowledgedAt === undefined)) return { code: 'session/update-queue-failed' }
      const id = [...durableQueue].find(([, value]) => itemId === 's:' + value.token)?.[0]
      if (id !== undefined && submissions !== undefined) {
        const row = submissions.find(id)!
        try {
          if (action.type === 'remove') {
            submissions.discard(row)
          } else {
            const payload = submissions.payload(row)
            if (action.type === 'edit') {
              handle.normalizeSkillCommand(action.text)
              const attachment = payload.attachment
              const boardImportPath = presetFor(activeSessionId).id === 'mcu' ? boardImportPathFromText(action.text) : undefined
              submissions.edit(row, { text: action.text, ...(attachment === undefined ? {} : {
                attachment: { ...attachment, text: action.text + attachment.text.slice(payload.text.length), display: { ...attachment.display, text: action.text } },
              }), ...(boardImportPath === undefined ? {} : { boardImportPath }) })
              durableQueue.set(id, { token: row.token, text: action.text })
              notify()
              return { accepted: true }
            }
            if (payload.attachment !== undefined || payload.boardImportPath !== undefined || !handle.session.isStreaming || payload.text.startsWith('/')) return { code: 'session/steer-unavailable' }
            dispatchedSubmissions.add(id)
            handle.steerSubmission(payload.text, submissionIdentity(row))
            durableSteering.set(id, { token: row.token, text: payload.text })
          }
          durableQueue.delete(id)
          notify()
          return { accepted: true }
        } catch { return { code: 'session/update-queue-failed' } }
      }
      // Pi cannot remove just one Agent-core steering item. Legacy queue
      // reconstruction would clear the durable item as a side effect.
      if (durableSteering.size > 0) return { code: 'session/update-queue-failed' }
      const index = queueItems.findIndex(item => item.id === itemId)
      if (index === -1) return { code: 'session/queue-item-not-found' }
      // 插话（steer）只在运行中可用：Pi 会把它投递到 steering 通道、先于下一轮 LLM。
      if (action.type === 'steer' && !(run?.state === 'running' || turn !== undefined)) return { code: 'session/steer-unavailable' }
      // 与 ThinkRail 一致的“排空 + 重建”算法：Pi 队列是纯文本、无 id，逐条 clearQueue 后按原顺序重投。
      if ((queueRecovery?.status === 'failed' || queueRecovery?.status === 'rebuilding') && queueRecovery.acknowledgedAt === undefined) return { code: 'session/update-queue-failed' }
      const original = queueItems.map(item => ({ ...item }))
      rebuildingQueue = true
      try {
        const result = await rebuildCodingQueue(original, { itemId, action }, {
          persist: record => { handle.appendMetadata(QUEUE_RECOVERY_METADATA, record); queueRecovery = record },
          clear: () => { handle.session.clearQueue() },
          enqueue: async item => { if (item.lane === 'steer') await handle.session.steer(item.text); else await handle.session.followUp(item.text) },
          actual: () => ({ steering: handle.session.getSteeringMessages(), followUp: handle.session.getFollowUpMessages() }),
        })
        queueRecovery = result.recovery
        if (!result.accepted) {
          if (goal?.activation === 'armed') { goal = { ...goal, activation: 'disarmed' }; persistCapabilities() }
          return { code: 'session/update-queue-failed' }
        }
        return { accepted: true }
      } catch {
        if (goal?.activation === 'armed') { goal = { ...goal, activation: 'disarmed' }; persistCapabilities() }
        return { code: 'session/update-queue-failed' }
      } finally {
        rebuildingQueue = false
        syncQueue(handle.session.getSteeringMessages(), handle.session.getFollowUpMessages())
        notify()
      }
      })
    },
    acknowledgeQueueRecovery(input): Promise<boolean> {
      return serializeQueueOperation(async () => {
        const handle = session
        if (disposed || status.status !== 'ready' || handle === undefined) return false
        if (submissionRecovery?.id === input.recoveryId) {
          try {
            if (!submissions?.acknowledge(input)) return false
            submissionRecovery = submissions.recovery()
            notify()
            await drainDurableQueue()
            return true
          } catch { return false }
        }
        const acknowledged = acknowledgeCodingQueueRecovery(queueRecovery, input, Date.now())
        if (acknowledged === undefined) return false
        try { handle.appendMetadata(QUEUE_RECOVERY_METADATA, acknowledged) }
        catch { return false }
        queueRecovery = acknowledged
        notify()
        await drainDurableQueue()
        return true
      })
    },
    async compactContext(instructions?: string): Promise<boolean> {
      if (finalizing()) await settleFinalizing()
      const handle = session
      if (disposed || status.status !== 'ready' || handle === undefined || refreshingResources || compacting || turnStarting || turn !== undefined || finalizing() || run?.state === 'running') return false
      compacting = true
      notify()
      try {
        await handle.compact(instructions)
        return !disposed && session === handle
      } finally {
        compacting = false
        notify()
      }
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
    async modelCatalog(): Promise<readonly import('@agent-desktop/runtime-pi').ModelCatalogEntryView[]> {
      if (finalizing()) await settleFinalizing()
      refreshModelMetadata()
      return configuredCatalog()
    },
    async refreshModelCatalog(providerId?: string) {
      if (finalizing()) await settleFinalizing()
      const result = await refreshProviderCatalogs(await getProviderRuntime(), providerId === undefined ? {} : { providerId })
      refreshModelMetadata()
      return { models: await configuredCatalog(), aborted: result.aborted, failedProviders: result.failedProviders }
    },
    async setProviderApiKey(providerId: string, apiKey: string): Promise<boolean> {
      const saved = await setProviderApiKey(await getProviderRuntime(), providerId, apiKey)
      if (saved && status.status === 'idle' && session === undefined && activeSessionId !== '') {
        await switchTo(activeSessionId)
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
    async probeCustomEndpoint(baseUrl: string, apiKey?: string): Promise<import('@agent-desktop/runtime-pi').CustomEndpointModelView[]> {
      return probeCustomEndpoint({ baseUrl, ...(apiKey === undefined ? {} : { apiKey }) })
    },
    knowledgeBinding() {
      return knowledgeBindingView
    },
    async readCommandOutput(toolCallId: string): Promise<{ command: string; exitCode: number | null; stdout: string; stderr: string } | undefined> {
      const entry = commandOutputs.get(toolCallId)
      if (entry === undefined) return undefined
      return { command: entry.command, exitCode: entry.exitCode, stdout: entry.stdout, stderr: entry.stderr }
    },
    async turnChangesList(): Promise<readonly { readonly seq: number; readonly summary: CodingTurnChangesSummary }[]> {
      return turnChangeRecorders.get(activeSessionId)?.list() ?? []
    },
    async turnChangesSummary(seq: number): Promise<CodingTurnChangesSummary | undefined> {
      return turnChangeRecorders.get(activeSessionId)?.summary(seq)
    },
    async turnChangesDiff(seq: number, index: number): Promise<CodingTurnChangesDiff | undefined> {
      return turnChangeRecorders.get(activeSessionId)?.diff(seq, index)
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
      const scanning = turnEndScan
      if (scanning !== undefined) await scanning.catch(() => undefined)
      const context = revertContext()
      const baseline = turnBaseline
      const current = await readGitWorktreeSnapshot(workspaceRoot)
      // 归类以回合结束快照为准；实时状态只用于验证文件工具路径现在是否仍可撤回。
      const classification = turnEndSnapshot ?? current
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
      for (const path of fileBackups.keys()) {
        const backup = fileBackups.get(path)
        const conflicted = fileConflicts.has(path)
        let revertible = false
        let blockedReason: string | undefined
        if (reason === undefined && !conflicted) {
          const expected = fileAfterChanges.get(path)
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
          const blocked = members.length !== group.length || members.some(member => !member.file.revertible || fileConflicts.has(member.file.path))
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
          if (fileBackups.has(path) || internalChangePath(path)) continue
          const preexisting = baseline === undefined || baselineEntries?.has(path) === true
          files.push({ path, revertible: false, origin: preexisting ? 'preexisting' : 'turn-change',
            reason: preexisting ? '轮次开始前已有改动，不能自动撤回。'
              : baselineEntries === undefined ? '本轮 Git 基线不可用，无法确认改动来源，不能自动撤回。'
              : '该改动不是文件工具写入的，来源不明，不能自动撤回。' })
        }
      }
      const hasRevertible = files.some(file => file.origin === 'file-tool' && file.revertible)
      if (reason === undefined && !hasRevertible) {
        reason = fileBackups.size === 0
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
        const backup = fileBackups.get(file.path)
        const expectedAfter = fileAfterChanges.get(file.path)
        if (backup === undefined || expectedAfter === undefined) throw new Error('snapshot missing')
        const absolute = visiblePath(file.path)
        if (backup === 'directory') mkdirSync(absolute)
        else if (backup === null) { if (expectedAfter !== null) rmSync(absolute) }
        else atomicWriteFile(absolute, backup)
        reverted.push(file.path)
        changedFiles.delete(file.path)
      }
      const canRestore = (file: CodingChangePreview['files'][number]): boolean => {
        if (!file.revertible || fileConflicts.has(file.path)) return false
        const backup = fileBackups.get(file.path)
        const expectedAfter = fileAfterChanges.get(file.path)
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
        clearFileSnapshots(true)
        turnEndSnapshot = undefined
      } else {
        // 部分成功时只清掉已恢复路径，冲突路径保留首次备份供用户核对/重试，基线继续保留。
        for (const path of reverted) {
          fileBackups.delete(path)
          fileAfterChanges.delete(path)
          fileConflicts.delete(path)
        }
        fileSnapshotVersion += 1
      }
      notify()
      return { reverted, conflicts }
    },
    async dispose() {
      questions.closeAll('invalidated')
      if (disposed) return
      disposed = true
      releaseKnowledgeTurnLease()
      attachmentDrafts.clear()
      attachmentMetadata = new Map()
      approvals.cancelAll()
      try {
        await session?.session.abort()
      } catch {
        // 关闭失败不阻塞清理
      }
      unsubscribeEvents?.()
      unsubscribeEvents = undefined
      await backgroundJobs?.dispose()
      backgroundJobs = undefined
      terminal?.dispose()
      terminal = undefined
      session?.dispose()
      session = undefined
      binding?.dispose()
      binding = undefined
      await mcp?.close()
      mcp = undefined
      await Promise.all([...turnChangeRecorders.keys()].map(sessionId => turnChangeRecorders.get(sessionId)?.dispose()))
      turnChangeRecorders.clear()
      listeners.clear()
    },
  }
}
