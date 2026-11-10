import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ApplyJournal, ApprovalChannel, ApprovalPrompt } from '@agent-desktop/approval-service'
import { recordRunState, type SemanticEventStore } from '@agent-desktop/event-store'
import { filePrecondition, type ProposalStore } from '@agent-desktop/proposal-store'
import type { PolicyEngine } from '@agent-desktop/policy-engine'
import { toolsForMode, type SessionMode, type ToolRegistry } from '@agent-desktop/tool-registry'
import { CommandAbortedError, CommandDeniedError, CommandExecutor, FileExecutor, proposalTargetPath } from '@agent-desktop/sandbox'
import {
  isTerminal,
  verifyContract,
  type BudgetUsage,
  type CommandObservation,
  type RunState,
  type SuccessContract,
  type VerificationContext,
} from '@agent-desktop/verifier'
import { ApprovalLedger } from '@agent-desktop/runtime-pi'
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
} from '@agent-desktop/runtime-pi'
import { AgentHost } from './host.js'
import { ChatRunController, type ChatCompletionPolicy } from './chat.js'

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

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** 真实磁盘观测：readFile / hasChanged / changedFiles / commandResult 均由世界派生，不接受模型自述。 */
export class WorkspaceObservation implements VerificationContext {
  private readonly baseline = new Map<string, string>()
  private readonly commands = new Map<string, CommandObservation>()
  private readonly startedAt: number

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

  get budgetUsage(): BudgetUsage {
    return { elapsedMs: Math.max(0, this.clock() - this.startedAt) }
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

  /** 供测试观察真实快照，不参与 Verifier 判定。 */
  get baselineSize(): number {
    return this.baseline.size
  }
}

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
}

export interface ApprovalBrokerOptions {
  sessionId: string
  human: ApprovalChannel
  proposals: ProposalStore
  /** 审批超时 = 拒绝；abort 同样拒绝，迟到批准不得写入凭证。 */
  approvalTimeoutMs?: number
}

/**
 * 统一审批点：从真实 Proposal 读取 diff/路径/哈希，人类看到的就是将被执行的内容。
 * Host 层 apply 复用凭证避免双重审批，且 fail-closed 拒绝未经批准的写操作。
 */
export function createApprovalBroker(options: ApprovalBrokerOptions): ApprovalBroker {
  const approved = new Map<string, string>()
  const decisions: Array<{ toolCallId: string; status: string }> = []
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
        expiresAt: null,
        evidenceRef: null,
      }
      if (toolName === 'exec_command') {
        const command = typeof raw.command === 'string' ? raw.command : ''
        const args = Array.isArray(raw.args) ? raw.args.filter((a): a is string => typeof a === 'string') : []
        if (!command) throw new Error('exec_command approval requires command')
        return {
          ...base,
          command,
          args,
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
        const prompt: ApprovalPrompt = {
          proposalId: key,
          toolName: request.toolName,
          diff: request.diff,
          diffHash: request.diffHash,
          paths: request.paths,
          expiresAt: request.expiresAt ?? new Date(Date.now() + 60_000).toISOString(),
          ...(request.command === null ? {} : { command: request.command, args: request.args }),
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
        decisions.push({ toolCallId, status })
        if (status === 'approved') approved.set(key, request.inputHash)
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
  contract: SuccessContract
  mode?: SessionMode
  maxAttempts?: number
  chatPolicy?: ChatCompletionPolicy
  /** Host 自身状态路径（Pi sessionFile / agentDir），排除出工作区观测。 */
  hostStatePaths?: readonly string[]
  approvalTimeoutMs?: number
  now?: () => number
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
  const clock = options.now ?? Date.now
  const observation = new WorkspaceObservation(options.workspaceRoot, clock, options.hostStatePaths ?? [])
  const budget = createRunBudget(options.maxAttempts ?? 3)
  const fileExecutor = new FileExecutor(options.workspaceRoot)
  const commandExecutor = new CommandExecutor(options.workspaceRoot, {
    allowlist: options.commandAllowlist.length > 0 ? options.commandAllowlist : ['__no_commands_allowed__'],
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
        if (!isTerminal(state)) hostRef?.cancel()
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
    human: options.channel,
    proposals: options.proposals,
    ...(options.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: options.approvalTimeoutMs }),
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
    ...(options.journal === undefined ? {} : { journal: options.journal }),
    onApply: (proposal) => {
      fileExecutor.execute(proposal)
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
    async apply({ proposalId, diffHash, preconditionHash }, _ctx: ToolCallContext): Promise<HostToolResult> {
      if (mode === 'chat') throw new Error('chat mode: apply_edit is not available')
      assertRunning()
      return (await host.apply(proposalId, { diffHash, preconditionHash })) as unknown as HostToolResult
    },
    async exec({ command, args }, ctx: ToolCallContext): Promise<HostToolResult> {
      if (mode === 'chat') throw new Error('chat mode: exec_command is not available')
      assertRunning()

      // exec 与 apply 同级的审批/派发/结果事件：Pi 钩子已决策则复用，
      // 直接调用路径自行请求一次，保证任何入口都不会绕过审批。
      const decision =
        broker.decisionFor(ctx.toolCallId) ??
        (await broker.gate.request(
          broker.descriptor.describe({ command, args }, 'exec_command', ctx.toolCallId),
          ctx.signal,
        ))
      const approvalHash = hashText(`${command} ${args.join(' ')}`)
      const lifecycle = { runId: options.runId, toolCallId: ctx.toolCallId, toolName: 'exec_command' }
      options.events.append(options.sessionId, 'approval.requested', {
        ...lifecycle, proposalId: null, diffHash: approvalHash,
        timeoutMs: options.approvalTimeoutMs ?? 60_000,
      })
      options.events.append(options.sessionId, 'approval.decided', {
        ...lifecycle, proposalId: null, decision: decision.status,
      })
      if (decision.status !== 'approved') {
        options.events.append(options.sessionId, 'tool.completed', { ...lifecycle, status: 'denied' })
        return { denied: true, reason: `exec approval ${decision.status}` }
      }

      // 审批后二次校验：期间 Run 可能已进入终态。
      assertRunning()
      try {
        // 取消必须真传到子进程，否则长命令会继续产生副作用。
        const result = await commandExecutor.run(command, [...args], ctx.signal)
        const observed: CommandObservation = {
          exitCode: result.exitCode ?? -1,
          stdout: result.stdout,
          stderr: result.stderr,
        }
        observation.recordCommand(command, args, observed)
        options.events.append(options.sessionId, 'tool.dispatched', lifecycle)
        options.events.append(options.sessionId, 'tool.completed', {
          ...lifecycle, status: 'applied', exitCode: observed.exitCode,
        })
        return {
          denied: false,
          exitCode: observed.exitCode,
          stdout: observed.stdout,
          stderr: observed.stderr,
          timedOut: result.timedOut,
          truncated: result.truncated,
        }
      } catch (error) {
        if (error instanceof CommandDeniedError) {
          options.events.append(options.sessionId, 'tool.completed', { ...lifecycle, status: 'denied' })
          return { denied: true, reason: error.message }
        }
        if (error instanceof CommandAbortedError) {
          options.events.append(options.sessionId, 'tool.completed', { ...lifecycle, status: 'aborted' })
          return { aborted: true, phase: error.phase }
        }
        throw error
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

  const verifier: VerifierGate = {
    verify({ runId }): VerifierVerdict {
      const { budgetLeft } = budget.take(runId)
      const result = verifyContract(options.contract, observation)
      const retryable = result.retryable && budgetLeft
      return {
        verdict: result.verdict,
        retryable,
        repairConditions: retryable
          ? [...result.unmetItems.map((id) => `unmet: ${id}`), ...(result.reason ? [result.reason] : [])]
          : [],
      }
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
    ...(chat === undefined ? {} : { chat }),
    attemptCount: (runId: string) => budget.get(runId),
    // chat 模式没有 task Host 状态机，返回 ChatRunController 的真实终态。
    runState: () => (chat === undefined ? host.currentState : (chat.state as RunState)),
    startup: () => scanOrphanRuns(options.events, options.sessionId, [], [options.runId]),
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
