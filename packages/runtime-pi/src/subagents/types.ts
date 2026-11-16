import type {
  AgentSession,
  CreateAgentSessionOptions,
  SessionManager,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent'

type ModelRuntime = NonNullable<CreateAgentSessionOptions['modelRuntime']>
type Model = NonNullable<CreateAgentSessionOptions['model']>
type ThinkingLevel = NonNullable<CreateAgentSessionOptions['thinkingLevel']>

export type SubagentStatus = 'queued' | 'running' | 'completed' | 'error' | 'aborted'

export interface SubagentUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cost: number
  turns: number
  /** Absent in historical records; never infer tool calls from model turns. */
  toolCalls?: number
  modelAttempts?: number
  /** True only when every attempted response supplied non-placeholder usage. */
  measured?: boolean
  contextTokens: number
}

export interface SubagentRunDetails {
  readonly childSessionId: string
  readonly roleName: string
  readonly task: string
  readonly status: SubagentStatus
  readonly model?: string
  readonly thinkingLevel?: ThinkingLevel
  readonly usage: SubagentUsage
  readonly durationMs: number
  readonly activity?: string
  readonly abortReason?: string
}

export interface SubagentRunOutcome {
  readonly status: Exclude<SubagentStatus, 'queued' | 'running'>
  readonly finalText?: string
  readonly errorMessage?: string
  readonly details: SubagentRunDetails
}

export interface SubagentRunOptions {
  readonly signal?: AbortSignal
  readonly onUpdate?: (details: SubagentRunDetails) => void
  readonly maxTurns?: number
}

export interface SubagentChildSpec {
  readonly parentSessionId: string
  readonly roleName: string
  readonly systemPrompt: string
  readonly workspaceRoot: string
  readonly cwd: string
  readonly agentDir: string
  readonly modelRuntime: ModelRuntime
  readonly model: Model
  readonly thinkingLevel?: ThinkingLevel
  readonly tools: readonly ToolDefinition[]
  readonly toolNames: readonly string[]
  readonly maxTurns?: number
}

export interface SubagentChild {
  readonly sessionId: string
  readonly session: AgentSession
  readonly sessionManager: SessionManager
  readonly status: SubagentStatus | undefined
  run(task: string, options?: SubagentRunOptions): Promise<SubagentRunOutcome>
  abort(reason?: string): Promise<void>
  dispose(): Promise<void>
}

export interface SubagentService {
  createChild(spec: SubagentChildSpec): Promise<SubagentChild>
  findChild(sessionId: string): SubagentChild | undefined
  childrenOf(parentSessionId: string): readonly SubagentChild[]
  disposeChildrenOf(parentSessionId: string): Promise<void>
  dispose(): Promise<void>
}
