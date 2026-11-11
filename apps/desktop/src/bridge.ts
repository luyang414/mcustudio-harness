/** 桌面桥：Electron 主进程只依赖这一层，渲染进程永远拿不到 Node/FS 能力。 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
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
} from '@agent-desktop/agent-host'
import { RevisionStore } from '@agent-desktop/context-engine'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { loadMcpConfig, McpManager } from '@agent-desktop/mcp-client'
import { PolicyEngine } from '@agent-desktop/policy-engine'
import { ProposalStore } from '@agent-desktop/proposal-store'
import {
  createModelBinding,
  readModelConfig,
  type ModelBinding,
  type ModelProviderConfig,
} from '@agent-desktop/runtime-pi'
import { resolveExecutable, type SandboxEnforcement, type SandboxMode } from '@agent-desktop/sandbox'
import { toolsForMode, type SessionMode } from '@agent-desktop/tool-registry'
import { isTerminal, type SuccessContract } from '@agent-desktop/verifier'

export type DesktopBridgeMode = 'demo' | 'workspace'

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

export interface DesktopBridgeSnapshot extends DesktopSnapshot {
  session: SessionStatusView
  recovery: RecoveryView
  /** 当前 Session 的对话记录（user / assistant 文本）；UI 只读展示。 */
  transcript: readonly TranscriptMessage[]
}

/** 退出前任务查询的结果：仍在推进的 Run（含启动中）。 */
export interface ActiveTask {
  sessionId: string
  runId: string
  state: string
}

export interface DesktopBridge {
  readonly mode: DesktopBridgeMode
  /** 幂等启动：工作区模式会装配模型、MCP、上下文；失败只体现在快照里。 */
  start(): Promise<void>
  snapshot(): DesktopBridgeSnapshot
  decide(id: string, decision: 'approved' | 'denied'): boolean
  /** 人工验收：仅当 Run 处于 awaiting_human_verification 时生效。 */
  human(decision: 'approved' | 'rejected'): boolean
  subscribe(listener: (snapshot: DesktopBridgeSnapshot) => void): () => void
  /** 提交一轮任务：每个任务是一个新 Run，沿用同一 Session 的 transcript。 */
  prompt(text: string): Promise<boolean>
  /** 取消当前 Run，并撤销挂起审批；未就绪或没有在途任务时返回 false。 */
  abort(): Promise<boolean>
  /** 退出前任务查询：没有会话或 Run 已收敛时为空。 */
  activeTasks(): readonly ActiveTask[]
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
export function createDemoBridge(): DesktopBridge {
  let pending: ApprovalView[] = [DEMO_APPROVAL]
  let verification: VerificationView | undefined = DEMO_VERIFICATION
  let runState: DesktopBridgeSnapshot['runState'] = 'running'
  const listeners = new Set<(snapshot: DesktopBridgeSnapshot) => void>()

  const snapshot = (): DesktopBridgeSnapshot => ({
    connected: false,
    runState,
    enforcement: {
      mode: 'workspace-write',
      level: 'degraded',
      reasons: ['demo: ACL 不可用，策略层降级'],
    },
    pending: pending.map((item) => ({ ...item, paths: [...item.paths], args: [...item.args] })),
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
    async abort(): Promise<boolean> {
      return false
    },
    activeTasks() {
      return []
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
  const mcpConfigPath = env.MCU_MCP_CONFIG?.trim()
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
export function sessionFileFor(agentDir: string, sessionId: string): string {
  const digest = createHash('sha256').update(sessionId, 'utf8').digest('hex').slice(0, 16)
  return join(agentDir, 'sessions', `${digest}.jsonl`)
}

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

export interface WorkspaceBridgeDeps {
  /** 测试注入点：默认用真实 provider 注册（装配过程不发网络请求）。 */
  createModel?: (config: ModelProviderConfig) => Promise<ModelBinding>
}

interface RunHandle {
  runId: string
  controller: DesktopController
  session: AttachedHostSession
  unsubscribe: () => void
}

/**
 * 生产桥：装配真实 EventStore / ProposalStore / MCP / 模型会话。
 * Session（transcript 文件）与 Run（一次任务）分开管理：每个任务新建一个 Run 与组合根。
 */
export function createWorkspaceBridge(
  config: WorkspaceConfig,
  env: NodeJS.ProcessEnv = process.env,
  deps: WorkspaceBridgeDeps = {},
): DesktopBridge {
  const workspaceRoot = resolve(config.workspaceRoot)
  const stateRoot = join(workspaceRoot, '.mcu-desktop')
  const agentDir = join(stateRoot, 'agent')
  const mode: SessionMode = config.mode ?? 'task'
  // 每个 Session 一个文件：不同 sessionId 共用 session.jsonl 会把旧对话带进新会话。
  const sessionFile = sessionFileFor(agentDir, config.sessionId)
  const listeners = new Set<(snapshot: DesktopBridgeSnapshot) => void>()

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

  const base = (): DesktopSnapshot | undefined => current?.controller.snapshot()

  const snapshot = (): DesktopBridgeSnapshot => {
    const view = base()
    return {
      connected: true,
      runState: view?.runState ?? 'idle',
      enforcement: view?.enforcement ?? IDLE_ENFORCEMENT,
      pending: view?.pending ?? [],
      ...(view?.verification === undefined ? {} : { verification: view.verification }),
      changedFiles: view?.changedFiles ?? [],
      // 尚未打开 Run 时也要展示 MCP 连接状态：装配失败要能看见，而不是“未配置”。
      mcp: view?.mcp ?? mcp?.health() ?? [],
      session: { ...status },
      recovery,
      transcript: current?.session.transcript() ?? lastTranscript,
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
      // 价目未知时不能假装成本预算有效（组合根会拒绝带 maxCost 的契约）。
      modelCostKnown: binding.costKnown,
      // 会话文件、事件、提案、Revision 都在 Host 自有目录：不能被当成工作区改动。
      hostStatePaths: [stateRoot],
      ...(mcp === undefined ? {} : { mcp }),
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

      if (mode === 'chat' && config.mcpConfigPath !== undefined) {
        // chat 只读会话不得挂外部副作用；宁可装配失败也不静默忽略配置。
        throw new Error('chat mode does not support mcp tools')
      }
      if (config.mcpConfigPath !== undefined) {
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

      contract = config.contractPath === undefined
        ? CHAT_CONTRACT
        : JSON.parse(readFileSync(config.contractPath, 'utf8')) as SuccessContract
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

  const prompt = async (text: string): Promise<boolean> => {
    if (disposed || status.status !== 'ready') return false
    if (opening || current?.session.active() === true) return false
    opening = true
    const operation = (async (): Promise<boolean> => {
      let run: RunHandle | undefined
      try {
        if (current !== undefined) {
          retire(current)
          current = undefined
        }
        runSeq += 1
        const runId = runSeq === 1 ? config.runId : `${config.runId}-r${runSeq}`
        run = await openRun(runId)
        // 关闭发生在打开 Run 的过程中：不能再把会话挂到已关闭的桥上，更不能发请求。
        if (disposed) {
          retire(run)
          return false
        }
        current = run
        status = {
          status: 'ready',
          mode,
          runId,
          ...(context?.revisionRef === undefined ? {} : { revisionRef: context.revisionRef }),
        }
        notify()
      } catch (error) {
        if (disposed) return false
        status = { ...status, error: error instanceof Error ? error.message : String(error) }
        notify()
        return false
      }
      try {
        await run.session.prompt(text)
        if (disposed) return false
        notify()
        return true
      } catch (error) {
        if (disposed) return false
        status = { ...status, error: error instanceof Error ? error.message : String(error) }
        notify()
        return false
      }
    })()
    try {
      return await track(operation)
    } finally {
      opening = false
    }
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
    async abort() {
      if (current === undefined) return false
      await current.session.abort()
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

export function createDesktopBridge(env: NodeJS.ProcessEnv = process.env): DesktopBridge {
  if (env.MCU_DESKTOP_DEMO === '1') return createDemoBridge()
  const config = readWorkspaceConfig(env)
  return config === undefined ? createDemoBridge() : createWorkspaceBridge(config, env)
}
