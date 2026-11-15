import type { ContextWithSystemEvent } from '@earendil-works/pi-coding-agent'

type Messages = ContextWithSystemEvent['messages']

/** 与 Host `session.appendMetadata('desktop.todos', { todos })` 的条目类型一致。 */
export const TODO_METADATA = 'desktop.todos'
export const TODO_CARRYOVER_METADATA = 'coding-todo-carryover'
const MAX_CARRYOVER_BYTES = 8 * 1024

export type TodoStatus = 'pending' | 'in_progress' | 'completed'
export interface CarryTodo { readonly content: string; readonly status: TodoStatus }

const statuses = new Set<TodoStatus>(['pending', 'in_progress', 'completed'])

/** 取最后一条有效持久化清单；损坏记录跳过，不影响更早的有效记录。 */
export function latestTodos(records: readonly unknown[]): readonly CarryTodo[] | undefined {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = typeof records[index] === 'object' && records[index] !== null && !Array.isArray(records[index])
      ? records[index] as Record<string, unknown> : undefined
    if (record === undefined || !Array.isArray(record['todos'])) continue
    const items: CarryTodo[] = []
    let valid = true
    for (const entry of record['todos']) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) { valid = false; break }
      const row = entry as Record<string, unknown>
      const content = typeof row['content'] === 'string' ? row['content'].trim() : ''
      const status = row['status']
      if (content === '' || content.length > 500 || typeof status !== 'string' || !statuses.has(status as TodoStatus)) { valid = false; break }
      items.push({ content, status: status as TodoStatus })
    }
    if (valid && items.length <= 100) return items
  }
  return undefined
}

function renderTodos(todos: readonly CarryTodo[]): string {
  const header = 'Current task list (restored after compaction; call todo_read or keep the complete list when updating):'
  const lines: string[] = []
  let used = Buffer.byteLength(`${header}\n`, 'utf8')
  let omitted = 0
  for (const todo of todos) {
    const line = `- [${todo.status}] ${todo.content}`
    const bytes = Buffer.byteLength(`${line}\n`, 'utf8')
    if (used + bytes > MAX_CARRYOVER_BYTES) { omitted += 1; continue }
    used += bytes
    lines.push(line)
  }
  const notice = omitted === 0 ? '' : `\n[${omitted} item(s) omitted from this carryover because of the context budget; call todo_read to load the complete list before replacing it.]`
  return `${header}\n${lines.join('\n')}${notice}`
}

/**
 * 压缩摘要可能没有逐项保留任务清单；此时从同一份 Pi `desktop.todos` 元数据补一条
 * 非模型可见（display:false）的 custom_message，避免模型在更新时遗漏已有任务。
 * 只在存在 compactionSummary 且尚未携带同一份清单时插入，避免重复。
 */
export function carryTodos(messages: Messages, todos: readonly CarryTodo[] | undefined): Messages {
  if (todos === undefined || todos.length === 0) return messages
  if (!messages.some(message => message.role === 'compactionSummary')) return messages
  const text = renderTodos(todos)
  if (messages.some(message => message.role === 'custom' && (message as { customType?: unknown }).customType === TODO_CARRYOVER_METADATA
    && (message as { content?: unknown }).content === text)) return messages
  const custom = {
    role: 'custom' as const,
    customType: TODO_CARRYOVER_METADATA,
    display: false,
    content: text,
    timestamp: 0,
  }
  const summary = messages.findIndex(message => message.role === 'compactionSummary')
  return [...messages.slice(0, summary + 1), custom, ...messages.slice(summary + 1)]
}
