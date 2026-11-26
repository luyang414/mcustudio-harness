/**
 * Code-generated agent status block (SP-09).
 *
 * The block is appended as a trailing custom message after tool results, never
 * written into the static system prompt. Only facts the Host can compute are
 * included; checks and other judgement calls keep their original tool evidence.
 */

export interface AgentStatusInput {
  readonly permission: string
  readonly planMode: boolean
  readonly changedFiles: readonly string[]
  readonly goal?: { readonly objective: string; readonly phase: string }
  readonly unresolved?: readonly string[]
  readonly todos?: { readonly completed: number; readonly inProgress: number; readonly pending: number }
}

export function formatAgentStatus(input: AgentStatusInput): string {
  const files = [...input.changedFiles].slice(0, 20)
  const more = input.changedFiles.length - files.length
  const changed = files.length === 0
    ? '0'
    : `${input.changedFiles.length} (${files.join(', ')}${more > 0 ? `, +${more} more` : ''})`
  const lines = [
    '<agent_status>',
    `goal: ${input.goal?.objective ?? 'none'}`,
    `goal_phase: ${input.goal?.phase ?? 'none'}`,
    `permission: ${input.permission}`,
    `plan_mode: ${input.planMode}`,
    `changed_files: ${changed}`,
  ]
  if (input.todos !== undefined) {
    lines.push(`todo: ${input.todos.completed} completed, ${input.todos.inProgress} in progress, ${input.todos.pending} pending`)
  }
  if (input.unresolved !== undefined && input.unresolved.length > 0) {
    lines.push(`unresolved: ${input.unresolved.join('; ')}`)
  }
  lines.push('</agent_status>')
  return lines.join('\n')
}
