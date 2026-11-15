import { expect, it } from 'vitest'
import { latestStoredTodos } from '../src/coding-messages.js'
import { codingFixture } from './coding-fixture.js'

const fixture = codingFixture()

it('latestStoredTodos 取最后一条有效持久化清单，忽略损坏记录', () => {
  expect(latestStoredTodos([
    { todos: [{ content: 'old', status: 'pending' }] },
    { todos: [{ content: '', status: 'pending' }] },
    { todos: [{ content: 'new', status: 'completed' }] },
  ])).toEqual([{ content: 'new', status: 'completed' }])
})

it('todo_write 的真实工具调用进入 Host 快照并从 Pi 历史恢复', async () => {
  const root = fixture.temp()
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'todo-1', name: 'todo_write', arguments: {
      todos: [
        { content: 'inspect', status: 'completed' },
        { content: 'edit source', status: 'in_progress' },
        { content: 'run tests', status: 'pending' },
      ],
    } }] },
    { text: 'continued' },
  ])
  await service.start()
  expect(service.snapshot().coding?.todos).toBeUndefined()
  await service.prompt('track this work')
  expect(service.snapshot().coding?.todos).toEqual([
    { content: 'inspect', status: 'completed' },
    { content: 'edit source', status: 'in_progress' },
    { content: 'run tests', status: 'pending' },
  ])
})

it('复用工具 ID 的失败调用不会覆盖已持久化清单', async () => {
  const root = fixture.temp()
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'dup', name: 'list_files', arguments: { path: '.' } }] },
    { toolCalls: [{ id: 'dup', name: 'todo_write', arguments: { todos: [{ content: 'denied', status: 'completed' }] } }] },
    { text: 'done' },
  ], { env: { MCU_SANDBOX_MODE: 'read-only' } })
  await service.start()
  await service.prompt('list first')
  await service.prompt('then try todo')
  // list_files 的成功结果不能借相同 ID 把被拒绝的 todo_write 当成成功。
  expect(service.snapshot().coding?.todos).toBeUndefined()
})

it('只读模式下被拒绝的 todo_write 不会显示为清单更新', async () => {
  const root = fixture.temp()
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'todo-denied', name: 'todo_write', arguments: { todos: [{ content: 'should not appear', status: 'completed' }] } }] },
    { text: 'done' },
  ], { env: { MCU_SANDBOX_MODE: 'read-only' } })
  await service.start()
  await service.prompt('try to track work in read-only mode')
  expect(service.snapshot().coding?.todos).toBeUndefined()
})
