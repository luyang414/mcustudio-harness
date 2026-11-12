/** Coding 会话的桌面服务：默认产品路径，不加载 task 契约，不装配 Proposal/Verifier。 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  createCodingTools,
  codingCommandAccess,
  createCommandOutputStore,
  workspacePath,
  protectedWorkspaceName,
  transcriptOf,
  type ApprovalView,
  type TranscriptMessage,
} from '@agent-desktop/agent-host'
import { SemanticEventStore } from '@agent-desktop/event-store'
import type { CodingAttachmentError, CodingAttachmentStage, CodingAttachmentUpload, CodingImageBytes,
  CodingPromptAttachments, CodingSessionSummary, CodingTerminalView, CodingToolCallView, FileEntryView } from '@agent-desktop/desktop-protocol'
import {
  createModelBinding,
  forkHostSession,
  openHostSession,
  readModelConfig,
  type ApprovalDecision,
  type ApprovalDescriptor,
  type ApprovalGate,
  type ApprovalRequest,
  type HostMessageEntry,
  type HostSessionHandle,
  type ModelBinding,
  type ModelProviderConfig,
  type ToolDefinition,
} from '@agent-desktop/runtime-pi'
import { resolveExecutable, type SandboxEnforcement } from '@agent-desktop/sandbox'
import { persistModel, readPersistedModel } from './model-config.js'
import { sessionFeedback } from './coding-feedback.js'
import type { CodingFeedbackRequest, CodingFeedbackResult } from '@agent-desktop/desktop-protocol'
import { readCodingSessionEntries, readCodingSessionCatalog, persistCodingSessions } from './coding-session-catalog.js'
import { CodingTerminalManager } from './coding-terminal.js'
import { projectCodingMessages, toolResultFields, toolViewText } from './coding-messages.js'
import { ATTACHMENT_METADATA, CodingAttachmentDrafts, committedImage, restoreAttachmentMetadata, type PreparedAttachments } from './coding-attachments.js'
import {
  sessionFileFor,
  type HostService,
  type HostSnapshot,
  type SessionStatusView,
} from './service.js'

export interface CodingWorkspaceConfig {
  workspaceRoot: string
  sessionId: string
  runId: string
  model?: ModelProviderConfig
  prompt?: string
}

export interface CodingServiceDeps {
  createModel?: (config: ModelProviderConfig) => Promise<ModelBinding>
}

/** Coding 服务在通用 HostService 之上的必需能力。 */
const execFileAsync = promisify(execFile)

export interface CodingService extends HostService {
  stageAttachment(upload: CodingAttachmentUpload): Promise<CodingAttachmentStage>
  readImageAttachment(attachmentId: string): CodingImageBytes | undefined
  submitAttachments(text: string, receipts: readonly string[]): Promise<{ accepted: boolean; attachmentError?: CodingAttachmentError }>
  configureModel(config: ModelProviderConfig): Promise<boolean>
  setPermissionMode(mode: 'read-only' | 'workspace-write' | 'danger-full-access'): Promise<boolean>
  selectModel(providerId: string, modelId: string, reasoningEffort?: string): Promise<boolean>
  forkSession(sourceMessageId: string): Promise<string | undefined>
  feedback(request: CodingFeedbackRequest): Promise<CodingFeedbackResult>
  createSession(name?: string): Promise<string | undefined>
  switchSession(sessionId: string): Promise<boolean>
  renameSession(sessionId: string, name: string): Promise<boolean>
  removeSession(sessionId: string): Promise<boolean>
  listFiles(path?: string): Promise<readonly FileEntryView[]>
  readFile(path: string): Promise<{ path: string; text: string; truncated: boolean } | undefined>
  revertChanges(): Promise<{ reverted: readonly string[]; conflicts: readonly string[] }>
  compactContext(instructions?: string): Promise<boolean>
  terminalOpen(): Promise<{ id: string }>
  terminalInput(data: string): Promise<boolean>
  terminalResize(cols: number, rows: number): Promise<boolean>
  terminalClose(): Promise<boolean>
  gitStatus(): Promise<{ status: string; diff: string }>
  searchFiles(query: string, path?: string): Promise<{ matches: readonly string[]; truncated: boolean }>
  readCommandOutput(toolCallId: string): Promise<{ command: string; exitCode: number | null; stdout: string; stderr: string } | undefined>
  listModels(): Promise<readonly { providerId: string; modelId: string; name: string }[]>
}

interface PendingApproval {
  toolCallId: string
  executable: string | null
  view: ApprovalView & { readonly toolCallId: string }
  resolve(decision: ApprovalDecision): void
  timer: ReturnType<typeof setTimeout>
}

const APPROVAL_TIMEOUT_MS = 60_000
type SessionEvent = Parameters<Parameters<HostSessionHandle['session']['subscribe']>[0]>[0]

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

function sameBytes(left: Buffer | null, right: Buffer | null): boolean {
  if (left === null || right === null) return left === right
  return left.equals(right)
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

/** 一个只存在于 Coding 服务内的审批队列；不写 Proposal，不复用 task ApprovalService。 */
class CodingApprovalGate implements ApprovalGate {
  private readonly pending = new Map<string, PendingApproval>()
  private readonly approvedTickets = new Map<string, string>()
  /** 快照刷新回调：pending 集合变化时由服务通知 UI。 */
  onChange: (() => void) | undefined

  request(request: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision> {
    return new Promise<ApprovalDecision>((resolve) => {
      const id = idOf(request.toolCallId)
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.onChange?.()
        resolve({ status: 'timeout', reason: 'approval timed out' })
      }, APPROVAL_TIMEOUT_MS)
      const entry: PendingApproval = {
        toolCallId: request.toolCallId,
        executable: request.executable,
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
          external: null,
          expiresAt: request.expiresAt ?? new Date(Date.now() + APPROVAL_TIMEOUT_MS).toISOString(),
          requestedAt: new Date().toISOString(),
        },
        resolve: (decision) => resolve(decision),
        timer,
      }
      this.pending.set(id, entry)
      this.onChange?.()
      if (signal !== undefined) {
        if (signal.aborted) {
          clearTimeout(timer)
          this.pending.delete(id)
          this.onChange?.()
          resolve({ status: 'aborted', reason: 'aborted before approval' })
          return
        }
        signal.addEventListener('abort', () => {
          const current = this.pending.get(id)
          if (current === undefined) return
          clearTimeout(timer)
          this.pending.delete(id)
          this.onChange?.()
          resolve({ status: 'aborted', reason: 'aborted' })
        }, { once: true })
      }
    })
  }

  decide(approvalId: string, decision: 'approved' | 'denied'): boolean {
    const entry = this.pending.get(approvalId)
    if (entry === undefined) return false
    clearTimeout(entry.timer)
    this.pending.delete(approvalId)
    if (decision === 'approved' && entry.executable !== null) {
      this.approvedTickets.set(entry.toolCallId, entry.executable)
    }
    entry.resolve({ status: decision })
    this.onChange?.()
    return true
  }

  ticketFor(toolCallId: string): string | undefined {
    const executable = this.approvedTickets.get(toolCallId)
    this.approvedTickets.delete(toolCallId)
    return executable
  }

  cancelAll(): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.resolve({ status: 'aborted', reason: 'cancelled' })
      this.pending.delete(id)
    }
    this.approvedTickets.clear()
    this.onChange?.()
  }

  views(): readonly ApprovalView[] {
    return [...this.pending.values()].map((entry) => entry.view)
  }
}

function trustedPathOf(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env.MCU_TRUSTED_PATH
  if (raw === undefined || raw.trim() === '') return undefined
  if (!isAbsolute(raw)) throw new Error('MCU_TRUSTED_PATH must be an absolute path')
  return raw
}

interface CodingRunState {
  runId: string
  turnId?: string
  messageTurnId?: string
  attachmentDisplay?: CodingPromptAttachments
  state: 'idle' | 'running' | 'cancelled' | 'failed'
  startedAt: number
}

export function createCodingService(
  config: CodingWorkspaceConfig,
  env: NodeJS.ProcessEnv = process.env,
  deps: CodingServiceDeps = {},
): CodingService {
  const workspaceRoot = resolve(config.workspaceRoot)
  const workspaceId = `workspace-${createHash('sha256').update(process.platform === 'win32' ? workspaceRoot.toLowerCase() : workspaceRoot).digest('hex')}`
  const stateRoot = join(workspaceRoot, '.mcu-desktop')
  const agentDir = join(stateRoot, 'agent')
  const initialSessions = readCodingSessionEntries(stateRoot, config.sessionId)
  const sessions = new Map<string, CodingSessionSummary>(initialSessions.map((entry) => [entry.id, entry]))
  let activeSessionId = sessions.has(config.sessionId) ? config.sessionId : (initialSessions[0]?.id ?? config.sessionId)
  let sessionFile = sessionFileFor(agentDir, activeSessionId)
  const listeners = new Set<(snapshot: HostSnapshot) => void>()
  const approvals = new CodingApprovalGate()
  const commandOutputs = createCommandOutputStore()
  const toolCalls: Array<{ -readonly [K in keyof CodingToolCallView]: CodingToolCallView[K] }> = []
  const liveToolCalls = new Map<string, typeof toolCalls[number]>()
  let transcript: TranscriptMessage[] = []
  const changedFiles = new Set<string>()
  const fileBackups = new Map<string, Buffer | null>()
  const fileAfterChanges = new Map<string, Buffer | null>()
  let session: HostSessionHandle | undefined
  let unsubscribeEvents: (() => void) | undefined
  let binding: ModelBinding | undefined
  let terminal: CodingTerminalManager | undefined
  const readOnlyLimit = env.MCU_SANDBOX_MODE === 'read-only'
  const permissionFile = join(stateRoot, 'config', 'permissions.json')
  let permissionMode: 'read-only' | 'workspace-write' | 'danger-full-access' = readOnlyLimit ? 'read-only' : 'workspace-write'
  if (!readOnlyLimit) {
    try {
      const stored: unknown = JSON.parse(readFileSync(permissionFile, 'utf8')).mode
      if (stored === 'read-only' || stored === 'danger-full-access') permissionMode = stored
    } catch { /* Use the startup default. */ }
  }
  let enforcementSummary: { mode: 'read-only' | 'workspace-write' | 'danger-full-access'; level: 'acl' | 'acl-partial' | 'degraded' | 'unrestricted' | 'denied'; reasons: readonly string[] } = {
    mode: permissionMode,
    level: 'denied',
    reasons: ['会话尚未执行命令：隔离能力未探测'],
  }
  let eventStore: SemanticEventStore | undefined
  let modelConfig: ModelProviderConfig | undefined = config.model
  let status: SessionStatusView = { status: 'idle', mode: 'coding' }
  let run: CodingRunState | undefined
  let started = false
  let disposed = false
  let streamingAssistant = ''
  let history: readonly HostMessageEntry[] = []
  const attachmentDrafts = new CodingAttachmentDrafts()
  let attachmentMetadata = new Map<string, CodingPromptAttachments>()
  const supportsImages = () => session?.session.model?.input.includes('image') === true
  let streamingMessage: Extract<HostMessageEntry['message'], { role: 'assistant' }> | undefined
  let lastError: string | undefined
  let turn: Promise<void> | undefined
  let compacting = false
  let turnFailure: unknown

  const selectedReasoning = () => {
    const raw = session?.readMetadata('desktop.model-selection').at(-1)
    const effort = typeof raw === 'object' && raw !== null ? (raw as { reasoningEffort?: unknown }).reasoningEffort : undefined
    return binding?.model.reasoning === true ? session?.session.getAvailableThinkingLevels().find(value => value === effort) : undefined
  }

  const snapshot = (): HostSnapshot => {
    const contextUsage = session?.contextUsage()
    const runState = run?.state === 'running'
      ? 'running'
      : run?.state === 'cancelled'
        ? 'cancelled'
        : run?.state === 'failed'
          ? 'failed'
          : 'idle'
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
      mcp: [],
      session: { ...status },
      recovery: { orphanRuns: [], unknownExecutions: [] },
      transcript: [...transcript],
      coding: {
        workspaceRoot,
        workspaceId,
        sessionId: activeSessionId,
        ...(runState === 'running' && run?.turnId !== undefined ? { activeTurnId: run.turnId } : {}),
        ...(runState === 'running' && run?.messageTurnId !== undefined ? { activeMessageTurnId: run.messageTurnId } : {}),
        ...(modelConfig === undefined
          ? {}
          : {
              model: {
                providerId: modelConfig.providerId,
                modelId: modelConfig.modelId,
                reasoningEfforts: binding?.model.reasoning === true ? session?.session.getAvailableThinkingLevels() ?? [] : [],
                ...(selectedReasoning() === undefined ? {} : { reasoningEffort: selectedReasoning()! }),
                api: modelConfig.api,
                ...(modelConfig.baseUrl === undefined ? {} : { baseUrl: modelConfig.baseUrl }),
                ...(modelConfig.displayName === undefined ? {} : { displayName: modelConfig.displayName }),
                configured: binding !== undefined && (modelConfig.apiKey !== undefined
                  || config.model !== undefined
                  || (env.MCU_MODEL_API_KEY?.trim() ?? '') !== ''),
              },
            }),
        permissionMode,
        permissionOptions: readOnlyLimit ? ['read-only'] : ['read-only', 'workspace-write', 'danger-full-access'],
        toolCalls: toolCalls.map((call) => ({ ...call })),
        messages: projectCodingMessages(history, streamingMessage, runState === 'running', liveToolCalls.values(), attachmentMetadata),
        sessions: [...sessions.values()],
        ...(contextUsage === undefined ? {} : { contextUsage: {
          ...contextUsage,
          percent: contextUsage.percent === null ? null : Math.min(100, Math.max(0, Math.round(contextUsage.percent))),
        } }),
        ...(compacting ? { compacting: true } : {}),
        ...(terminal?.view() === undefined ? {} : { terminal: terminal?.view() as CodingTerminalView }),
        ...(streamingAssistant === '' ? {} : { streamingText: streamingAssistant }),
      },
    }
  }

  const notify = (): void => {
    const current = snapshot()
    for (const listener of Array.from(listeners)) listener(current)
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
    persistCodingSessions(stateRoot, [...sessions.values()])
  }
  approvals.onChange = notify
  terminal = new CodingTerminalManager(workspaceRoot, notify)

  const descriptor: ApprovalDescriptor = {
    describe(input: unknown, toolName: string, toolCallId: string): ApprovalRequest {
      const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
      if (toolName !== 'exec_command') throw new Error(`coding approval unsupported tool: ${toolName}`)
      const command = typeof raw['command'] === 'string' ? raw['command'] : ''
      const args = Array.isArray(raw['args']) ? raw['args'].filter((arg): arg is string => typeof arg === 'string') : []
      if (command === '') throw new Error('exec_command approval requires command')
      const access = codingCommandAccess(raw, permissionMode)
      const trustedPath = trustedPathOf(env) ?? env.PATH ?? process.env.PATH ?? ''
      let executable = resolveExecutable(command, trustedPath) ?? null
      if (executable !== null && process.platform === 'win32' && !/\.(?:exe|com)$/i.test(executable)) {
        executable = resolveExecutable('cmd.exe', trustedPath) ?? executable
      }
      if (executable === null) throw new Error(`command not found in trusted PATH: ${command}`)
      const cwdRaw = typeof raw['cwd'] === 'string' && raw['cwd'] !== '' ? raw['cwd'] : null
      const cwd = cwdRaw === null ? null : workspacePath(workspaceRoot, cwdRaw)
      const inputHash = createHash('sha256').update(JSON.stringify(input)).digest('hex')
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
        ...(cwd === null ? {} : { cwd }),
        expiresAt: new Date(Date.now() + APPROVAL_TIMEOUT_MS).toISOString(),
        evidenceRef: 'coding:exec_command',
        external: null,
      }
    },
  }

  const eventText = (event: SessionEvent): void => {
    if (event.type === 'tool_execution_start') {
      const { toolCallId: id, toolName: name } = event
      const args = toolViewText(event.args ?? {})
      const index = toolCalls.findIndex((call) => call.id === id)
      const call = { id, name, status: 'running' as const, args }
      if (index === -1) toolCalls.push(call)
      else toolCalls[index] = call
      liveToolCalls.set(id, call)
      notify()
      return
    }
    if (event.type === 'tool_execution_update') {
      const call = liveToolCalls.get(event.toolCallId)
      if (call !== undefined) {
        call.args = toolViewText(event.args ?? call.args)
        Object.assign(call, toolResultFields(event.partialResult, false), { status: 'running' })
      }
      notify()
      return
    }
    if (event.type === 'tool_execution_end') {
      const call = liveToolCalls.get(event.toolCallId)
      if (call !== undefined) {
        Object.assign(call, toolResultFields(event.result, event.isError))
      }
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
      if (run !== undefined) run.state = event.aborted ? 'cancelled' : 'idle'
      notify()
    }
    if (event.type === 'compaction_end') notify()
  }

  const open = async (): Promise<void> => {
    if (binding === undefined) return
    mkdirSync(dirname(sessionFile), { recursive: true })
    eventStore = eventStore ?? SemanticEventStore.open(join(stateRoot, 'events'))
    const handle = await openHostSession({
      cwd: workspaceRoot,
      agentDir,
      sessionFile,
      sessionId: activeSessionId,
      runId: run?.runId ?? config.runId,
      systemPrompt: 'You are a coding agent. Work only inside the selected workspace and use the available tools to understand and change real code.',
      ...(existsSync(sessionFile) ? { resume: true } : {}),
      modelRuntime: binding.runtime,
      model: binding.model,
      mode: 'coding',
      codingTools: (ledger): readonly ToolDefinition[] => {
        const trustedPath = trustedPathOf(env)
        return createCodingTools({
          workspaceRoot,
          ledger,
          mode: permissionMode,
          ...(env.MCU_COMMAND_ALLOWLIST === undefined || env.MCU_COMMAND_ALLOWLIST.trim() === ''
            ? {}
            : { commandAllowlist: env.MCU_COMMAND_ALLOWLIST.split(',').map((item) => item.trim()).filter(Boolean) }),
          ...(trustedPath === undefined ? {} : { trustedPath }),
          onFileChanged: (path) => {
            changedFiles.add(path)
            try {
              const absolute = visiblePath(path)
              fileAfterChanges.set(path, existsSync(absolute) ? readFileSync(absolute) : null)
            } catch {
              fileAfterChanges.set(path, null)
            }
          },
          onFileBeforeChange: (path, before) => {
            if (!fileBackups.has(path)) fileBackups.set(path, before)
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
        })
      },
      sink: {
        append: (sessionId, type, payload) => eventStore?.append(sessionId, type, payload),
      },
      approval: approvals,
      descriptor,
      hooks: {
        onApprovalRequested() {
          notify()
        },
        onApprovalDecided() {
          notify()
        },
        onModelStoppedWithoutCompletion(aborted) {
          if (run !== undefined) run.state = aborted ? 'cancelled' : 'idle'
          notify()
        },
      },
    })
    session = handle
    handle.session.setThinkingLevel(selectedReasoning() ?? 'off')
    history = handle.messageHistory()
    updateSessionSummary()
    attachmentMetadata = restoreAttachmentMetadata(handle.readMetadata(ATTACHMENT_METADATA))
    const restored = handle.session.messages as readonly unknown[]
    if (restored.length > 0) transcript = transcriptOf(restored)
    unsubscribeEvents = handle.session.subscribe(eventText)
  }

  const visiblePath = (input: string | undefined): string => {
    return workspacePath(workspaceRoot, input ?? '.')
  }

  const closeCurrent = (): void => {
    approvals.cancelAll()
    unsubscribeEvents?.()
    unsubscribeEvents = undefined
    session?.dispose()
    session = undefined
    transcript = []
    changedFiles.clear()
    fileBackups.clear()
    fileAfterChanges.clear()
    toolCalls.length = 0
    liveToolCalls.clear()
    streamingAssistant = ''
    history = []
    attachmentDrafts.clear()
    attachmentMetadata.clear()
    streamingMessage = undefined
  }

  const switchTo = async (sessionId: string): Promise<boolean> => {
    if (compacting || turn !== undefined || run?.state === 'running' || !sessions.has(sessionId) || binding === undefined) return false
    closeCurrent()
    activeSessionId = sessionId
    sessionFile = sessionFileFor(agentDir, activeSessionId)
    run = { runId: run?.runId ?? config.runId, state: 'idle', startedAt: Date.now() }
    try {
      await open()
      if (session === undefined) {
        status = { status: 'idle', mode: 'coding', reason: 'model-not-configured' }
        notify()
        return false
      }
      status = { status: 'ready', mode: 'coding', runId: run.runId }
      notify()
      return true
    } catch (error) {
      status = { status: 'failed', mode: 'coding', error: errorText(error) }
      notify()
      return false
    }
  }

  const start = async (): Promise<void> => {
    if (started || disposed) return
    started = true
    status = { status: 'booting', mode: 'coding' }
    notify()
    try {
      const summaries = await readCodingSessionCatalog(workspaceRoot, config.sessionId)
      for (const entry of summaries) sessions.set(entry.id, entry)
      persistCodingSessions(stateRoot, [...sessions.values()])
      const persisted = readPersistedModel(stateRoot)
      const envApiKey = env.MCU_MODEL_API_KEY?.trim()
      modelConfig = modelConfig
        ?? config.model
        ?? readModelConfig(env)
        ?? (persisted === undefined
          ? undefined
          : { ...persisted, ...(envApiKey === undefined || envApiKey === '' ? {} : { apiKey: envApiKey }) })
      if (modelConfig === undefined) {
        status = { status: 'idle', mode: 'coding', reason: 'model-not-configured' }
        notify()
        return
      }
      binding = await (deps.createModel ?? createModelBinding)(modelConfig)
      if (disposed) {
        binding.dispose()
        binding = undefined
        return
      }
      const hasCredential = modelConfig.apiKey !== undefined
        || config.model !== undefined
        || (env.MCU_MODEL_API_KEY?.trim() ?? '') !== ''
      if (!hasCredential) {
        binding.dispose()
        binding = undefined
        status = { status: 'idle', mode: 'coding', reason: 'model-credential-missing' }
        notify()
        return
      }
      run = { runId: config.runId, state: 'idle', startedAt: Date.now() }
      await open()
      if (session === undefined) {
        status = { status: 'idle', mode: 'coding', reason: 'model-not-configured' }
        notify()
        return
      }
      status = { status: 'ready', mode: 'coding', runId: config.runId }
      notify()
      if (config.prompt !== undefined) void submit(config.prompt)
    } catch (error) {
      status = { status: 'failed', mode: 'coding', error: errorText(error) }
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

  const submit = async (text: string, attachments?: readonly string[], prepared?: PreparedAttachments): Promise<{ accepted: boolean; runId?: string }> => {
    if (disposed || status.status !== 'ready' || session === undefined) return { accepted: false }
    if (compacting || turn !== undefined || run?.state === 'running') return { accepted: false }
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
    transcript = [...transcript, { role: 'user', text }]
    const runId = run?.runId ?? config.runId
    run = { runId, turnId: randomUUID(), state: 'running', startedAt: Date.now(),
      ...(prepared === undefined ? {} : { attachmentDisplay: prepared.display }) }
    changedFiles.clear()
    fileBackups.clear()
    fileAfterChanges.clear()
    lastError = undefined
    if (status.error !== undefined) {
      const { error: _previousError, ...withoutError } = status
      status = withoutError
    }
    turnFailure = undefined
    streamingAssistant = ''
    liveToolCalls.clear()
    notify()
    const composed = prepared ?? collectAttachments(text, attachments)
    const startedTurn = session.session.prompt(
      composed.text,
      composed.images.length === 0 ? undefined : { images: composed.images as never },
    ).then(
      () => {
        if (run?.state === 'running') run.state = 'idle'
        notify()
      },
      (error: unknown) => {
        turnFailure = error
        lastError = errorText(error)
        status = { ...status, error: lastError }
        if (run !== undefined) run.state = 'failed'
        notify()
      },
    )
    turn = startedTurn
    void startedTurn.finally(() => {
      if (turn === startedTurn) turn = undefined
    })
    return { accepted: true, runId }
  }

  return {
    mode: 'workspace',
    start,
    snapshot,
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
      await currentTurn?.catch(() => undefined)
      return !disposed && run?.state !== 'failed' && turnFailure === undefined
    },
    submit,
    stageAttachment(upload) {
      return attachmentDrafts.stage(upload, supportsImages())
    },
    readImageAttachment(attachmentId) {
      return committedImage(history, attachmentMetadata, attachmentId)
    },
    async submitAttachments(text, receipts) {
      if (disposed || status.status !== 'ready' || session === undefined || compacting || turn !== undefined || run?.state === 'running') return { accepted: false }
      const prepared = attachmentDrafts.consume(text, receipts, supportsImages())
      if (typeof prepared === 'string') return { accepted: false, attachmentError: prepared }
      return submit(text, undefined, prepared)
    },
    async abort() {
      if (session === undefined) return false
      approvals.cancelAll()
      for (const call of toolCalls) {
        if (call.status === 'running') call.status = 'cancelled'
      }
      await session.session.abort()
      if (run !== undefined && run.state === 'running') run.state = 'cancelled'
      notify()
      return true
    },
    activeTasks() {
      if (status.status === 'booting') return [{ sessionId: activeSessionId, runId: config.runId, state: 'booting' }]
      if (compacting || run?.state === 'running') return [{ sessionId: activeSessionId, runId: run?.runId ?? config.runId, state: 'running' }]
      return []
    },
    buildLog() {
      return undefined
    },
    async configureModel(next: ModelProviderConfig): Promise<boolean> {
      if (compacting || run?.state === 'running') return false
      modelConfig = next
      persistModel(stateRoot, next)
      closeCurrent()
      binding?.dispose()
      binding = undefined
      status = { status: 'idle', mode: 'coding' }
      started = false
      await start()
      return status.status === 'ready'
    },
    async setPermissionMode(mode): Promise<boolean> {
      if (disposed || status.status !== 'ready' || binding === undefined || compacting || turn !== undefined || run?.state === 'running'
        || (mode !== 'read-only' && mode !== 'workspace-write' && mode !== 'danger-full-access') || (readOnlyLimit && mode !== 'read-only')) return false
      if (mode === permissionMode) return true
      const previous = permissionMode
      status = { status: 'booting', mode: 'coding' }
      notify()
      unsubscribeEvents?.()
      session?.dispose()
      session = undefined
      attachmentDrafts.clear()
      permissionMode = mode
      try {
        await open()
        mkdirSync(dirname(permissionFile), { recursive: true })
        writeFileSync(`${permissionFile}.tmp`, JSON.stringify({ mode }), 'utf8')
        renameSync(`${permissionFile}.tmp`, permissionFile)
        status = { status: 'ready', mode: 'coding' }
        notify()
        return true
      } catch (error) {
        permissionMode = previous
        status = { status: 'failed', mode: 'coding', error: errorText(error) }
        notify()
        return false
      }
    },
    async selectModel(providerId, modelId, reasoningEffort): Promise<boolean> {
      if (status.status !== 'ready' || session === undefined || compacting || turn !== undefined || run?.state === 'running'
        || providerId !== modelConfig?.providerId || modelId !== modelConfig.modelId) return false
      const levels = binding?.model.reasoning === true ? session.session.getAvailableThinkingLevels() : []
      const level = reasoningEffort === undefined ? 'off' : levels.find(value => value === reasoningEffort)
      if (level === undefined) return false
      session.session.setThinkingLevel(level)
      session.appendMetadata('desktop.model-selection', reasoningEffort === undefined ? {} : { reasoningEffort })
      notify()
      return true
    },
    async feedback(request): Promise<CodingFeedbackResult> {
      if (session === undefined || disposed || status.status !== 'ready') throw new Error('Session unavailable')
      return sessionFeedback(session, request, id => projectCodingMessages(history, undefined, false, []).some(row => row.id === id && row.role === 'assistant'))
    },
    async createSession(name?: string): Promise<string | undefined> {
      if (compacting || turn !== undefined || run?.state === 'running' || binding === undefined || status.status !== 'ready') return undefined
      const id = `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
      const now = Date.now()
      const entry: CodingSessionSummary = { id, name: name?.trim() || `会话 ${sessions.size + 1}`, titleSource: name?.trim() ? 'user' : 'auto', createdAt: now, updatedAt: now, blank: true }
      sessions.set(id, entry)
      persistCodingSessions(stateRoot, [...sessions.values()])
      if (await switchTo(id)) return id
      return undefined
    },
    async forkSession(sourceMessageId): Promise<string | undefined> {
      if (compacting || turn !== undefined || run?.state === 'running' || session === undefined || status.status !== 'ready') return undefined
      const messages = projectCodingMessages(history, undefined, false, [])
      const boundary = messages.find(row => row.sourceId === sourceMessageId)
      if (boundary?.role !== 'assistant' || boundary.state !== 'complete') return undefined
      const turnMessages = messages.filter(row => row.turnId === boundary.turnId)
      if (turnMessages.at(-1) !== boundary || turnMessages.some(row => row.blocks.some(block => block.type === 'tool-call' && (block.status === 'queued' || block.status === 'running')))) return undefined
      const id = `session-${randomUUID()}`
      const file = sessionFileFor(agentDir, id)
      forkHostSession(sessionFile, file, sourceMessageId, workspaceRoot)
      const now = Date.now()
      sessions.set(id, { id, name: `${sessions.get(activeSessionId)?.name ?? '会话'} · 分支`, titleSource: 'user', createdAt: now, updatedAt: now, blank: false })
      persistCodingSessions(stateRoot, [...sessions.values()])
      return await switchTo(id) ? id : undefined
    },
    async switchSession(sessionId: string): Promise<boolean> {
      return switchTo(sessionId)
    },
    async renameSession(sessionId: string, name: string): Promise<boolean> {
      const entry = sessions.get(sessionId)
      const trimmed = name.trim()
      if (entry === undefined || trimmed === '' || trimmed.length > 256) return false
      sessions.set(sessionId, { ...entry, name: trimmed, titleSource: 'user' })
      persistCodingSessions(stateRoot, [...sessions.values()])
      notify()
      return true
    },
    async removeSession(sessionId: string): Promise<boolean> {
      if (compacting || run?.state === 'running' || !sessions.has(sessionId) || sessions.size <= 1) return false
      const wasActive = sessionId === activeSessionId
      sessions.delete(sessionId)
      persistCodingSessions(stateRoot, [...sessions.values()])
      try {
        rmSync(sessionFileFor(agentDir, sessionId), { force: true })
      } catch {
        // 文件删除失败不改变内存索引；下次启动仍会忽略不存在的会话文件。
      }
      if (wasActive) return switchTo(sessions.values().next().value?.id ?? '')
      notify()
      return true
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
    async compactContext(instructions?: string): Promise<boolean> {
      const handle = session
      if (disposed || status.status !== 'ready' || handle === undefined || compacting || turn !== undefined || run?.state === 'running') return false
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
      const matches: string[] = []
      let expression: RegExp
      try {
        expression = new RegExp(query, 'i')
      } catch {
        return { matches: [], truncated: false }
      }
      const walk = (start: string): void => {
        if (matches.length >= 200) return
        const absolute = visiblePath(start)
        const info = statSync(absolute)
        if (info.isFile()) {
          try {
            const text = readFileSync(absolute, 'utf8')
            const lines = text.split('\n')
            for (let index = 0; index < lines.length && matches.length < 200; index += 1) {
              if (expression.test(lines[index] ?? '')) {
                matches.push(`${relative(workspaceRoot, absolute).replaceAll('\\', '/')}:${index + 1}: ${lines[index]}`)
              }
            }
          } catch {
            // 二进制/不可读文件跳过
          }
          return
        }
        for (const entry of readdirSync(absolute, { withFileTypes: true })) {
          if (matches.length >= 200) return
          if (entry.name === 'node_modules' || protectedWorkspaceName(entry.name) || entry.isSymbolicLink()) continue
          try { walk(join(start, entry.name)) } catch { /* Skip unreadable or unsafe aliases. */ }
        }
      }
      try {
        walk(path ?? '.')
      } catch {
        return { matches: [], truncated: false }
      }
      return { matches, truncated: matches.length >= 200 }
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
    async readCommandOutput(toolCallId: string): Promise<{ command: string; exitCode: number | null; stdout: string; stderr: string } | undefined> {
      const entry = commandOutputs.get(toolCallId)
      if (entry === undefined) return undefined
      return { command: entry.command, exitCode: entry.exitCode, stdout: entry.stdout, stderr: entry.stderr }
    },
    async gitStatus(): Promise<{ status: string; diff: string }> {
      try {
        const status = await execFileAsync('git', ['status', '--porcelain=v1'], {
          cwd: workspaceRoot,
          timeout: 5_000,
          windowsHide: true,
          maxBuffer: 256 * 1024,
        })
        const diff = await execFileAsync('git', ['diff', '--no-ext-diff', '--'], {
          cwd: workspaceRoot,
          timeout: 10_000,
          windowsHide: true,
          maxBuffer: 512 * 1024,
        })
        return { status: status.stdout.slice(0, 64 * 1024), diff: diff.stdout.slice(0, 256 * 1024) }
      } catch {
        return { status: '', diff: '' }
      }
    },
    async revertChanges(): Promise<{ reverted: readonly string[]; conflicts: readonly string[] }> {
      if (run?.state === 'running') return { reverted: [], conflicts: [...fileBackups.keys()] }
      const reverted: string[] = []
      const conflicts: string[] = []
      for (const [path, before] of fileBackups) {
        try {
          const absolute = visiblePath(path)
          const current = existsSync(absolute) ? readFileSync(absolute) : null
          const expectedAfter = fileAfterChanges.get(path)
          if (expectedAfter !== undefined && !sameBytes(current, expectedAfter)) {
            conflicts.push(path)
            continue
          }
          if (before === null) {
            if (existsSync(absolute)) rmSync(absolute)
          } else {
            atomicWriteFile(absolute, before)
          }
          reverted.push(path)
          changedFiles.delete(path)
        } catch {
          conflicts.push(path)
        }
      }
      fileBackups.clear()
      fileAfterChanges.clear()
      notify()
      return { reverted, conflicts }
    },
    async dispose() {
      if (disposed) return
      disposed = true
      attachmentDrafts.clear()
      attachmentMetadata.clear()
      approvals.cancelAll()
      try {
        await session?.session.abort()
      } catch {
        // 关闭失败不阻塞清理
      }
      unsubscribeEvents?.()
      unsubscribeEvents = undefined
      terminal?.dispose()
      terminal = undefined
      session?.dispose()
      session = undefined
      binding?.dispose()
      binding = undefined
      listeners.clear()
    },
  }
}
