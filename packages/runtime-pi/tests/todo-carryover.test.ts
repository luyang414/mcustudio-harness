import { expect, it } from 'vitest'
import { carryTodos, latestTodos, TODO_CARRYOVER_METADATA } from '../src/todo-carryover.ts'

const summary = [{ role: 'compactionSummary', summary: 's', tokensBefore: 1, timestamp: 7 }] as never
const todos = [
  { content: 'inspect', status: 'completed' as const },
  { content: 'edit source', status: 'in_progress' as const },
  { content: 'run tests', status: 'pending' as const },
]

it('压缩摘要后从 desktop.todos 补回任务清单', () => {
  const messages = carryTodos(summary, todos) as Array<{ role: string; customType?: string; display?: boolean; content?: string }>
  expect(messages).toHaveLength(2)
  expect(messages[1]).toMatchObject({ role: 'custom', customType: TODO_CARRYOVER_METADATA, display: false })
  expect(messages[1]!.content).toContain('[in_progress] edit source')
  expect(messages[1]!.content).toContain('[pending] run tests')
})

it('没有压缩摘要或没有清单时不注入', () => {
  expect(carryTodos([{ role: 'user', content: 'hi' }] as never, todos)).toHaveLength(1)
  expect(carryTodos(summary, undefined)).toHaveLength(1)
  expect(carryTodos(summary, [])).toHaveLength(1)
})

it('重复投影不重复注入同一份清单', () => {
  const once = carryTodos(summary, todos)
  const twice = carryTodos(once as never, todos)
  expect(twice).toBe(once)
})

it('超长清单按 8 KiB 预算截断并明确提示', () => {
  const long = Array.from({ length: 100 }, (_, index) => ({ content: `task-${index}-` + 'x'.repeat(400), status: 'pending' as const }))
  const messages = carryTodos(summary, long) as Array<{ content?: string }>
  const text = messages[1]!.content!
  expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(8 * 1024 + 200)
  expect(text).toContain('item(s) omitted')
})

it('latestTodos 取最后一条有效记录并跳过损坏记录', () => {
  expect(latestTodos([
    { todos: [{ content: 'old', status: 'pending' }] },
    { todos: [{ content: '', status: 'pending' }] },
    { todos: [{ content: 'new', status: 'completed' }] },
  ])).toEqual([{ content: 'new', status: 'completed' }])
  expect(latestTodos([{ todos: 'not-an-array' }])).toBeUndefined()
})
