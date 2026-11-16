import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type SessionManager as SessionManagerType,
} from '@earendil-works/pi-coding-agent'
import { ensureSubagentDirectory } from './paths.js'
import { Semaphore } from './semaphore.js'
import type {
  SubagentChild,
  SubagentChildSpec,
  SubagentRunDetails,
  SubagentRunOptions,
  SubagentRunOutcome,
  SubagentService,
  SubagentStatus,
  SubagentUsage,
} from './types.js'

interface AssistantView {
  readonly stopReason?: string
  readonly errorMessage?: string
  readonly content: readonly { readonly type: string; readonly text?: string }[]
  readonly usage?: { readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number }
}

interface UsageBaseline {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly cost: number
}

const DEFAULT_MAX_TURNS = 8

function limitRuntime(runtime: import('@earendil-works/pi-coding-agent').ModelRuntime, maxTurns: number,
  limit: { hit: boolean; requests: number }): import('@earendil-works/pi-coding-agent').ModelRuntime {
  return new Proxy(runtime, {
    get(target, property) {
      if (property === 'streamSimple') {
        return async (...args: unknown[]) => {
          if (limit.requests >= maxTurns) {
            limit.hit = true
            throw new Error('Subagent turn limit reached')
          }
          limit.requests += 1
          return Reflect.apply((target as unknown as { streamSimple: (...values: unknown[]) => unknown }).streamSimple, target, args)
        }
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  }) as unknown as import('@earendil-works/pi-coding-agent').ModelRuntime
}

/** A child session; one run at a time, no background execution, no recursive delegation. */
class Child implements SubagentChild {
  private active: { controller: AbortController; settled: Promise<void>; resolve: () => void; reason?: string } | undefined
  private last: AssistantView | undefined
  private finalStatus: SubagentStatus | undefined
  private abortedByLimit = false
  private disposed = false
  private abortReason: string | undefined
  private usageMessages = 0
  private usageComplete = true
  private requestBaseline = 0

  constructor(
    readonly session: AgentSession,
    readonly sessionManager: SessionManagerType,
    readonly roleName: string,
    readonly parentSessionId: string,
    private readonly semaphore: Semaphore,
    private readonly maxTurns: number,
    private readonly limit: { hit: boolean; requests: number },
    private readonly onDispose: (child: Child) => void,
  ) {}

  get sessionId(): string {
    return this.session.sessionId
  }

  get status(): SubagentStatus | undefined {
    return this.finalStatus
  }

  async run(task: string, options: SubagentRunOptions = {}): Promise<SubagentRunOutcome> {
    if (this.disposed) throw new Error('Subagent session is disposed')
    if (this.active !== undefined) throw new Error('Subagent already has a run in flight')
    const startedAt = Date.now()
    const baseline = usageBaseline(this.session)
    const controller = new AbortController()
    const forward = () => {
      controller.abort(options.signal?.reason)
      this.session.clearQueue()
      if (this.session.isStreaming) void this.session.abort().catch(() => {})
    }
    if (options.signal?.aborted === true) forward()
    else options.signal?.addEventListener('abort', forward, { once: true })
    this.last = undefined
    this.finalStatus = 'queued'
    this.abortReason = undefined
    this.usageMessages = 0
    this.usageComplete = true
    this.requestBaseline = this.limit.requests
    let turns = 0
    let toolCalls = 0
    let activity: string | undefined
    let capSteered = false
    let resolveSettled = () => {}
    const settled = new Promise<void>(resolve => { resolveSettled = resolve })
    this.active = { controller, settled, resolve: resolveSettled }
    const emit = (status: SubagentStatus): void => {
      options.onUpdate?.(this.details(task, status, turns, toolCalls, activity, startedAt, baseline))
    }
    emit('queued')
    let release: (() => void) | undefined
    try {
      release = await this.semaphore.acquire(controller.signal)
    } catch {
      // The signal was aborted while this child waited for a concurrency slot.
    }
    if (release === undefined) {
      this.finalStatus = 'aborted'
      const outcome: SubagentRunOutcome = {
        status: 'aborted',
        errorMessage: 'aborted before start',
        details: this.details(task, 'aborted', 0, 0, undefined, startedAt, baseline),
      }
      this.active = undefined
      options.signal?.removeEventListener('abort', forward)
      resolveSettled()
      return outcome
    }
    this.finalStatus = 'running'
    emit('running')
    const unsubscribe = this.session.subscribe(event => {
      if (event.type === 'message_end' && event.message.role === 'assistant') {
        this.last = event.message as unknown as AssistantView
        this.usageMessages += 1
        const usage = this.last.usage
        this.usageComplete &&= usage !== undefined && [usage.input, usage.output, usage.cacheRead, usage.cacheWrite]
          .every(value => Number.isFinite(value) && value >= 0)
          && usage.input + usage.output + usage.cacheRead + usage.cacheWrite > 0
      }
      if (controller.signal.aborted && event.type === 'agent_start') {
        this.session.clearQueue()
        void this.session.abort().catch(() => {})
      }
      if (event.type === 'tool_execution_start') {
        toolCalls += 1
        activity = event.toolName
        emit('running')
      } else if (event.type === 'turn_end') {
        turns += 1
        if (event.message.role === 'assistant') this.last = event.message as unknown as AssistantView
        const continues = event.message.role === 'assistant'
          && event.message.content.some(block => block.type === 'toolCall')
        if (turns >= this.maxTurns && continues && !capSteered) {
          capSteered = true
          this.abortedByLimit = true
          this.abortReason = 'turn-limit'
          this.session.clearQueue()
          this.session.agent.abort()
          void this.session.abort().catch(() => {})
        }
        emit('running')
      } else if (event.type === 'turn_start' && turns >= this.maxTurns) {
        this.abortedByLimit = true
        this.abortReason = 'turn-limit'
        void this.session.abort().catch(() => {})
      }
    })
    try {
      if (!controller.signal.aborted) {
        await this.session.prompt(task, { expandPromptTemplates: false, source: 'extension' })
      }
    } catch (error) {
      if (!controller.signal.aborted && !this.abortedByLimit && !this.limit.hit) {
        this.finalStatus = 'error'
        this.abortReason = error instanceof Error ? error.message : String(error)
      }
    } finally {
      unsubscribe()
      options.signal?.removeEventListener('abort', forward)
      this.session.clearQueue()
      release?.()
    }
    const last = this.last as AssistantView | undefined
    const finalText = textOf(last)
    const status = this.limit.hit || this.abortedByLimit
      ? 'aborted'
      : this.finalStatus === 'error'
        ? 'error'
        : controller.signal.aborted || last?.stopReason === 'aborted'
          ? 'aborted'
          : last?.stopReason === 'error' || last?.stopReason === 'length' || finalText === undefined
            ? 'error'
            : 'completed'
    this.finalStatus = status
    const errorMessage = last?.errorMessage ?? this.abortReason ?? (finalText === undefined ? 'Subagent returned no report.' : undefined)
    const outcome: SubagentRunOutcome = {
      status,
      ...(status === 'completed' && finalText !== undefined ? { finalText } : {}),
      ...(status === 'error' && errorMessage !== undefined ? { errorMessage } : {}),
      details: this.details(task, status, turns, toolCalls, activity, startedAt, baseline),
    }
    this.active = undefined
    resolveSettled()
    return outcome
  }

  async abort(reason = 'user'): Promise<void> {
    if (this.disposed) return
    this.abortReason = reason
    if (this.active !== undefined) this.finalStatus = 'aborted'
    this.active?.controller.abort()
    this.session.clearQueue()
    if (this.session.isStreaming) await this.session.abort().catch(() => {})
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    const active = this.active
    await this.abort('disposed')
    if (active !== undefined) await active.settled
    this.disposed = true
    this.session.dispose()
    this.onDispose(this)
  }

  private details(task: string, status: SubagentStatus, turns: number, toolCalls: number, activity: string | undefined,
    startedAt: number, baseline: UsageBaseline): SubagentRunDetails {
    const stats = this.session.getSessionStats()
    const abortReason = this.detailsAbortReason()
    const usage: SubagentUsage = {
      input: stats.tokens.input - baseline.input,
      output: stats.tokens.output - baseline.output,
      cacheRead: stats.tokens.cacheRead - baseline.cacheRead,
      cacheWrite: stats.tokens.cacheWrite - baseline.cacheWrite,
      cost: stats.cost - baseline.cost,
      turns,
      toolCalls,
      modelAttempts: this.limit.requests - this.requestBaseline,
      measured: this.usageComplete && this.usageMessages === this.limit.requests - this.requestBaseline,
      contextTokens: stats.contextUsage?.tokens ?? 0,
    }
    return {
      childSessionId: this.sessionId,
      roleName: this.roleName,
      task,
      status,
      ...(this.session.model === undefined ? {} : { model: `${this.session.model.provider}/${this.session.model.id}` }),
      ...(this.session.thinkingLevel === undefined ? {} : { thinkingLevel: this.session.thinkingLevel }),
      usage,
      durationMs: Date.now() - startedAt,
      ...(activity === undefined ? {} : { activity }),
      ...(abortReason === undefined ? {} : { abortReason }),
    }
  }

  private detailsAbortReason(): string | undefined {
    return this.limit.hit || this.abortedByLimit ? 'turn-limit' : this.abortReason
  }
}

function usageBaseline(session: AgentSession): UsageBaseline {
  const stats = session.getSessionStats()
  return { input: stats.tokens.input, output: stats.tokens.output, cacheRead: stats.tokens.cacheRead, cacheWrite: stats.tokens.cacheWrite, cost: stats.cost }
}

function textOf(message: AssistantView | undefined): string | undefined {
  if (message === undefined) return undefined
  const text = message.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n').trim()
  return text === '' ? undefined : text
}

/** Create the child-session service used by the read-only subagent extension. */
export function createSubagentService(options: { maxConcurrentPerParent?: number } = {}): SubagentService {
  const limit = options.maxConcurrentPerParent ?? 2
  const children = new Map<string, Child>()
  const byParent = new Map<string, Set<string>>()
  const semaphores = new Map<string, Semaphore>()
  const generations = new Map<string, number>()
  const pending = new Map<Promise<SubagentChild>, string>()
  const closingParents = new Map<string, Promise<void>>()
  let disposing: Promise<void> | undefined
  let closed = false

  const semaphore = (parentSessionId: string): Semaphore => {
    let current = semaphores.get(parentSessionId)
    if (current === undefined) {
      current = new Semaphore(limit)
      semaphores.set(parentSessionId, current)
    }
    return current
  }

  const service: SubagentService = {
    createChild(spec: SubagentChildSpec): Promise<SubagentChild> {
      const generation = generations.get(spec.parentSessionId) ?? 0
      const creating = assemble(spec, generation)
      pending.set(creating, spec.parentSessionId)
      void creating.then(() => pending.delete(creating), () => pending.delete(creating))
      return creating
    },
    findChild(sessionId) {
      return children.get(sessionId)
    },
    childrenOf(parentSessionId) {
      return [...(byParent.get(parentSessionId) ?? [])].flatMap(id => {
        const child = children.get(id)
        return child === undefined ? [] : [child]
      })
    },
    disposeChildrenOf(parentSessionId) {
      const existing = closingParents.get(parentSessionId)
      if (existing !== undefined) return existing
      generations.set(parentSessionId, (generations.get(parentSessionId) ?? 0) + 1)
      const closing = (async () => {
        const ids = [...(byParent.get(parentSessionId) ?? [])]
        await Promise.all([
          ...ids.map(async id => { await children.get(id)?.dispose() }),
          ...[...pending].filter(([, parent]) => parent === parentSessionId).map(async ([creating]) => { await creating.catch(() => {}) }),
        ])
        byParent.delete(parentSessionId)
        semaphores.delete(parentSessionId)
      })()
      closingParents.set(parentSessionId, closing)
      void closing.then(() => closingParents.delete(parentSessionId), () => closingParents.delete(parentSessionId))
      return closing
    },
    dispose() {
      if (disposing !== undefined) return disposing
      closed = true
      disposing = (async () => {
        await Promise.all([...children.values()].map(child => child.dispose()))
        await Promise.allSettled(pending.keys())
        await Promise.allSettled(closingParents.values())
        children.clear()
        byParent.clear()
        semaphores.clear()
      })()
      return disposing
    },
  }
  return service

  async function assemble(spec: SubagentChildSpec, generation: number): Promise<SubagentChild> {
    const checkOpen = () => {
      if (closed || closingParents.has(spec.parentSessionId) || generation !== (generations.get(spec.parentSessionId) ?? 0)) {
        throw new Error('Subagent owner is closed or disposed')
      }
    }
    if (closed) throw new Error('Subagent service is closed')
    checkOpen()
    if (spec.toolNames.length === 0) throw new Error('Subagent needs at least one tool')
    const dir = ensureSubagentDirectory(spec.workspaceRoot, spec.agentDir, spec.parentSessionId)
    const sessionManager = SessionManager.create(spec.cwd, dir)
    const maxTurns = spec.maxTurns ?? DEFAULT_MAX_TURNS
    const limit = { hit: false, requests: 0 }
    // Do not let a child resolve project settings or package declarations. A
    // file-backed SettingsManager can inspect/install project extensions
    // before the loader's noExtensions filter runs.
    const settingsManager = SettingsManager.inMemory({}, { projectTrusted: false })
    const loader = new DefaultResourceLoader({
      cwd: spec.cwd,
      agentDir: spec.agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      appendSystemPrompt: [],
      systemPrompt: spec.systemPrompt,
    })
    await loader.reload()
    checkOpen()
    const { session } = await createAgentSession({
      cwd: spec.cwd,
      agentDir: spec.agentDir,
      modelRuntime: limitRuntime(spec.modelRuntime, maxTurns, limit),
      model: spec.model,
      ...(spec.thinkingLevel === undefined ? {} : { thinkingLevel: spec.thinkingLevel }),
      tools: [...spec.toolNames],
      customTools: [...spec.tools],
      noTools: 'builtin',
      resourceLoader: loader,
      settingsManager,
      sessionManager,
    })
    try { checkOpen() } catch (error) { session.dispose(); throw error }
    const child = new Child(session, sessionManager, spec.roleName, spec.parentSessionId,
      semaphore(spec.parentSessionId), maxTurns, limit, remove)
    children.set(child.sessionId, child)
    const set = byParent.get(spec.parentSessionId) ?? new Set<string>()
    set.add(child.sessionId)
    byParent.set(spec.parentSessionId, set)
    return child
  }

  function remove(child: Child): void {
    children.delete(child.sessionId)
    const set = byParent.get(child.parentSessionId)
    set?.delete(child.sessionId)
    if (set?.size === 0) byParent.delete(child.parentSessionId)
  }
}
