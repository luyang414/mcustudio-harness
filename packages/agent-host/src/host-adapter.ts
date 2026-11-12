import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ApplyJournal, ApprovalChannel, ApprovalPrompt } from '@agent-desktop/approval-service'
import { recordRunState, type SemanticEventStore } from '@agent-desktop/event-store'
import { filePrecondition, type ProposalStore } from '@agent-desktop/proposal-store'
import type { PolicyEngine } from '@agent-desktop/policy-engine'
import { toolsForMode, type SessionMode, type ToolRegistry } from '@agent-desktop/tool-registry'
import { CommandAbortedError, CommandDeniedError, CommandExecutor, FileExecutor, proposalTargetPath, type AclCapability, type DangerApproval, type IntegrityLevel, type SandboxEnforcement, type SandboxMode } from '@agent-desktop/sandbox'
import {
  isBudgetExhausted,
  isTerminal,
  verifyContract,
  type BudgetUsage,
  type CommandObservation,
  type RunState,
  type SuccessContract,
  type VerificationContext,
} from '@agent-desktop/verifier'
import { ApprovalLedger, type ExternalToolBinding } from '@agent-desktop/runtime-pi'
import type {
  ApprovalDecision,
  ApprovalDescriptor,
  ApprovalGate,
  ApprovalRequest,
  HostStateHooks,
  HostToolHandlers,
  HostToolResult,
  ToolCallContext,
  VerifierGate,
  VerifierVerdict,
} from '@agent-desktop/runtime-contracts'
import { AgentHost } from './host.js'
import { ChatRunController, type ChatCompletionPolicy } from './chat.js'
import { CommandNotFoundError } from './errors.js'
import type { McpServerHealthView, McpToolSource } from './types.js'

/**
 * Host 自身状态与构建产物不参与世界观测：
 * 否则仅创建 Pi 会话文件就会让 workspace-change 通过，构成「假成功」。
 * 精确路径可由 hostStatePaths 注入；这里给出 openHostSession 的默认命名兜底。
 */
const SKIPPED_DIRS = new Set(['.git', 'node_modules', 'dist', 'lib', 'agent', '.mcu-events', '.mcu-proposals'])
const SKIPPED_FILES = new Set(['session.jsonl'])

function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 参数预览：审批展示用，截断后不影响 inputHash 的一致性判定。 */
function previewJson(value: unknown, max = 2_000): string {
  let text: string
  try {
    text = JSON.stringify(value) ?? String(value)
  } catch {
    text = String(value)
  }
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** 真实磁盘观测：readFile / hasChanged / changedFiles / commandResult 均由世界派生，不接受模型自述。 */
export class WorkspaceObservation implements VerificationContext {
  private readonly baseline = new Map<string, string>()
  private readonly commands = new Map<string, CommandObservation>()
  /** 按 toolCallId 留存的执行输出：命令行会被后续调用覆盖，日志不能。 */
  private readonly executions = new Map<
    string,
    { observation: CommandObservation; truncated: boolean }
  >()
  private readonly startedAt: number
  private tokens = 0
  private cost = 0

  private readonly ignored: ReadonlySet<string>

  constructor(
    private readonly root: string,
    private readonly clock: () => number = Date.now,
    /** Host 自身状态的绝对路径（sessionFile / agentDir），显式排除。 */
    ignoredPaths: readonly string[] = [],
  ) {
    this.startedAt = clock()
    this.ignored = new Set(ignoredPaths.map((path) => resolve(path)))
    for (const [path, hash] of this.scan()) this.baseline.set(path, hash)
  }

  private resolveInside(path: string): string {
    const absolute = isAbsolute(path) ? resolve(path) : resolve(this.root, path)
    let real: string
    try {
      real = realpathSync.native(absolute)
    } catch {
      let parent = dirname(absolute)
      for (;;) {
        try {
          real = join(realpathSync.native(parent), relative(parent, absolute))
          break
        } catch {
          const up = dirname(parent)
          if (up === parent) throw new Error(`path outside workspace: ${path}`)
          parent = up
        }
      }
    }
    if (!isInside(realpathSync.native(this.root), real)) throw new Error(`path outside workspace: ${path}`)
    return real
  }

  private scan(): Map<string, string> {
    const found = new Map<string, string>()
    const visit = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (SKIPPED_DIRS.has(entry.name) || SKIPPED_FILES.has(entry.name)) continue
        const full = join(dir, entry.name)
        if (this.ignored.has(resolve(full))) continue
        if (entry.isDirectory()) {
          visit(full)
        } else if (entry.isFile()) {
          try {
            found.set(relative(this.root, full).split(sep).join('/'), hashText(readFileSync(full, 'utf8')))
          } catch {
            // 二进制或不可读文件不参与文本观测
          }
        }
      }
    }
    try {
      visit(realpathSync.native(this.root))
    } catch {
      // 工作区尚未创建时基线为空
    }
    return found
  }

  private current(): Map<string, string> {
    return this.scan()
  }

  readFile(path: string): string | undefined {
    try {
      return readFileSync(this.resolveInside(path), 'utf8')
    } catch {
      return undefined
    }
  }

  hasChanged(path: string): boolean {
    const normalized = path.split(sep).join('/')
    return this.baseline.get(normalized) !== this.current().get(normalized)
  }

  get changedFiles(): readonly string[] {
    const now = this.current()
    const changed = new Set<string>()
    for (const [path, hash] of now) {
      if (this.baseline.get(path) !== hash) changed.add(path)
    }
    // 删除文件同样是世界变化，不能只遍历「当前存在」的文件。
    for (const path of this.baseline.keys()) {
      if (!now.has(path)) changed.add(path)
    }
    return [...changed].sort()
  }

  commandResult(commandId: string): CommandObservation | undefined {
    return this.commands.get(commandId)
  }

  /** 真实累计用量：模型 usage 由 bridge 回调写入，不由模型自述。 */
  recordUsage(usage: { tokens: number; cost: number }): void {
    if (Number.isFinite(usage.tokens) && usage.tokens > 0) this.tokens += usage.tokens
    if (Number.isFinite(usage.cost) && usage.cost > 0) this.cost += usage.cost
  }

  get budgetUsage(): BudgetUsage {
    return {
      elapsedMs: Math.max(0, this.clock() - this.startedAt),
      tokens: this.tokens,
      cost: this.cost,
    }
  }

  now(): number {
    return this.clock()
  }

  /** 由 exec_command 的真实执行结果填充，不由模型自述填充。 */
  recordCommand(command: string, args: readonly string[], result: CommandObservation): void {
    const full = [command, ...args].join(' ').trim()
    this.commands.set(command, result)
    if (full !== command) this.commands.set(full, result)
  }

  /** 按执行 ID 留存输出：同一命令行跑两次时，旧日志不能被覆盖。 */
  recordExecution(toolCallId: string, observation: CommandObservation, truncated = false): void {
    this.executions.set(toolCallId, { observation, truncated })
  }

  executionResult(
    toolCallId: string,
  ): { observation: CommandObservation; truncated: boolean } | undefined {
    return this.executions.get(toolCallId)
  }

  /** 供测试观察真实快照，不参与 Verifier 判定。 */
  get baselineSize(): number {
    return this.baseline.size
  }
}

/** 一次批准的冻结票据：输入哈希 + 审批时展示的可执行绝对路径。 */
export interface ApprovalTicket {
  inputHash: string
  executable: string | null
}

/** exec 的进程内幂等记录；`unknown` 表示已派发但结果不确定，禁止自动重跑。 */
type ExecutionRecord =
  | { status: 'running'; inputHash: string }
  | { status: 'completed'; inputHash: string; result: HostToolResult }
  | { status: 'unknown'; reason: string }

export interface ApprovalBroker {
  /** Pi tool_call 钩子的审批入口：一次人类审批，带真实 diff/命令/路径。 */
  gate: ApprovalGate
  /** 真实审批内容解析器；toolCallId 由 Pi 事件显式传入。 */
  descriptor: ApprovalDescriptor
  /** AgentHost/ApprovalService 的审批入口：复用已批准凭证，未批准一律拒绝。 */
  channel: ApprovalChannel
  decisions: readonly { toolCallId: string; status: string }[]
  /** 查询某次工具调用的真实人类决策，供 exec 生命周期事件使用。 */
  decisionFor(toolCallId: string): ApprovalDecision | undefined
  /** 查询某个 Proposal 是否已在 Pi 钩子处完成审批（避免 ApprovalService 重复记账）。 */
  decisionForProposal(proposalId: string): ApprovalDecision | undefined
  /** 取该 toolCallId 的批准票据；执行端必须消费票据里的路径，不得重新解析。 */
  ticketFor(toolCallId: string): ApprovalTicket | undefined
}

export interface ApprovalBrokerOptions {
  sessionId: string
  /** 审批事件的持久化归属：真实审批入口唯一负责 approval.requested/decided。 */
  events?: SemanticEventStore
  runId?: string
  human: ApprovalChannel
  proposals: ProposalStore
  /** 与执行端共享的可信可解析器；审批展示的路径就是执行路径。 */
  resolveExecutable?: (command: string) => string | undefined
  /** MCP 工具名 → 真实服务器/工具；未登记的外部工具不会走到这里（注册表已拦住）。 */
  mcpRoute?: (toolName: string) => { serverId: string; tool: string } | undefined
  /** 审批超时 = 拒绝；abort 同样拒绝，迟到批准不得写入凭证。 */
  approvalTimeoutMs?: number
  /** 审批前解析不到可执行文件：先记账再抛出，快照据此显示 unavailable。 */
  onCommandNotFound?: (detail: { command: string; args: readonly string[] }) => void
}

/**
 * 统一审批点：从真实 Proposal 读取 diff/路径/哈希，人类看到的就是将被执行的内容。
 * Host 层 apply 复用凭证避免双重审批，且 fail-closed 拒绝未经批准的写操作。
 */
export function createApprovalBroker(options: ApprovalBrokerOptions): ApprovalBroker {
  const approved = new Map<string, string>()
  const tickets = new Map<string, ApprovalTicket>()
  const decisions: Array<{ toolCallId: string; status: string }> = []
  const proposalDecisions = new Map<string, ApprovalDecision['status']>()
  const { sessionId, human, proposals } = options
  const timeoutMs = options.approvalTimeoutMs ?? 60_000

  const descriptor: ApprovalDescriptor = {
    describe(input: unknown, toolName: string, toolCallId: string): ApprovalRequest {
      const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
      const inputHash = ApprovalLedger.hash(input)
      const base = {
        toolCallId,
        toolName,
        inputHash,
        proposalId: null,
        diff: '',
        diffHash: '',
        paths: [] as readonly string[],
        command: null,
        args: [] as readonly string[],
        executable: null,
        expiresAt: null,
        evidenceRef: null,
        external: null,
      }
      // 外部工具（MCP）：人类必须看到真实服务器、工具与参数，不能只拿到一个工具名。
      const route = options.mcpRoute?.(toolName)
      if (route !== undefined) {
        return {
          ...base,
          diffHash: inputHash,
          evidenceRef: `mcp:${route.serverId}/${route.tool}`,
          external: {
            kind: 'mcp',
            server: route.serverId,
            tool: route.tool,
            arguments: previewJson(raw),
          },
        }
      }
      if (toolName === 'exec_command') {
        const command = typeof raw.command === 'string' ? raw.command : ''
        const args = Array.isArray(raw.args) ? raw.args.filter((a): a is string => typeof a === 'string') : []
        if (!command) throw new Error('exec_command approval requires command')
        const executable = options.resolveExecutable?.(command) ?? null
        if (options.resolveExecutable !== undefined && executable === null) {
          options.onCommandNotFound?.({ command, args })
          throw new CommandNotFoundError({ command, args })
        }
        return {
          ...base,
          command,
          args,
          executable,
          diffHash: inputHash,
          evidenceRef: `exec:${command}`,
          paths: [],
        }
      }
      const proposalId = typeof raw.proposalId === 'string' ? raw.proposalId : ''
      if (!proposalId) throw new Error('apply_edit approval requires proposalId')
      const proposal = proposals.get(sessionId, proposalId)
      if (!proposal) throw new Error(`proposal not found: ${proposalId}`)
      const paths =
        proposal.precondition.kind === 'files'
          ? proposal.precondition.files.map((file) => file.path)
          : []
      return {
        ...base,
        proposalId,
        diff: proposal.diff,
        diffHash: proposal.diffHash,
        paths,
        expiresAt: proposal.expiresAt,
        evidenceRef: `proposal:${proposalId}`,
        inputHash,
      }
    },
  }

  const broker: ApprovalBroker = {
    decisions,
    descriptor,
    decisionFor(toolCallId: string): ApprovalDecision | undefined {
      for (let index = decisions.length - 1; index >= 0; index -= 1) {
        const entry = decisions[index]
        if (entry?.toolCallId === toolCallId) {
          return { status: entry.status as ApprovalDecision['status'] }
        }
      }
      return undefined
    },
    decisionForProposal(proposalId: string): ApprovalDecision | undefined {
      const status = proposalDecisions.get(proposalId)
      return status === undefined ? undefined : { status }
    },
    ticketFor(toolCallId: string): ApprovalTicket | undefined {
      const ticket = tickets.get(toolCallId)
      return ticket === undefined ? undefined : { ...ticket }
    },
    gate: {
      async request(request: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision> {
        const { toolCallId } = request
        const key = request.proposalId ?? toolCallId
        let timer: ReturnType<typeof setTimeout> | undefined
        let onAbort: (() => void) | undefined
        const timeout = new Promise<'timeout'>((done) => {
          timer = setTimeout(() => done('timeout'), timeoutMs)
        })
        const aborted = new Promise<'aborted'>((done) => {
          if (!signal) return
          if (signal.aborted) { done('aborted'); return }
          onAbort = () => done('aborted')
          signal.addEventListener('abort', onAbort, { once: true })
        })
        // 审批审计在真实审批入口落库：即使后续工具被 block，拒绝也有完整轨迹。
        const lifecycle = {
          ...(options.runId === undefined ? {} : { runId: options.runId }),
          toolCallId,
          toolName: request.toolName,
          proposalId: request.proposalId,
          diffHash: request.diffHash,
        }
        options.events?.append(sessionId, 'approval.requested', { ...lifecycle, timeoutMs })
        const prompt: ApprovalPrompt = {
          proposalId: key,
          toolName: request.toolName,
          diff: request.diff,
          diffHash: request.diffHash,
          paths: request.paths,
          expiresAt: request.expiresAt ?? new Date(Date.now() + 60_000).toISOString(),
          ...(request.command === null ? {} : { command: request.command, args: request.args }),
          ...(request.executable === null ? {} : { executable: request.executable }),
          ...(request.external === undefined || request.external === null
            ? {}
            : {
                external: {
                  server: request.external.server,
                  tool: request.external.tool,
                  arguments: request.external.arguments,
                },
              }),
        }
        let outcome: 'approved' | 'denied' | 'timeout' | 'aborted' | 'unavailable'
        try {
          outcome = await Promise.race([
            Promise.resolve(human.ask(prompt)).catch(() => 'unavailable' as const),
            timeout,
            aborted,
          ])
        } finally {
          if (timer) clearTimeout(timer)
          if (signal && onAbort) signal.removeEventListener('abort', onAbort)
        }
        // 迟到批准：race 已由 timeout/abort 决出，后续 human.ask 的 resolve 一律忽略。
        const status: ApprovalDecision['status'] =
          outcome === 'approved' && !signal?.aborted ? 'approved' : outcome === 'approved' ? 'aborted' : outcome
        if (status !== 'approved') human.cancel?.(key)
        decisions.push({ toolCallId, status })
        if (request.proposalId !== null) proposalDecisions.set(request.proposalId, status)
        options.events?.append(sessionId, 'approval.decided', { ...lifecycle, decision: status })
        if (status === 'approved') {
          approved.set(key, request.inputHash)
          // 冻结审批时展示的路径：执行时不再解析，审批内容与执行目标保持同一份记录。
          tickets.set(toolCallId, { inputHash: request.inputHash, executable: request.executable })
        }
        return status === 'approved'
          ? { status: 'approved' }
          : { status, reason: `approval ${status}` }
      },
    },
    channel: {
      async ask(prompt: ApprovalPrompt): Promise<'approved' | 'denied'> {
        return approved.has(prompt.proposalId) ? 'approved' : 'denied'
      },
    },
  }
  return broker
}

/** attempt 上限按 Run 累计（M0-8 红线：Verifier 预算与 attempt 计数按 Run 计）。 */
export function createRunBudget(maxAttempts: number) {
  const attempts = new Map<string, number>()
  return {
    take(runId: string): { attempt: number; budgetLeft: boolean } {
      const next = (attempts.get(runId) ?? 0) + 1
      attempts.set(runId, next)
      return { attempt: next, budgetLeft: next < maxAttempts }
    },
    get(runId: string): number {
      return attempts.get(runId) ?? 0
    },
  }
}

export interface HostCompositionOptions {
  workspaceRoot: string
  sessionId: string
  runId: string
  events: SemanticEventStore
  proposals: ProposalStore
  policy: PolicyEngine
  registry?: ToolRegistry
  channel: ApprovalChannel
  journal?: ApplyJournal
  /** allowlist 内的编译/测试命令；不放开任意 Shell。 */
  commandAllowlist: readonly string[]
  /** danger-full-access 的单次批准通道；缺失时该模式一律拒绝。 */
  dangerApproval?: DangerApproval
  /** 沙箱模式；默认 workspace-write。 */
  sandboxMode?: SandboxMode
  /** 执行器级覆盖（降级策略 / 完整性 / 能力探测），供桌面端预检与测试。 */
  commandSandbox?: {
    allowDegraded?: boolean
    integrity?: IntegrityLevel | 'auto'
    capability?: AclCapability
    trustedPath?: string
  }
  contract: SuccessContract
  mode?: SessionMode
  maxAttempts?: number
  chatPolicy?: ChatCompletionPolicy
  /**
   * MCP 工具来源。给出时必须同时提供 `registry`（与 PolicyEngine 共用的同一个实例）：
   * 否则策略层看不到这些工具，调用会被判成 unknown-tool —— 那是静默失效，不是安全拒绝。
   */
  mcp?: McpToolSource
  /**
   * 模型价目是否已知。契约配置了 `maxCost` 但价目未知时拒绝装配：
   * 成本恒为 0 会让预算形同虚设，属于“看起来有约束、实际没有”。
   */
  modelCostKnown?: boolean
  /** Host 自身状态路径（Pi sessionFile / agentDir），排除出工作区观测。 */
  hostStatePaths?: readonly string[]
  approvalTimeoutMs?: number
  now?: () => number
  /** 审批前解析不到可执行文件：先记账再抛出，快照据此显示 unavailable。 */
  onCommandNotFound?: (detail: { command: string; args: readonly string[] }) => void
  /** 命令真正派发前通知（事件已落盘）；快照据此把构建置为 running。 */
  onToolDispatched?: (call: {
    toolCallId: string
    command: string
    args: readonly string[]
  }) => void
  /** 命令结束后通知；`observation` 来自真实子进程，不是模型自述。 */
  onToolCompleted?: (call: {
    toolCallId: string
    command: string
    args: readonly string[]
    observation: CommandObservation
  }) => void
}

export interface VerificationView {
  verdict: 'passed' | 'partial' | 'failed'
  retryable: boolean
  unmetItems: readonly string[]
  repairConditions: readonly string[]
  evaluatedAt: number
}

export interface HostComposition {
  host: AgentHost
  handlers: HostToolHandlers
  observation: WorkspaceObservation
  broker: ApprovalBroker
  descriptor: ApprovalDescriptor
  verifier: VerifierGate
  hooks: HostStateHooks
  attemptCount(runId: string): number
  /** 启动流程：扫描孤儿 Run 并落 interrupted；返回被收敛的 runId。 */
  startup(): string[]
  /** 恢复入口：已派发但无终态的命令需要人工处置。 */
  recover(): { unknownExecutions: string[] }
  /** 当前隔离级别（ACL / DACL-only / 降级 / 完全放开）；UI 必须如实展示。 */
  enforcement(): SandboxEnforcement
  /** 最近一次 Verifier 结论；未验证时为 undefined。 */
  verification(): VerificationView | undefined
  /** MCP 外部工具绑定：传给 openHostSession 的 extraTools。 */
  readonly externalTools: readonly ExternalToolBinding[]
  /** 必须在 openHostSession 里追加审批的工具名（MCP 等外部工具）。 */
  readonly approvalRequiredTools: readonly string[]
  /** MCP 服务器健康状态（含未启动原因与 stderr 尾部）；无 MCP 时为空。 */
  mcpHealth(): readonly McpServerHealthView[]
  /** MCP 配置版本（AgentRevision.mcpServers）。 */
  mcpRevision(): readonly { name: string; configVersion: string }[]
  /** chat 模式下的轻量完成控制器；task 模式为 undefined。 */
  readonly chat?: ChatRunController
  readonly mode: SessionMode
  /** 当前 Run 状态（由状态机迁移派生，供审计）。 */
  runState(): RunState
}

/**
 * 组合根：把 S1 的 AgentHost / ApprovalService / FileExecutor / CommandExecutor / Verifier
 * 接成 runtime-pi 所需的工具处理器；只有这里是真源，Pi 适配层不产生副作用。
 */
export function createHostComposition(options: HostCompositionOptions): HostComposition {
  const mode: SessionMode = options.mode ?? 'task'
  const registry = options.registry ?? toolsForMode(mode)
  const mcp = options.mcp
  if (mcp !== undefined) {
    // chat 只读会话不得挂外部副作用；共享注册表缺失会让策略层把 MCP 判成 unknown-tool。
    if (mode === 'chat') throw new Error('chat mode does not support mcp tools')
    if (options.registry === undefined) {
      throw new Error('mcp requires the shared tool registry used by PolicyEngine')
    }
    for (const tool of mcp.tools) {
      const existing = registry.get(tool.name)
      if (existing !== undefined) {
        // 同一 Session 的后续 Run 会复用同一个注册表：已登记为 exec 即视为已就绪。
        // 若同名工具不是 exec（例如撞了内置只读工具），必须显式失败而不是静默覆盖。
        if (existing.kind !== 'exec') {
          throw new Error(`mcp tool name conflicts with builtin ${existing.kind} tool: ${tool.name}`)
        }
        continue
      }
      registry.register({ name: tool.name, kind: 'exec', description: tool.description })
    }
  }
  const mcpRoutes = new Map<string, { serverId: string; tool: string }>(
    (mcp?.tools ?? []).map((tool) => [tool.name, { serverId: tool.serverId, tool: tool.tool }]),
  )
  if (options.contract.budget?.maxCost !== undefined && options.modelCostKnown === false) {
    throw new Error('cost budget requires model pricing: configure model prices or remove maxCost')
  }
  const clock = options.now ?? Date.now
  const observation = new WorkspaceObservation(options.workspaceRoot, clock, options.hostStatePaths ?? [])
  const budget = createRunBudget(options.maxAttempts ?? 3)
  const executions = new Map<string, ExecutionRecord>()
  /**
   * 并发去重占位：审批是异步等待，若等审批结束才登记 running，
   * 两个相同 toolCallId 的调用会同时通过检查、各产生一次副作用。
   */
  const inFlight = new Set<string>()
  const reserve = (toolCallId: string): boolean => {
    if (inFlight.has(toolCallId)) return false
    inFlight.add(toolCallId)
    return true
  }
  const release = (toolCallId: string): void => {
    inFlight.delete(toolCallId)
  }
  const loggedExecution = (toolCallId: string, toolName: string): { dispatched: boolean; completed: boolean; exitCode?: number } => {
    let dispatched = false
    let completed = false
    let exitCode: number | undefined
    for (const event of options.events.read(options.sessionId)) {
      const payload = event.payload as Record<string, unknown> | null
      if (payload === null || payload.toolCallId !== toolCallId || payload.toolName !== toolName) continue
      if (event.type === 'tool.dispatched') dispatched = true
      if (event.type === 'tool.completed') {
        completed = true
        if (typeof payload.exitCode === 'number') exitCode = payload.exitCode
      }
    }
    return { dispatched, completed, ...(exitCode === undefined ? {} : { exitCode }) }
  }
  /** 启动恢复：已派发但无终态的外部副作用需要人工处置，不能自动重试。 */
  const unknownExecutions = (): string[] => {
    const dispatched = new Set<string>()
    const completed = new Set<string>()
    for (const event of options.events.read(options.sessionId)) {
      const payload = event.payload as Record<string, unknown> | null
      if (payload === null || typeof payload.toolCallId !== 'string' || typeof payload.toolName !== 'string') continue
      // exec_command 与 MCP 外部工具都有真实副作用：结果未知时同样禁止自动重跑。
      if (payload.toolName !== 'exec_command' && !payload.toolName.startsWith('mcp__')) continue
      if (event.type === 'tool.dispatched') dispatched.add(payload.toolCallId)
      if (event.type === 'tool.completed') completed.add(payload.toolCallId)
    }
    return [...dispatched].filter((toolCallId) => !completed.has(toolCallId))
  }
  const fileExecutor = new FileExecutor(options.workspaceRoot)
  const commandExecutor = new CommandExecutor(options.workspaceRoot, {
    allowlist: options.commandAllowlist.length > 0 ? options.commandAllowlist : ['__no_commands_allowed__'],
    mode: options.sandboxMode ?? 'workspace-write',
    ...(options.commandSandbox?.allowDegraded === undefined ? {} : { allowDegraded: options.commandSandbox.allowDegraded }),
    ...(options.commandSandbox?.integrity === undefined ? {} : { integrity: options.commandSandbox.integrity }),
    ...(options.commandSandbox?.capability === undefined ? {} : { capability: options.commandSandbox.capability }),
    ...(options.commandSandbox?.trustedPath === undefined ? {} : { trustedPath: options.commandSandbox.trustedPath }),
    ...(options.dangerApproval === undefined ? {} : {
      allowUnrestricted: true,
      dangerApproval: options.dangerApproval,
    }),
  })

  const chat =
    mode === 'chat'
      ? new ChatRunController({
          sessionId: options.sessionId,
          runId: options.runId,
          events: options.events,
          ...(options.chatPolicy === undefined ? {} : { policy: options.chatPolicy }),
          ...(clock === Date.now ? {} : { now: clock }),
        })
      : undefined

  // run.state_changed 的唯一真源是 L0 AgentHost.move()（move 内部已落事件）。
  // hooks 只驱动状态机，绝不自行 recordRunState。
  let hostRef: AgentHost | undefined
  const assertRunning = (): void => {
    const state = hostRef?.currentState
    if (state !== 'running') throw new Error(`side effects require running, current: ${state ?? 'unknown'}`)
  }
  const hooks: HostStateHooks = {
    onModelUsage(usage) {
      observation.recordUsage(usage)
    },
    isBudgetExhausted() {
      return options.contract.budget !== undefined && isBudgetExhausted(options.contract.budget, observation.budgetUsage)
    },
    onBudgetExhausted() {
      options.events.append(options.sessionId, 'error', {
        runId: options.runId,
        code: 'budget-exhausted',
        budget: options.contract.budget,
        usage: observation.budgetUsage,
      })
      // 安全暂停：保留现场等待用户决定，不能伪装 done，也不能像异常中断那样直接 cancelled。
      if (hostRef?.currentState === 'running') hostRef.modelStopped()
    },
    onApprovalRequested(toolCallId) {
      if (hostRef?.currentState === 'running') hostRef.approvalRequested()
      void toolCallId
    },
    onApprovalDecided(toolCallId, decision) {
      const approved = decision.status === 'approved'
      if (hostRef?.currentState === 'awaiting_approval') hostRef.approvalDecided(approved)
      void toolCallId
    },
    onVerifierVerdict(verdict, attempt) {
      // Verifier 结论经 L0 状态机迁移：passed/partial/failed/预算耗尽都落真实状态。
      hostRef?.settleVerification(verdict, attempt)
    },
    shouldRunVerifier() {
      // 只有 report_completion 已把 Run 置为 awaiting_verification 才允许验证。
      return hostRef?.currentState === 'awaiting_verification'
    },
    isRunSettled() {
      const state = hostRef?.currentState
      return state !== undefined && (isTerminal(state) || state === 'awaiting_human_verification')
    },
    onChatTurn() {
      if (!chat || chat.state !== 'running') return
      // 预算/空闲耗尽必须收敛为终态，不能把异常抛进 Pi 的 turn_start listener。
      if (chat.isIdleExpired()) {
        chat.settle('idle-timeout')
        return
      }
      try {
        chat.recordTurn()
      } catch {
        chat.settle('max-turns')
      }
    },
    onChatSettled(aborted) {
      if (chat && chat.state === 'running') chat.settle(aborted ? 'cancelled' : 'model-finished')
    },
    onModelStoppedWithoutCompletion(aborted) {
      const state = hostRef?.currentState
      if (state === undefined) return
      if (aborted) {
        // awaiting_user 是预算耗尽后的安全暂停，不能被一次 abort 收敛成 cancelled。
        if (state === 'running' || state === 'awaiting_approval') hostRef?.cancel()
      } else if (state === 'running') {
        // 基线 §4.2a：task 未上报完成而自然停下 -> awaiting_user（不验证、不判成功）。
        hostRef?.modelStopped()
      } else if (state === 'awaiting_approval') {
        hostRef?.approvalDecided(false)
      }
    },
  }

  const broker = createApprovalBroker({
    sessionId: options.sessionId,
    events: options.events,
    runId: options.runId,
    human: options.channel,
    proposals: options.proposals,
    resolveExecutable: (command) => commandExecutor.resolveExecutable(command),
    mcpRoute: (toolName) => mcpRoutes.get(toolName),
    ...(options.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: options.approvalTimeoutMs }),
    ...(options.onCommandNotFound === undefined ? {} : { onCommandNotFound: options.onCommandNotFound }),
  })

  const host = new AgentHost({
    workspaceRoot: options.workspaceRoot,
    sessionId: options.sessionId,
    runId: options.runId,
    events: options.events,
    proposals: options.proposals,
    policy: options.policy,
    registry,
    channel: broker.channel,
    humanGate: options.contract.humanGate === true,
    hasExternalApproval: (proposalId) => broker.decisionForProposal(proposalId) !== undefined,
    ...(options.journal === undefined ? {} : { journal: options.journal }),
    onApply: (proposal, controls) => {
      // beforeCommit 在原子 rename 之前执行；setRollback 供记账失败时恢复原文件。
      fileExecutor.execute(proposal, {
        beforeCommit: controls.beforeCommit,
        setRollback: controls.setRollback,
      })
    },
  })
  hostRef = host

  const handlers: HostToolHandlers = {
    propose({ path, diff, expiresAt }, _ctx: ToolCallContext): HostToolResult {
      if (mode === 'chat') throw new Error('chat mode: propose_edit is not available')
      assertRunning()
      const target = proposalTargetPath(diff)
      if (target !== path && target !== path.replace(/^\.\//, '')) {
        throw new Error(`diff target ${target} does not match declared path ${path}`)
      }
      const absolute = resolve(options.workspaceRoot, target)
      const proposal = host.propose({
        toolName: 'apply_edit',
        diff,
        precondition: filePrecondition(options.workspaceRoot, [absolute]),
        expiresAt,
      })
      return {
        proposalId: proposal.proposalId,
        diffHash: proposal.diffHash,
        preconditionHash: proposal.preconditionHash,
      }
    },
    async apply({ proposalId, diffHash, preconditionHash }, ctx: ToolCallContext): Promise<HostToolResult> {
      if (mode === 'chat') throw new Error('chat mode: apply_edit is not available')
      assertRunning()
      return (await host.apply(
        proposalId,
        { diffHash, preconditionHash },
        ctx.signal === undefined ? {} : { signal: ctx.signal },
      )) as unknown as HostToolResult
    },
    async exec({ command, args }, ctx: ToolCallContext): Promise<HostToolResult> {
      if (mode === 'chat') throw new Error('chat mode: exec_command is not available')
      assertRunning()
      const lifecycle = { runId: options.runId, toolCallId: ctx.toolCallId, toolName: 'exec_command' }

      // 幂等：同一个 toolCallId 只允许产生一次副作用；复用同一 id 换 payload 直接拒绝。
      const currentHash = ApprovalLedger.hash({ command, args })
      const known = executions.get(ctx.toolCallId)
      if (known?.status === 'completed') {
        return known.inputHash === currentHash
          ? known.result
          : { denied: true, reason: 'toolCallId reused with a different payload' }
      }
      if (known?.status === 'running') {
        return {
          denied: true,
          reason: known.inputHash === currentHash
            ? 'execution already in progress for this tool call'
            : 'toolCallId reused with a different payload',
        }
      }
      if (known?.status === 'unknown') return { denied: true, reason: known.reason }

      // 崩溃恢复：日志里 dispatched 未 completed 即为“结果未知”，禁止自动重跑。
      const logged = loggedExecution(ctx.toolCallId, 'exec_command')
      if (logged.dispatched && !logged.completed) {
        const reason = 'previous execution outcome is unknown; manual intervention required'
        executions.set(ctx.toolCallId, { status: 'unknown', reason })
        options.events.append(options.sessionId, 'error', { ...lifecycle, code: 'exec-outcome-unknown', reason })
        // 不补 tool.completed：保留“已派发未终态”供人工处置，recover() 会持续列出。
        return { denied: true, reason }
      }
      if (logged.dispatched && logged.completed) {
        const result: HostToolResult = {
          denied: true,
          reason: 'execution already completed for this tool call',
          ...(logged.exitCode === undefined ? {} : { exitCode: logged.exitCode }),
        }
        executions.set(ctx.toolCallId, { status: 'completed', inputHash: currentHash, result })
        return result
      }

      if (!reserve(ctx.toolCallId)) {
        return { denied: true, reason: 'execution already in progress for this tool call' }
      }
      try {
      // exec 与 apply 同级的审批：Pi 钩子已决策则复用，直接调用路径自行请求一次。
      // approval.requested/decided 由真实审批入口（broker.gate）统一持久化。
      let decision = broker.decisionFor(ctx.toolCallId)
      let ticket = broker.ticketFor(ctx.toolCallId)
      const ticketMatches = decision?.status === 'approved'
        && ticket !== undefined
        && ticket.inputHash === currentHash
      // 已批准但票据对不上（复用 toolCallId 换 payload）：必须重新审批，不能沿用旧批准。
      if (!ticketMatches && (decision === undefined || decision.status === 'approved')) {
        decision = await broker.gate.request(
          broker.descriptor.describe({ command, args }, 'exec_command', ctx.toolCallId),
          ctx.signal,
        )
        ticket = broker.ticketFor(ctx.toolCallId)
      }
      const resolvedDecision: ApprovalDecision = decision ?? { status: 'unavailable', reason: 'approval not requested' }
      if (resolvedDecision.status !== 'approved') {
        const enforcement = commandExecutor.enforcement()
        options.events.append(options.sessionId, 'tool.completed', { ...lifecycle, status: 'denied', enforcement })
        return { denied: true, reason: `exec approval ${resolvedDecision.status}`, enforcement }
      }

      // 审批后二次校验：等待期间 Run 可能已取消/进入终态，取消后不得再派发。
      if (ctx.signal?.aborted === true) {
        const enforcement = commandExecutor.enforcement()
        options.events.append(options.sessionId, 'tool.completed', { ...lifecycle, status: 'aborted', enforcement })
        return { aborted: true, reason: 'approval resolved after cancellation', enforcement }
      }
      try {
        assertRunning()
      } catch (error) {
        const enforcement = commandExecutor.enforcement()
        const reason = error instanceof Error ? error.message : String(error)
        options.events.append(options.sessionId, 'tool.completed', { ...lifecycle, status: 'denied', enforcement })
        return { denied: true, reason: `run is not running: ${reason}`, enforcement }
      }
      // 消费批准票据：路径与输入哈希在审批时冻结，执行端不再重新解析。
      if (ticket === undefined || ticket.executable === null || ticket.inputHash !== currentHash) {
        const enforcement = commandExecutor.enforcement()
        options.events.append(options.sessionId, 'tool.completed', { ...lifecycle, status: 'denied', enforcement })
        return { denied: true, reason: 'no approved executable ticket for this tool call', enforcement }
      }

      // 先做策略预检：参数非法不产生 intent，避免把“未执行”记成“已派发”。
      try {
        commandExecutor.assertAllowed(command, [...args])
      } catch (error) {
        if (error instanceof CommandDeniedError) {
          const enforcement = commandExecutor.enforcement()
          options.events.append(options.sessionId, 'tool.completed', { ...lifecycle, status: 'denied', enforcement })
          return { denied: true, reason: error.message, enforcement }
        }
        throw error
      }

      // 执行前先持久化 intent：崩溃后能据此判定“已派发、结果未知”，不会重复执行。
      const execMode = options.sandboxMode ?? 'workspace-write'
      options.events.append(options.sessionId, 'tool.dispatched', {
        ...lifecycle, command, mode: execMode,
      })
      executions.set(ctx.toolCallId, { status: 'running', inputHash: currentHash })
      options.onToolDispatched?.({ toolCallId: ctx.toolCallId, command, args: [...args] })
      const settle = (result: HostToolResult, payload: Record<string, unknown>): HostToolResult => {
        options.events.append(options.sessionId, 'tool.completed', { ...lifecycle, ...payload })
        executions.set(ctx.toolCallId, { status: 'completed', inputHash: currentHash, result })
        return result
      }
      try {
        // 取消必须真传到子进程，否则长命令会继续产生副作用。
        const result = await commandExecutor.run(command, [...args], ctx.signal, {
          mode: execMode,
          executable: ticket.executable,
        })
        const enforcement = commandExecutor.enforcement()
        const observed: CommandObservation = {
          exitCode: result.exitCode ?? -1,
          stdout: result.stdout,
          stderr: result.stderr,
        }
        observation.recordCommand(command, args, observed)
        observation.recordExecution(ctx.toolCallId, observed, result.truncated)
        options.onToolCompleted?.({
          toolCallId: ctx.toolCallId,
          command,
          args: [...args],
          observation: observed,
        })
        return settle({
          denied: false,
          exitCode: observed.exitCode,
          stdout: observed.stdout,
          stderr: observed.stderr,
          timedOut: result.timedOut,
          truncated: result.truncated,
          enforcement,
        }, { status: 'applied', exitCode: observed.exitCode, enforcement })
      } catch (error) {
        if (error instanceof CommandDeniedError) {
          const enforcement = commandExecutor.enforcement()
          return settle({ denied: true, reason: error.message, enforcement }, { status: 'denied', enforcement })
        }
        if (error instanceof CommandAbortedError) {
          return settle({ aborted: true, phase: error.phase }, { status: 'aborted' })
        }
        // 已经派发但异常退出：副作用是否发生不确定，按 unknown 收敛，禁止自动重试。
        const reason = error instanceof Error ? error.message : String(error)
        return settle({ denied: true, reason: `exec failed: ${reason}` }, { status: 'failed', reason })
      }
      } finally {
        release(ctx.toolCallId)
      }
    },
    reportCompletion({ contractId, summary, evidenceRefs }, _ctx: ToolCallContext): HostToolResult {
      assertRunning()
      if (mode === 'chat') throw new Error('chat mode: report_completion is not available')
      if (contractId !== options.contract.id) {
        throw new Error(`contract mismatch: expected ${options.contract.id}, got ${contractId}`)
      }
      // attempt 的唯一计数层是 verifier.verify（agent_before_settle）；这里只读不扣。
      const attempt = budget.get(options.runId)
      // 自由文本不进语义事件，只留 hash 与引用。
      options.events.append(options.sessionId, 'model.responded', {
        runId: options.runId,
        contractId,
        summaryHash: hashText(summary),
        evidenceRefs: [...evidenceRefs],
      })
      // 只置 awaiting_verification；Verifier 由 agent_before_settle 唯一执行。
      const state = host.reportCompletion()
      return { state, attempt, verdict: 'pending', retryable: false, unmetItems: [] }
    },
  }

  /**
   * MCP 调用：与 exec_command 同级——审批、派发意图、终态事件、幂等与未知收敛都在这里，
   * Pi 适配层只负责账本匹配与结果序列化，不产生事件。
   */
  const invokeMcp = async (
    tool: { name: string; serverId: string; tool: string },
    params: Record<string, unknown>,
    ctx: ToolCallContext,
  ): Promise<HostToolResult> => {
    if (mcp === undefined) return { denied: true, reason: 'mcp is not configured' }
    assertRunning()
    const lifecycle = {
      runId: options.runId,
      toolCallId: ctx.toolCallId,
      toolName: tool.name,
      server: tool.serverId,
      mcpTool: tool.tool,
    }
    const inputHash = ApprovalLedger.hash(params)
    const known = executions.get(ctx.toolCallId)
    if (known?.status === 'completed') {
      return known.inputHash === inputHash
        ? known.result
        : { denied: true, reason: 'toolCallId reused with a different payload' }
    }
    if (known?.status === 'running') {
      return {
        denied: true,
        reason: known.inputHash === inputHash
          ? 'execution already in progress for this tool call'
          : 'toolCallId reused with a different payload',
      }
    }
    if (known?.status === 'unknown') return { denied: true, reason: known.reason }

    const logged = loggedExecution(ctx.toolCallId, tool.name)
    if (logged.dispatched && !logged.completed) {
      const reason = 'previous execution outcome is unknown; manual intervention required'
      executions.set(ctx.toolCallId, { status: 'unknown', reason })
      options.events.append(options.sessionId, 'error', { ...lifecycle, code: 'exec-outcome-unknown', reason })
      return { denied: true, reason }
    }
    if (logged.dispatched && logged.completed) {
      const result: HostToolResult = { denied: true, reason: 'execution already completed for this tool call' }
      executions.set(ctx.toolCallId, { status: 'completed', inputHash, result })
      return result
    }

    if (!reserve(ctx.toolCallId)) {
      return { denied: true, reason: 'execution already in progress for this tool call' }
    }
    try {
    // 与 exec 相同的复用规则：Pi 钩子已批准则不重复问人；直接调用路径自己请求一次。
    let decision = broker.decisionFor(ctx.toolCallId)
    let ticket = broker.ticketFor(ctx.toolCallId)
    const ticketMatches = decision?.status === 'approved' && ticket !== undefined && ticket.inputHash === inputHash
    if (!ticketMatches && (decision === undefined || decision.status === 'approved')) {
      decision = await broker.gate.request(
        broker.descriptor.describe(params, tool.name, ctx.toolCallId),
        ctx.signal,
      )
      ticket = broker.ticketFor(ctx.toolCallId)
    }
    const resolvedDecision: ApprovalDecision = decision ?? { status: 'unavailable', reason: 'approval not requested' }
    if (resolvedDecision.status !== 'approved') {
      options.events.append(options.sessionId, 'tool.completed', { ...lifecycle, status: 'denied' })
      return { denied: true, reason: `mcp approval ${resolvedDecision.status}` }
    }
    if (ticket === undefined || ticket.inputHash !== inputHash) {
      options.events.append(options.sessionId, 'tool.completed', { ...lifecycle, status: 'denied' })
      return { denied: true, reason: 'no approved ticket for this tool call' }
    }
    // 审批等待期间 Run 可能已取消：取消后不得再派发，也不得留下“已派发”幻觉。
    if (ctx.signal?.aborted === true) {
      options.events.append(options.sessionId, 'tool.completed', { ...lifecycle, status: 'aborted' })
      return { aborted: true, reason: 'approval resolved after cancellation' }
    }
    try {
      assertRunning()
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      options.events.append(options.sessionId, 'tool.completed', { ...lifecycle, status: 'denied' })
      return { denied: true, reason: `run is not running: ${reason}` }
    }

    options.events.append(options.sessionId, 'tool.dispatched', { ...lifecycle, mode: 'mcp', argsHash: inputHash })
    executions.set(ctx.toolCallId, { status: 'running', inputHash })
    try {
      const outcome = await mcp.call(tool.name, params, { signal: ctx.signal })
      const result: HostToolResult = {
        server: outcome.serverId,
        tool: outcome.tool,
        isError: outcome.isError,
        content: [...outcome.content],
        ...(outcome.structuredContent === undefined ? {} : { structuredContent: outcome.structuredContent }),
        durationMs: outcome.durationMs,
      }
      options.events.append(options.sessionId, 'tool.completed', {
        ...lifecycle,
        status: outcome.isError ? 'tool-error' : 'ok',
        durationMs: outcome.durationMs,
        contentBlocks: outcome.content.length,
      })
      executions.set(ctx.toolCallId, { status: 'completed', inputHash, result })
      return result
    } catch (error) {
      const failure = typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : 'mcp-call-failed'
      const reason = error instanceof Error ? error.message : String(error)
      // 取消/超时/连接断开：服务器是否已执行不可知，按 unknown 收敛，不写终态、不自动重试。
      executions.set(ctx.toolCallId, { status: 'unknown', reason })
      options.events.append(options.sessionId, 'error', {
        ...lifecycle,
        code: failure === 'aborted' ? 'mcp-call-aborted' : 'mcp-call-failed',
        failure,
        reason,
      })
      return failure === 'aborted'
        ? { aborted: true, reason, server: tool.serverId, tool: tool.tool }
        : { denied: true, reason: `mcp call failed: ${reason}`, server: tool.serverId, tool: tool.tool }
    }
    } finally {
      release(ctx.toolCallId)
    }
  }

  const externalTools: ExternalToolBinding[] = (mcp?.tools ?? []).map((tool) => ({
    name: tool.name,
    label: tool.name,
    description: `MCP ${tool.serverId}/${tool.tool}: ${tool.description}`,
    parameters: tool.inputSchema,
    execute: (params, ctx) => invokeMcp(tool, params, ctx),
  }))
  const approvalRequiredTools = [...mcpRoutes.keys()]

  let lastVerification: VerificationView | undefined
  const verifier: VerifierGate = {
    verify({ runId }): VerifierVerdict {
      const { budgetLeft } = budget.take(runId)
      const result = verifyContract(options.contract, observation)
      const retryable = result.retryable && budgetLeft
      const repairConditions = retryable
        ? [...result.unmetItems.map((id) => `unmet: ${id}`), ...(result.reason ? [result.reason] : [])]
        : []
      lastVerification = {
        verdict: result.verdict,
        retryable,
        unmetItems: [...result.unmetItems],
        repairConditions,
        evaluatedAt: result.evaluatedAt,
      }
      return { verdict: result.verdict, retryable, repairConditions }
    },
  }

  return {
    host,
    handlers,
    observation,
    broker,
    descriptor: broker.descriptor,
    verifier,
    hooks,
    mode,
    externalTools,
    approvalRequiredTools,
    mcpHealth: () => (mcp === undefined ? [] : [...mcp.health()]),
    mcpRevision: () => (mcp === undefined ? [] : [...mcp.revision()]),
    ...(chat === undefined ? {} : { chat }),
    attemptCount: (runId: string) => budget.get(runId),
    // chat 模式没有 task Host 状态机，返回 ChatRunController 的真实终态。
    runState: () => (chat === undefined ? host.currentState : (chat.state as RunState)),
    // 启动扫描发生在任何 Run 开始之前：不能把配置里的 runId 当作已有 Run 排除，
    // 否则上次停在该 id 上的活跃 Run 会被漏报、新任务又复用同一 id。
    startup: () => scanOrphanRuns(options.events, options.sessionId, []),
    recover: () => ({ unknownExecutions: unknownExecutions() }),
    enforcement: () => commandExecutor.enforcement(),
    verification: () => (lastVerification === undefined ? undefined : {
      ...lastVerification,
      unmetItems: [...lastVerification.unmetItems],
      repairConditions: [...lastVerification.repairConditions],
    }),
  }
}

/** 启动孤儿 Run 扫描：按「最后一次状态迁移」判断活跃态，保留真实 from。 */
export function scanOrphanRuns(
  events: SemanticEventStore,
  sessionId: string,
  runIds: readonly string[],
  excludeRunIds: readonly string[] = [],
): string[] {
  const eventsRead = events.read(sessionId)
  const lastState = new Map<string, string>()
  for (const event of eventsRead) {
    const payload = event.payload as Record<string, unknown>
    const runId = typeof payload?.runId === 'string' ? payload.runId : undefined
    if (!runId) continue
    if (event.type === 'run.started') {
      if (!lastState.has(runId)) lastState.set(runId, 'running')
    } else if (event.type === 'run.state_changed') {
      const to = typeof payload.to === 'string' ? payload.to : undefined
      if (to) lastState.set(runId, to)
    }
  }
  // 基线 §4.10：只有这四种活跃态且无 Host 进程才收敛；
  // awaiting_user 是用户显式暂停（task 自然停下），不得判成崩溃残留。
  const orphanStates = new Set([
    'running',
    'awaiting_approval',
    'awaiting_verification',
    'awaiting_human_verification',
  ])
  const excluded = new Set(excludeRunIds)
  const orphans = [...new Set([...lastState.keys(), ...runIds])]
    .filter((runId) => {
      const state = lastState.get(runId) ?? 'running'
      return orphanStates.has(state) && !excluded.has(runId)
    })
    .sort()
  for (const runId of orphans) {
    const from = lastState.get(runId) ?? 'running'
    recordRunState(events, sessionId, { runId, from, to: 'interrupted', reason: 'startup-orphan-scan' })
  }
  return orphans
}
