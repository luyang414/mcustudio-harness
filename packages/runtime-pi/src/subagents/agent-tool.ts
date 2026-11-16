import type {
  AgentToolUpdateCallback,
  CreateAgentSessionOptions,
  ExtensionContext,
  ExtensionFactory,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent'
import { childSystemPrompt, READ_ONLY_SUBAGENT_ROLES, subagentRole } from './roles.js'
import type { SubagentService } from './types.js'

type ModelRuntime = NonNullable<CreateAgentSessionOptions['modelRuntime']>

export interface ReadOnlySubagentsOptions {
  readonly service: SubagentService
  readonly isEnabled: () => boolean
  readonly hostSessionId: string
  readonly agentDir: string
  readonly modelRuntime: ModelRuntime
  readonly readOnlyTools: (cwd: string) => readonly ToolDefinition[]
  readonly readOnlyToolNames: readonly string[]
  readonly maxPerTurn?: number
  readonly maxTurns?: number
  /** Host user-turn identity; when supplied, quotas do not reset on Pi model steps. */
  readonly turnId?: () => string | undefined
}

const MAX_TASK_CHARS = 16_000
const MAX_REPORT_CHARS = 50_000

function description(): string {
  const roles = READ_ONLY_SUBAGENT_ROLES.map(role => `- ${role.name}: ${role.description}`).join('\n')
  return `Delegate a self-contained read-only task to a specialized subagent. The subagent has its own isolated context, cannot see the parent conversation, cannot ask questions, cannot edit files, execute commands, use MCP, or delegate again. Give it everything it needs in the task. Use it for broad reconnaissance, independent investigation, or a review that benefits from fresh context; do not use it for small edits or tasks that need user interaction.
Available subagent types:
${roles}`
}

/** A Pi extension exposing only the read-only Agent tool. */
export function createReadOnlySubagentsExtension(options: ReadOnlySubagentsOptions): ExtensionFactory {
  const maxPerTurn = options.maxPerTurn ?? 2
  let callsThisTurn = 0
  let lastTurnId: string | undefined
  const errored = new Map<string, import('./types.js').SubagentRunDetails>()

  return pi => {
    pi.on('turn_start', () => {
      if (options.turnId === undefined) callsThisTurn = 0
    })
    pi.on('turn_end', () => { errored.clear() })
    pi.on('tool_result', event => {
      const details = errored.get(event.toolCallId)
      if (details === undefined) return undefined
      errored.delete(event.toolCallId)
      return event.isError ? { details } : undefined
    })
    const register = (_ctx: ExtensionContext): void => {
      pi.registerTool({
        name: 'Agent',
        label: 'Agent',
        description: description(),
        parameters: {
          type: 'object',
          properties: {
            subagent_type: { type: 'string', description: 'The read-only subagent role to run.' },
            task: { type: 'string', description: 'The complete, self-contained task for the subagent.' },
          },
          required: ['subagent_type', 'task'],
          additionalProperties: false,
        } as never,
        async execute(toolCallId: string, params: unknown, signal: AbortSignal | undefined,
          onUpdate: AgentToolUpdateCallback<unknown> | undefined,
          ctx: ExtensionContext) {
          if (!options.isEnabled()) throw new Error('Subagents are disabled in this session.')
          const input = params as { subagent_type?: unknown; task?: unknown }
          if (typeof input.subagent_type !== 'string' || typeof input.task !== 'string') throw new Error('Agent requires subagent_type and task.')
          const role = subagentRole(input.subagent_type)
          if (role === undefined) throw new Error(`Unknown subagent type "${input.subagent_type}". Available: ${READ_ONLY_SUBAGENT_ROLES.map(value => value.name).join(', ')}`)
          if (input.task.trim() === '' || input.task.length > MAX_TASK_CHARS) throw new Error(`Agent task must be 1–${MAX_TASK_CHARS} characters.`)
          const turnId = options.turnId?.()
          if (turnId !== undefined && turnId !== lastTurnId) {
            lastTurnId = turnId
            callsThisTurn = 0
          }
          callsThisTurn += 1
          if (callsThisTurn > maxPerTurn) throw new Error(`At most ${maxPerTurn} Agent calls are allowed per parent turn.`)
          if (ctx.model === undefined) throw new Error('No model is available for the subagent.')

          const tools = options.readOnlyTools(ctx.cwd)
          if (options.readOnlyToolNames.length === 0) throw new Error('Subagent has no read-only tools.')
          const child = await options.service.createChild({
            parentSessionId: options.hostSessionId,
            roleName: role.name,
            systemPrompt: childSystemPrompt(role, ctx.cwd),
            workspaceRoot: ctx.cwd,
            cwd: ctx.cwd,
            agentDir: options.agentDir,
            modelRuntime: options.modelRuntime,
            model: ctx.model,
            ...(ctx.thinkingLevel === undefined ? {} : { thinkingLevel: ctx.thinkingLevel }),
            tools,
            toolNames: options.readOnlyToolNames,
            ...(options.maxTurns === undefined ? {} : { maxTurns: options.maxTurns }),
          })
          try {
            const outcome = await child.run(input.task, {
              ...(signal === undefined ? {} : { signal }),
              onUpdate: details => onUpdate?.({
                content: [{ type: 'text' as const, text: details.status }],
                details,
              }),
            })
            if (outcome.status === 'error') {
              errored.set(toolCallId, outcome.details)
              throw new Error(outcome.errorMessage ?? `Subagent ${role.name} failed.`)
            }
            if (outcome.status === 'aborted') {
              errored.set(toolCallId, outcome.details)
              throw new Error(outcome.details.abortReason === 'turn-limit' ? 'Subagent reached its turn limit.' : 'Subagent run aborted.')
            }
            const text = outcome.finalText ?? '(no report)'
            return {
              content: [{ type: 'text', text: text.length > MAX_REPORT_CHARS ? `${text.slice(0, MAX_REPORT_CHARS)}\n[truncated]` : text }],
              details: outcome.details,
            }
          } finally {
            await child.dispose()
          }
        },
      })
    }
    pi.on('session_start', (_event, ctx) => { register(ctx) })
    pi.on('before_agent_start', (_event, ctx) => { register(ctx) })
  }
}
