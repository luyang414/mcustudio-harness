/** 桌面桥：Electron 主进程只依赖这一层，渲染进程永远拿不到 Node/FS 能力。 */

import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { optionalAbsolutePath, workspaceIdForRoot } from '@mcustudio/workspace-fs'
import { sessionFileFor } from './coding-session-catalog.js'
import { resolveStateRoot } from './state-root.js'
import {
  attachHostSession,
  buildSessionContext,
  createDesktopController,
  type ApprovalView,
  type AttachedHostSession,
  type DesktopController,
  type DesktopSnapshot,
  type SessionContextBuild,
  type TranscriptMessage,
  type VerificationView,
} from '@mcustudio/agent-host'
import { RevisionStore } from '@mcustudio/context-engine'
import { MAX_LOG_BYTES, type ApprovalView as ProtocolApprovalView, type BuildView, type CodingAction, type CodingAttachmentError, type CodingAttachmentStage,
  type CodingAttachmentUpload, type CodingGoalView, type CodingImageBytes, type CodingSubmissionError, type CodingView, type FileEntryView } from '@mcustudio/desktop-protocol'
import { SemanticEventStore } from '@mcustudio/event-store'
import { loadMcpConfig, McpManager } from '@mcustudio/mcp-client'
import { PolicyEngine } from '@mcustudio/policy-engine'
import { ProposalStore } from '@mcustudio/proposal-store'
import {
  createModelBinding,
  readModelConfig,
  type ModelBinding,
  type ModelProviderConfig,
} from '@mcustudio/runtime-pi'
import { resolveExecutable, type SandboxEnforcement, type SandboxMode } from '@mcustudio/sandbox'
import { toolsForMode, type SessionMode } from '@mcustudio/tool-registry'
import { isTerminal, type SuccessContract } from '@mcustudio/verifier'
import { commandKey, loadWorkspaceContract } from './contract.js'

export type HostServiceMode = 'demo' | 'workspace'

/** 会话生命周期：未配置模型时是 idle，不是“运行中”。 */
export interface SessionStatusView {
  status: 'idle' | 'booting' | 'ready' | 'failed'
  /** 模式在装配时固定：chat 只读，task 走审批 + 验证。 */
  mode: SessionMode
  runId?: string
  revisionRef?: string
  /** 未启动原因（机器可读码）。 */
  reason?: string
  error?: string
}

/** 启动恢复结果：孤儿 Run 与“已派发未终态”的执行，全部禁止自动重试。 */
export interface RecoveryView {
  orphanRuns: readonly string[]
  unknownExecutions: readonly string[]
}

export interface HostSnapshot extends DesktopSnapshot {
  session: SessionStatusView
  recovery: RecoveryView
  /** 当前 Session 的对话记录（user / assistant 文本）；UI 只读展示。 */
  transcript: readonly TranscriptMessage[]
  /** 每条待审批项绑定到生成它的 Run；跨 Run 的迟到动作由 Host 拒绝。 */
  pending: readonly ProtocolApprovalView[]
  /** 仅在该 Run 已通过 Verifier 且等待人工验收时存在。 */
  humanVerification?: { runId: string }
  /** 构建状态由真实执行回执投影，不参与 Verifier 判定。 */
  build?: BuildView
  /** Coding 工作台附加视图；旧 chat/task 快照不设置。 */
  coding?: CodingView
}

/** 构建日志：只存在于本实例、当前 Run、指定执行。 */
export interface BuildLogView {
  stdout: string
  stderr: string
  truncated: boolean
}

/** 退出前任务查询的结果：仍在推进的 Run（含启动中）。 */
export interface ActiveTask {
  sessionId: string
  runId: string
  state: string
}

export type CompactContextOutcome = 'compacted' | 'already-compacted' | 'session-too-small' | 'unavailable'

export interface HostService {
  readonly mode: HostServiceMode
  /** 幂等启动：工作区模式会装配模型、MCP、上下文；失败只体现在快照里。 */
  start(): Promise<void>
  snapshot(): HostSnapshot
  decide(id: string, decision: 'approved' | 'denied'): boolean
  /** 人工验收：仅当 Run 处于 awaiting_human_verification 时生效。 */
  human(decision: 'approved' | 'rejected'): boolean
  subscribe(listener: (snapshot: HostSnapshot) => void): () => void
  /** 提交一轮任务：每个任务是一个新 Run，沿用同一 Session 的 transcript。 */
  prompt(text: string, attachments?: readonly string[]): Promise<boolean>
  /** 只受理不等待：RPC 用它在模型运行期间仍能响应停止与审批。 */
  submit(text: string, attachments?: readonly string[], delivery?: 'queue' | 'steer',
    promptTemplate?: Extract<CodingAction, { kind: 'prompt' }>['promptTemplate']): Promise<{ accepted: boolean; runId?: string; skillError?: 'skill-unavailable'; submissionError?: CodingSubmissionError }>
  stageAttachment?(upload: CodingAttachmentUpload): Promise<CodingAttachmentStage>
  readImageAttachment?(attachmentId: string): CodingImageBytes | undefined
  submitAttachments?(text: string, receipts: readonly string[]): Promise<{ accepted: boolean; attachmentError?: CodingAttachmentError; skillError?: 'skill-unavailable' }>
  submitRequest?: import('./coding-service.js').CodingService['submitRequest']
  /** 取消当前 Run，并撤销挂起审批；未就绪或没有在途任务时返回 false。 */
  abort(): Promise<boolean>
  /** 退出前任务查询：没有会话或 Run 已收敛时为空。 */
  activeTasks(): readonly ActiveTask[]
  /** 读取本实例该 Run 某次执行的输出；找不到返回 undefined（对端映射为 not-found）。 */
  buildLog(runId: string, executionId: string): BuildLogView | undefined
  /** Coding 模式的模型配置入口；旧 chat/task 不提供。 */
  configureModel?(config: ModelProviderConfig): Promise<boolean>
  setPermissionMode?(mode: 'read-only' | 'workspace-write' | 'danger-full-access'): Promise<boolean>
  selectModel?(providerId: string, modelId: string, reasoningEffort?: string): Promise<boolean>
  goalGet?(): CodingGoalView | null
  startGoal?(ref: { id: string; revision: number }): Promise<boolean>
  goalCreate?(objective: string, maxGoalRounds?: number): Promise<{ id: string; revision: number } | undefined>
  goalEdit?(ref: { id: string; revision: number }, objective: string): Promise<CodingGoalView | undefined>
  goalPause?(ref: { id: string; revision: number }): Promise<CodingGoalView | undefined>
  goalResume?(ref: { id: string; revision: number }): Promise<CodingGoalView | undefined>
  goalClear?(ref: { id: string; revision: number }): Promise<{ id: string; revision: number } | undefined>
  setPlanMode?(active: boolean): Promise<boolean>
  codingQuery?(query: import('@mcustudio/desktop-protocol').CodingQuery, trustedWorkspaces: readonly import('./coding-session-queries.js').CodingQueryWorkspace[], signal?: AbortSignal): Promise<import('@mcustudio/desktop-protocol').CodingQueryResult>
  answerQuestion?(input: import('../../../packages/desktop-protocol/src/coding-questions.js').CodingQuestionSubmission): Promise<{ accepted: boolean; code?: string }>
  cancelQuestion?(ref: import('../../../packages/desktop-protocol/src/coding-questions.js').CodingQuestionRef): Promise<boolean>
  updateQueue?(itemId: string, action: import('@mcustudio/desktop-protocol').CodingQueueAction): Promise<{ accepted: true } | { code: 'session/queue-item-not-found' | 'session/steer-unavailable' | 'session/update-queue-failed' }>
  acknowledgeQueueRecovery?(input: { recoveryId: string; revision: number }): Promise<boolean>
  forkSession?(sourceMessageId: string): Promise<string | undefined>
  feedback?(request: import('@mcustudio/desktop-protocol').CodingFeedbackRequest): Promise<import('@mcustudio/desktop-protocol').CodingFeedbackResult>
  /** Coding 模式的会话管理；旧 chat/task 不提供。 */
  createSession?(name?: string, agentPreset?: string): Promise<string | undefined>
  switchSession?(sessionId: string, agentPreset?: string): Promise<boolean>
  selectAgentPreset?(agentPreset: string): Promise<import('./coding-service.js').AgentPresetChangeResult>
  renameSession?(sessionId: string, name: string): Promise<boolean>
  removeSession?(sessionId: string): Promise<boolean>
  listFiles?(path?: string): Promise<readonly FileEntryView[]>
  readFile?(path: string): Promise<{ path: string; text: string; truncated: boolean } | undefined>
  previewRevert?(): Promise<import('../../../packages/desktop-protocol/src/coding-changes.js').CodingChangePreview>
  revertChanges?(revision?: string): Promise<{ reverted: readonly string[]; conflicts: readonly string[]; code?: string }>
  turnChangesList?(): Promise<import('@mcustudio/desktop-protocol').CodingTurnChangesList>
  turnChangesSummary?(seq: number): Promise<import('@mcustudio/desktop-protocol').CodingTurnChangesSummaryResult | undefined>
  turnChangesDiff?(seq: number, index: number): Promise<import('@mcustudio/desktop-protocol').CodingTurnChangesDiffResult | undefined>
  compactContext?(instructions?: string): Promise<boolean>
  compactContextOutcome?(instructions?: string): Promise<CompactContextOutcome>
  terminalOpen?(): Promise<{ id: string }>
  terminalInput?(data: string): Promise<boolean>
  terminalResize?(cols: number, rows: number): Promise<boolean>
  terminalClose?(): Promise<boolean>
  gitStatus?(): Promise<{ state: 'available' | 'not-repository' | 'unavailable' | 'failed'; status: string; diff: string; stagedDiff: string; untracked: readonly string[]; truncated: boolean; message?: string }>
  searchFiles?(query: string, path?: string): Promise<{ matches: readonly string[]; truncated: boolean }>
  readCommandOutput?(toolCallId: string): Promise<{ command: string; exitCode: number | null; stdout: string; stderr: string } | undefined>
  listModels?(): Promise<readonly { providerId: string; modelId: string; name: string }[]>
  modelCatalog?(): Promise<readonly import('@mcustudio/runtime-pi').ModelCatalogEntryView[]>
  refreshModelCatalog?(providerId?: string): Promise<{
    readonly models: readonly import('@mcustudio/runtime-pi').ModelCatalogEntryView[]
    readonly aborted: boolean
    readonly failedProviders: readonly string[]
  }>
  providerStatus?(): Promise<import('@mcustudio/runtime-pi').ProviderStatusReportView>
  setProviderApiKey?(providerId: string, apiKey: string): Promise<boolean>
  clearProviderCredential?(providerId: string): Promise<boolean>
  listCustomEndpoints?(): readonly import('@mcustudio/runtime-pi').CustomEndpointView[]
  saveCustomEndpoint?(input: import('@mcustudio/runtime-pi').SaveCustomEndpointInput): import('@mcustudio/runtime-pi').CustomEndpointView
  removeCustomEndpoint?(id: string): readonly import('@mcustudio/runtime-pi').CustomEndpointView[]
  probeCustomEndpoint?(baseUrl: string, apiKey?: string): Promise<readonly import('@mcustudio/runtime-pi').CustomEndpointModelView[]>
  dispose(): Promise<void>
}

const DEMO_APPROVAL: ApprovalView = {
  id: 'demo-proposal-1',
  proposalId: 'demo-proposal-1',
  toolName: 'apply_edit',
  diff: '--- a/src/main.c\n+++ b/src/main.c\n@@ -1,3 +1,3 @@\n void main(void) {\n-  delay(100);\n+  delay_ms(100);\n }\n',
  diffHash: 'demo-diff-hash',
  paths: ['src/main.c'],
  command: null,
  args: [],
  executable: null,
  external: null,
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  requestedAt: new Date().toISOString(),
}

const DEMO_VERIFICATION: VerificationView = {
  verdict: 'partial',
  retryable: true,
  unmetItems: ['compile'],
  repairConditions: ['unmet: compile', 'primary goals unmet'],
  evaluatedAt: Date.now(),
}

/** 演示桥：没有工作区配置时使用，保证 UI 可独立打开；不产生任何真实副作用。 */
export function createDemoService(): HostService {
  let pending: ApprovalView[] = [DEMO_APPROVAL]
  let verification: VerificationView | undefined = DEMO_VERIFICATION
  let runState: HostSnapshot['runState'] = 'running'
  const listeners = new Set<(snapshot: HostSnapshot) => void>()

  const snapshot = (): HostSnapshot => ({
    connected: false,
    runState,
    enforcement: {
      mode: 'workspace-write',
      level: 'degraded',
      reasons: ['demo: ACL 不可用，策略层降级'],
    },
    pending: pending.map((item) => ({
      ...item,
      runId: 'demo-run',
      paths: [...item.paths],
      args: [...item.args],
    })),
    ...(verification === undefined ? {} : { verification }),
    changedFiles: ['src/main.c'],
    mcp: [],
    session: { status: 'idle', mode: 'task', reason: 'demo' },
    recovery: { orphanRuns: [], unknownExecutions: [] },
    transcript: [
      { role: 'user', text: '把 src/main.c 里的 delay(100) 改成 delay_ms(100)。' },
      { role: 'assistant', text: '已生成改动，等待审批。' },
    ],
  })

  const notify = (): void => {
    const current = snapshot()
    for (const listener of Array.from(listeners)) listener(current)
  }

  return {
    mode: 'demo',
    async start(): Promise<void> {},
    snapshot,
    decide(id, decision) {
      const index = pending.findIndex((item) => item.id === id)
      if (index === -1) return false
      pending = pending.filter((item) => item.id !== id)
      if (decision === 'approved') {
        runState = 'awaiting_verification'
        verification = { ...DEMO_VERIFICATION, verdict: 'passed', retryable: false, unmetItems: [], repairConditions: [] }
      } else {
        runState = 'cancelled'
        verification = undefined
      }
      notify()
      return true
    },
    human(decision) {
      if (runState !== 'awaiting_human_verification') return false
      runState = decision === 'approved' ? 'done' : 'failed'
      notify()
      return true
    },
    subscribe(listener) {
      listeners.add(listener)
      listener(snapshot())
      return () => listeners.delete(listener)
    },
    async prompt(): Promise<boolean> {
      return false
    },
    async submit() {
      return { accepted: false }
    },
    async abort(): Promise<boolean> {
      return false
    },
    activeTasks() {
      return []
    },
    buildLog() {
      return undefined
    },
    async dispose() {
      listeners.clear()
    },
  }
}

export interface WorkspaceConfig {
  workspaceRoot: string
  /** task 模式必填；chat 模式可省略（不进入 Verifier）。 */
  contractPath?: string
  sessionId: string
  runId: string
  /** 模式在装配时固定，运行中不可由模型切换。 */
  mode?: SessionMode
  prompt?: string
  mcpConfigPath?: string
  /** 显式模型配置；缺省从环境读取。 */
  model?: ModelProviderConfig
}

function readWorkspaceConfig(env: NodeJS.ProcessEnv): WorkspaceConfig | undefined {
  const workspaceRoot = env.MCU_WORKSPACE_ROOT
  if (!workspaceRoot) return undefined
  const mode: SessionMode = env.MCU_SESSION_MODE === 'chat' ? 'chat' : 'task'
  const contractPath = env.MCU_CONTRACT_PATH
  if (mode === 'task' && !contractPath) return undefined
  const prompt = env.MCU_TASK_PROMPT?.trim()
  const mcpConfigPath = optionalAbsolutePath('MCU_MCP_CONFIG', env.MCU_MCP_CONFIG)
  return {
    workspaceRoot,
    ...(contractPath === undefined ? {} : { contractPath }),
    sessionId: env.MCU_SESSION_ID ?? 'desktop-session',
    runId: env.MCU_RUN_ID ?? `run-${Date.now().toString(36)}`,
    mode,
    ...(prompt === undefined || prompt === '' ? {} : { prompt }),
    ...(mcpConfigPath === undefined || mcpConfigPath === '' ? {} : { mcpConfigPath }),
  }
}

/**
 * Session 文件按 sessionId 稳定映射：同一工作区的不同 Session 不得共享 transcript。
 * 用哈希而不是拼接，避免 sessionId 里的路径字符造成目录穿越或超长文件名。
 */
export { sessionFileFor } from './coding-session-catalog.js'

const CHAT_CONTRACT: SuccessContract = { id: 'chat', version: 1, items: [] }

const IDLE_ENFORCEMENT: SandboxEnforcement = {
  mode: 'workspace-write',
  level: 'denied',
  reasons: ['会话尚未启动：隔离能力未探测，此时不执行任何命令'],
}

function sandboxModeOf(env: NodeJS.ProcessEnv): SandboxMode {
  return env.MCU_SANDBOX_MODE === 'read-only' || env.MCU_SANDBOX_MODE === 'danger-full-access'
    ? env.MCU_SANDBOX_MODE
    : 'workspace-write'
}

/**
 * 可信 PATH 快照：缺省沿用宿主进程 PATH；显式配置必须是绝对路径。
 * 只由启动环境提供，workspace / renderer / 模型都不能写。
 */
function trustedPathOf(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env.MCU_TRUSTED_PATH
  if (raw === undefined || raw.trim() === '') return undefined
  if (!isAbsolute(raw)) throw new Error('MCU_TRUSTED_PATH must be an absolute path')
  return raw
}

/**
 * 验收契约必须进静态前缀：模型看不到合同就无法可靠调用 report_completion，
 * 也判断不出“什么算完成”。这里只用常量字段，不含时间戳/运行期开关。
 */
export function contractPrompt(contract: SuccessContract): string {
  const items = contract.items.map((item) => {
    const tier = item.tier === undefined ? '' : ` [${item.tier}]`
    const required = item.required === false ? '（非必需）' : ''
    return `- ${item.id}${tier}${required}: ${item.description}`
  })
  return [
    `Contract: ${contract.id} (version ${contract.version})`,
    'Acceptance items:',
    ...(items.length === 0 ? ['- (no items)'] : items),
    `When the work is done, call report_completion with contractId "${contract.id}".`,
  ].join('\n')
}

export interface HostServiceDeps {
  /** 测试注入点：默认用真实 provider 注册（装配过程不发网络请求）。 */
  createModel?: (config: ModelProviderConfig) => Promise<ModelBinding>
}

interface RunHandle {
  runId: string
  controller: DesktopController
  session: AttachedHostSession
  unsubscribe: () => void
}

/** 构建目标取契约里唯一的 command 条目；`id` 只用于展示，不参与选择。 */
function buildCommandOf(contract: SuccessContract | undefined): string | undefined {
  const item = contract?.items.find((entry) => entry.check.kind === 'command')
  return item?.check.kind === 'command' ? item.check.commandId : undefined
}

function takeBytes(text: string, budget: number): { text: string; used: number; truncated: boolean } {
  const buffer = Buffer.from(text, 'utf8')
  if (buffer.byteLength <= budget) return { text, used: buffer.byteLength, truncated: false }
  return {
    text: buffer.subarray(0, budget).toString('utf8'),
    used: budget,
    truncated: true,
  }
}

function clampLog(stdout: string, stderr: string, truncated: boolean): BuildLogView {
  const head = takeBytes(stdout, MAX_LOG_BYTES)
  const tail = takeBytes(stderr, Math.max(0, MAX_LOG_BYTES - head.used))
  return {
    stdout: head.text,
    stderr: tail.text,
    truncated: truncated || head.truncated || tail.truncated,
  }
}

/**
 * 生产桥：装配真实 EventStore / ProposalStore / MCP / 模型会话。
 * Session（transcript 文件）与 Run（一次任务）分开管理：每个任务新建一个 Run 与组合根。
 */
export function createHostService(
  config: WorkspaceConfig,
  env: NodeJS.ProcessEnv = process.env,
  deps: HostServiceDeps = {},
): HostService {
  if (!isAbsolute(config.workspaceRoot)) throw new Error('workspaceRoot must be an absolute path')
  const workspaceRoot = resolve(config.workspaceRoot)
  if (config.contractPath !== undefined && !isAbsolute(config.contractPath)) throw new Error('MCU_CONTRACT_PATH must be an absolute path')
  if (config.mcpConfigPath !== undefined && !isAbsolute(config.mcpConfigPath)) throw new Error('MCU_MCP_CONFIG must be an absolute path')
  const configuredId = env.MCU_WORKSPACE_ID?.trim()
  const workspaceId = configuredId !== undefined && /^workspace-[\da-f]{64}$/u.test(configuredId)
    ? configuredId : workspaceIdForRoot(workspaceRoot)
  const stateRoot = resolveStateRoot(workspaceRoot, workspaceId, env)
  const agentDir = join(stateRoot, 'agent')
  if (config.mode === 'coding') throw new Error('coding sessions must use createCodingService')
  const mode: 'chat' | 'task' = config.mode ?? 'task'
  // 每个 Session 一个文件：不同 sessionId 共用 session.jsonl 会把旧对话带进新会话。
  const sessionFile = sessionFileFor(agentDir, config.sessionId)
  const listeners = new Set<(snapshot: HostSnapshot) => void>()

  let status: SessionStatusView = { status: 'idle', mode }
  let recovery: RecoveryView = { orphanRuns: [], unknownExecutions: [] }
  let binding: ModelBinding | undefined
  let events: SemanticEventStore | undefined
  let proposals: ProposalStore | undefined
  let registry: ReturnType<typeof toolsForMode> | undefined
  let policy: PolicyEngine | undefined
  let contract: SuccessContract | undefined
  let context: SessionContextBuild | undefined
  let mcp: McpManager | undefined
  let current: RunHandle | undefined
  let opening = false
  let runSeq = 0
  let started = false
  let disposed = false
  /** 启动/提交中的异步操作：dispose 必须等它收敛，不能“返回后还在发请求”。 */
  const pending = new Set<Promise<unknown>>()
  const track = <T>(operation: Promise<T>): Promise<T> => {
    pending.add(operation)
    const settle = (): void => {
      pending.delete(operation)
    }
    operation.then(settle, settle)
    return operation
  }
  /** 已关闭 Run 的对话记录：UI 在新 Run 打开前仍能看到上一轮内容。 */
  let lastTranscript: readonly TranscriptMessage[] = []
  /** 构建状态：只由契约里唯一的 command 条目 + 真实执行回执投影。 */
  let build: BuildView | undefined
  let buildCommand: string | undefined
  /** 当前 Run 的模型回合；prompt 等待它，submit 不等。 */
  let turn: Promise<void> | undefined
  let turnFailure: unknown
  let trustedPath: string | undefined

  const matchesBuild = (command: string, args: readonly string[]): boolean =>
    buildCommand !== undefined && commandKey(command, args) === buildCommand

  const base = (): DesktopSnapshot | undefined => current?.controller.snapshot()

  const snapshot = (): HostSnapshot => {
    const view = base()
    const runId = current?.runId ?? status.runId ?? config.runId
    return {
      connected: true,
      runState: view?.runState ?? 'idle',
      enforcement: view?.enforcement ?? IDLE_ENFORCEMENT,
      pending: (view?.pending ?? []).map((item) => ({ ...item, runId })),
      ...(view?.verification === undefined ? {} : { verification: view.verification }),
      changedFiles: view?.changedFiles ?? [],
      // 尚未打开 Run 时也要展示 MCP 连接状态：装配失败要能看见，而不是“未配置”。
      mcp: view?.mcp ?? mcp?.health() ?? [],
      session: { ...status },
      recovery,
      transcript: current?.session.transcript() ?? lastTranscript,
      ...(view?.runState === 'awaiting_human_verification' ? { humanVerification: { runId } } : {}),
      ...(build === undefined ? {} : { build }),
    }
  }

  const notify = (): void => {
    const currentSnapshot = snapshot()
    for (const listener of Array.from(listeners)) listener(currentSnapshot)
  }

  const openRun = async (runId: string): Promise<RunHandle> => {
    if (events === undefined || proposals === undefined || registry === undefined || policy === undefined
      || contract === undefined || context === undefined || binding === undefined) {
      throw new Error('host is not bootstrapped')
    }
    mkdirSync(dirname(sessionFile), { recursive: true })
    const controller = createDesktopController({
      workspaceRoot,
      sessionId: config.sessionId,
      runId,
      events,
      proposals,
      policy,
      registry,
      commandAllowlist: (env.MCU_COMMAND_ALLOWLIST ?? 'node').split(',').map((name) => name.trim()).filter(Boolean),
      contract,
      mode,
      sandboxMode: sandboxModeOf(env),
      ...(trustedPath === undefined ? {} : { commandSandbox: { trustedPath } }),
      // 价目未知时不能假装成本预算有效（组合根会拒绝带 maxCost 的契约）。
      modelCostKnown: binding.costKnown,
      // 会话文件、事件、提案、Revision 都在 Host 自有目录：不能被当成工作区改动。
      hostStatePaths: [stateRoot],
      ...(mcp === undefined ? {} : { mcp }),
      onCommandNotFound: (call) => {
        if (!matchesBuild(call.command, call.args)) return
        build = {
          runId,
          status: 'unavailable',
          command: call.command,
          args: [...call.args],
          reason: {
            code: 'command-not-found',
            message: `未找到可执行文件：${call.command}`,
          },
        }
        notify()
      },
      onToolDispatched: (call) => {
        if (!matchesBuild(call.command, call.args)) return
        build = {
          runId,
          executionId: call.toolCallId,
          status: 'running',
          command: call.command,
          args: [...call.args],
        }
        notify()
      },
      onToolCompleted: (call) => {
        if (!matchesBuild(call.command, call.args)) return
        build = {
          runId,
          executionId: call.toolCallId,
          status: call.observation.exitCode === 0 ? 'passed' : 'failed',
          command: call.command,
          args: [...call.args],
          exitCode: call.observation.exitCode,
        }
        notify()
      },
    })
    let session: AttachedHostSession
    try {
      session = await attachHostSession({
        controller,
        model: binding,
        events,
        cwd: workspaceRoot,
        agentDir,
        sessionFile,
        sessionId: config.sessionId,
        runId,
        context: context.provider,
        revisionRef: context.revisionRef,
        // 同一 Session 的后续 Run（含进程重启后）从该 Session 的文件恢复 transcript。
        ...(existsSync(sessionFile) && statSync(sessionFile).size > 0 ? { resume: true } : {}),
      })
    } catch (error) {
      controller.dispose()
      throw error
    }
    const unsubscribe = controller.subscribe(() => notify())
    return { runId, controller, session, unsubscribe }
  }

  const retire = (handle: RunHandle): void => {
    const state = handle.controller.snapshot().runState
    // 先留存对话：dispose 之后句柄不可读，UI 不应因为下一轮开始而清空历史。
    lastTranscript = handle.session.transcript()
    try {
      if (state !== 'idle' && !isTerminal(state)) {
        // chat 没有 task 状态机：按 chat 自己的终态收敛，避免写出两条 run.state_changed。
        if (handle.controller.composition.mode === 'chat') {
          if (state === 'running') handle.controller.composition.chat?.settle('cancelled')
        } else {
          handle.controller.composition.host.cancel()
        }
      }
    } finally {
      handle.unsubscribe()
      handle.session.dispose()
      handle.controller.dispose()
    }
  }

  const start = async (): Promise<void> => {
    if (started || disposed) return
    started = true
    status = { status: 'booting', mode }
    notify()
    try {
      trustedPath = trustedPathOf(env)
      // 契约先校验再装配模型/MCP：缺失、越界或语义不合格不产生任何外部副作用。
      const loadedContract = config.contractPath === undefined
        ? CHAT_CONTRACT
        : loadWorkspaceContract(workspaceRoot, config.contractPath)
      const modelConfig = config.model ?? readModelConfig(env)
      if (modelConfig === undefined) {
        // 没配模型不是错误：窗口仍可查看审批/隔离状态，只是没有会话。
        status = { status: 'idle', mode, reason: 'model-not-configured' }
        notify()
        return
      }
      binding = await (deps.createModel ?? createModelBinding)(modelConfig)
      if (disposed) {
        binding.dispose()
        binding = undefined
        return
      }

      if (mode === 'chat' && config.mcpConfigPath !== undefined && existsSync(config.mcpConfigPath)) {
        // chat 只读会话不得挂外部副作用；宁可装配失败也不静默忽略配置。
        throw new Error('chat mode does not support mcp tools')
      }
      if (config.mcpConfigPath !== undefined && existsSync(config.mcpConfigPath)) {
        const mcpConfig = loadMcpConfig(config.mcpConfigPath)
        mcp = await McpManager.open({
          servers: mcpConfig.servers,
          workspaceRoot,
          resolveExecutable: (command) => resolveExecutable(command, env.PATH ?? env.Path ?? '', process.platform),
        })
        if (disposed) {
          await mcp.close()
          mcp = undefined
          binding.dispose()
          binding = undefined
          return
        }
      }

      contract = loadedContract
      buildCommand = buildCommandOf(contract)
      // 注册表只在这里创建：MCP 工具的登记由组合根唯一负责，桥接不再重复注册。
      registry = toolsForMode(mode)
      events = SemanticEventStore.open(join(stateRoot, 'events'))
      proposals = ProposalStore.open(join(stateRoot, 'proposals'))
      policy = new PolicyEngine(registry, { workspaceRoot })

      // 启动恢复：先用一个临时组合根扫描上次遗留，再把结果带进快照。
      const bootstrap = createDesktopController({
        workspaceRoot,
        sessionId: config.sessionId,
        runId: config.runId,
        events,
        proposals,
        policy,
        registry,
        commandAllowlist: [],
        contract,
        mode,
        sandboxMode: sandboxModeOf(env),
        modelCostKnown: binding.costKnown,
        hostStatePaths: [stateRoot],
      })
      recovery = {
        orphanRuns: [...bootstrap.composition.startup()],
        unknownExecutions: [...bootstrap.composition.recover().unknownExecutions],
      }
      bootstrap.dispose()

      // Skills：只索引 name/description，正文按需披露；目录不存在就不启用。
      const skillPath = join(workspaceRoot, '.agents', 'skills')
      const skills = existsSync(skillPath) ? { cwd: workspaceRoot, agentDir, skillPaths: [skillPath] } : undefined

      const toolNames = mode === 'chat'
        ? ['read', 'grep', 'find', 'ls']
        : [
            'read',
            'grep',
            'find',
            'ls',
            'propose_edit',
            'apply_edit',
            'exec_command',
            'report_completion',
            ...(mcp?.tools.map((tool) => tool.name) ?? []),
          ]
      context = buildSessionContext({
        staticBase: mode === 'chat'
          ? [
              'You are a read-only coding assistant. You may read, search, and list files.',
              'You cannot modify files, run commands, or request completion; explain findings instead.',
            ].join('\n\n')
          : [
              'You are a task agent. All writes go through propose_edit -> apply_edit with approval.',
              'exec_command runs allowlisted build/test commands only. report_completion only requests verification.',
              contractPrompt(contract),
            ].join('\n\n'),
        toolNames,
        mode,
        ...(skills === undefined ? {} : { skills }),
        // 每轮请求都读真实 Run 状态，避免状态栏一直写 running。
        status: () => ({
          state: snapshot().runState,
          ...(current === undefined ? {} : { runId: current.runId }),
          mode,
        }),
        revision: {
          store: RevisionStore.open(stateRoot),
          model: `${modelConfig.providerId}/${modelConfig.modelId}`,
          ...(modelConfig.params === undefined ? {} : { modelParams: modelConfig.params }),
          policyVersion: policy.policyVersion,
          runtimeVersion: '0.0.0',
          mcpServers: mcp?.revision() ?? [],
        },
      })
      status = { status: 'ready', mode, runId: config.runId, revisionRef: context.revisionRef }
      notify()
      if (config.prompt !== undefined) void prompt(config.prompt)
    } catch (error) {
      if (disposed) return
      status = { status: 'failed', mode, error: error instanceof Error ? error.message : String(error) }
      notify()
    }
  }

  /** 启动一轮任务但不等待模型完成；RPC 的 prompt 用它，状态由快照推送。 */
  const submit = async (text: string): Promise<{ accepted: boolean; runId?: string }> => {
    if (disposed || status.status !== 'ready') return { accepted: false }
    if (opening || current?.session.active() === true) return { accepted: false }
    opening = true
    let run: RunHandle | undefined
    try {
      if (current !== undefined) {
        retire(current)
        current = undefined
      }
      // 新 Run 从干净的构建状态开始：旧回执不能覆盖新尝试。
      build = undefined
      turnFailure = undefined
      runSeq += 1
      const runId = runSeq === 1 ? config.runId : `${config.runId}-r${runSeq}`
      run = await openRun(runId)
      // 关闭发生在打开 Run 的过程中：不能再把会话挂到已关闭的桥上，更不能发请求。
      if (disposed) {
        retire(run)
        return { accepted: false }
      }
      current = run
      status = {
        status: 'ready',
        mode,
        runId,
        ...(context?.revisionRef === undefined ? {} : { revisionRef: context.revisionRef }),
      }
      notify()
      const started = run
      turn = started.session.prompt(text).then(
        () => {
          if (!disposed) notify()
        },
        (error: unknown) => {
          turnFailure = error
          if (disposed) return
          status = { ...status, error: error instanceof Error ? error.message : String(error) }
          notify()
        },
      )
      void track(turn)
      return { accepted: true, runId }
    } catch (error) {
      if (disposed) return { accepted: false }
      status = { ...status, error: error instanceof Error ? error.message : String(error) }
      notify()
      return { accepted: false }
    } finally {
      opening = false
    }
  }

  /** 兼容入口：等待本轮结束并返回是否成功；测试与 MCU_TASK_PROMPT 走这里。 */
  const prompt = async (text: string): Promise<boolean> => {
    const result = await submit(text)
    if (!result.accepted) return false
    await turn?.catch(() => undefined)
    return !disposed && turnFailure === undefined
  }

  return {
    mode: 'workspace',
    start: () => track(start()),
    snapshot,
    decide: (id, decision) => current?.controller.decide(id, decision) ?? false,
    human(decision) {
      const accepted = current?.controller.human(decision) ?? false
      if (accepted) notify()
      return accepted
    },
    subscribe(listener) {
      listeners.add(listener)
      listener(snapshot())
      return () => listeners.delete(listener)
    },
    prompt,
    submit,
    async abort() {
      if (current === undefined) return false
      await current.session.abort()
      // 在途构建被取消：状态收敛为 cancelled，不能停在 running。
      if (build !== undefined && build.status === 'running') {
        build = { ...build, status: 'cancelled' }
      }
      notify()
      return true
    },
    activeTasks() {
      if (status.status === 'booting') {
        return [{ sessionId: config.sessionId, runId: config.runId, state: 'booting' }]
      }
      if (opening) {
        return [{ sessionId: config.sessionId, runId: current?.runId ?? config.runId, state: 'starting' }]
      }
      if (current?.session.active() === true) {
        return [{
          sessionId: config.sessionId,
          runId: current.runId,
          state: current.controller.snapshot().runState,
        }]
      }
      return []
    },
    buildLog(runId, executionId) {
      // 只服务本实例、当前 Run、该次真实执行：切换 Run 或重启后旧输出不可用。
      if (current === undefined || current.runId !== runId) return undefined
      const result = current.controller.composition.observation.executionResult(executionId)
      if (result === undefined) return undefined
      return clampLog(result.observation.stdout, result.observation.stderr, result.truncated)
    },
    async dispose() {
      if (disposed) {
        // 幂等：第二次调用仍要等第一次的清理完成，不能提前返回。
        await Promise.allSettled(pending)
        return
      }
      disposed = true
      // 先中止在途会话与挂起审批：正在跑的 agent 不中止，pending 会一直等模型流。
      if (current !== undefined) {
        try {
          await current.session.abort()
        } catch {
          // abort 失败不阻塞清理，后续 dispose 会强制释放句柄。
        }
      }
      // 等启动/提交中的操作收敛：否则 dispose() 返回后仍可能打开会话并发出模型请求。
      await Promise.allSettled(pending)
      if (current !== undefined) {
        try {
          retire(current)
        } finally {
          current = undefined
        }
      }
      await mcp?.close()
      mcp = undefined
      binding?.dispose()
      binding = undefined
      listeners.clear()
    },
  }
}

export function createHostServiceFromEnv(env: NodeJS.ProcessEnv = process.env): HostService {
  if (env.MCU_DESKTOP_DEMO === '1') return createDemoService()
  const config = readWorkspaceConfig(env)
  return config === undefined ? createDemoService() : createHostService(config, env)
}
