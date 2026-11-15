import { expect, it } from 'vitest'
import { ApprovalLedger } from '@agent-desktop/runtime-pi'
import { createCodingTools } from '../src/coding-tools.ts'

function tools(mode: 'read-only' | 'workspace-write' = 'workspace-write', planMode = false) {
  return createCodingTools({ workspaceRoot: process.cwd(), ledger: new ApprovalLedger(), mode, planMode })
}

it('todo_write 只在实施模式注册，只读和计划模式不暴露任务清单工具', () => {
  expect(tools().map(tool => tool.name)).toContain('todo_write')
  expect(tools('read-only').map(tool => tool.name)).not.toContain('todo_write')
  expect(tools('workspace-write', true).map(tool => tool.name)).not.toContain('todo_write')
})

it('todo_write 接受完整替换列表并返回真实计数', async () => {
  const written: unknown[] = []
  const tool = createCodingTools({ workspaceRoot: process.cwd(), ledger: new ApprovalLedger(),
    onTodos: todos => written.push(todos) }).find(candidate => candidate.name === 'todo_write')!
  const result = await tool.execute('todo-1', {
    todos: [
      { content: ' inspect ', status: 'completed' },
      { content: 'edit source', status: 'in_progress' },
      { content: 'run tests', status: 'pending' },
    ],
  }, undefined, undefined, {} as never)
  expect(result.details).toMatchObject({
    total: 3,
    completed: 1,
    inProgress: 1,
    pending: 1,
    todos: [
      { content: 'inspect', status: 'completed' },
      { content: 'edit source', status: 'in_progress' },
      { content: 'run tests', status: 'pending' },
    ],
  })
  expect(result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('1/3') })
  expect(written).toEqual([[
    { content: 'inspect', status: 'completed' },
    { content: 'edit source', status: 'in_progress' },
    { content: 'run tests', status: 'pending' },
  ]])
})

it('todo_write 拒绝空内容、重复内容、未知状态和超限列表', async () => {
  const tool = tools().find(candidate => candidate.name === 'todo_write')!
  const execute = (todos: unknown) => tool.execute('todo-1', { todos }, undefined, undefined, {} as never)
  await expect(execute([{ content: ' ', status: 'pending' }])).rejects.toThrow(/content/u)
  await expect(execute([{ content: 'same', status: 'pending' }, { content: ' same ', status: 'completed' }])).rejects.toThrow(/duplicate/u)
  await expect(execute([{ content: 'task', status: 'blocked' }])).rejects.toThrow(/status/u)
  await expect(execute([{ content: 'task', status: 'pending' }, ...Array.from({ length: 100 }, (_, index) => ({ content: `task-${index}`, status: 'pending' }))])).rejects.toThrow(/at most 100/u)
  await expect(execute('not a list')).rejects.toThrow(/array/u)
})

it('todo_read 返回完整清单，包括压缩后可能被省略的长清单', async () => {
  const long = Array.from({ length: 60 }, (_, index) => ({ content: `task-${index}`, status: index === 59 ? 'in_progress' as const : 'pending' as const }))
  const tool = createCodingTools({ workspaceRoot: process.cwd(), ledger: new ApprovalLedger(),
    readTodos: () => long }).find(candidate => candidate.name === 'todo_read')!
  const result = await tool.execute('todo-read', {}, undefined, undefined, {} as never)
  const details = result.details as { todos: unknown[]; total: number; inProgress: number }
  expect(details.total).toBe(60)
  expect(details.todos).toHaveLength(60)
  expect(details.inProgress).toBe(1)
  expect(result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('task-59') })
})

it('todo_read 在只读和计划模式仍可用，todo_write 仍不可用', () => {
  expect(tools('read-only').map(tool => tool.name)).toContain('todo_read')
  expect(tools('read-only').map(tool => tool.name)).not.toContain('todo_write')
  expect(tools('workspace-write', true).map(tool => tool.name)).toContain('todo_read')
  expect(tools('workspace-write', true).map(tool => tool.name)).not.toContain('todo_write')
})
