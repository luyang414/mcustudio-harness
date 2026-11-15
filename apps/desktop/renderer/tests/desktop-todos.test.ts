import { describe, expect, it } from 'vitest'
import { projectJournalMessages, type CodingMessageView, type CodingView } from '@agent-desktop/desktop-protocol'
import { sessionProjection } from '../src/adapters/desktop-client/projection'

const user: CodingMessageView = { id: 'u1', sourceId: 'u1', turnId: 'u1', role: 'user', state: 'complete', timestamp: 1,
  blocks: [{ id: 'u1:0', type: 'text', text: 'track the work' }] }

const todoMessage: CodingMessageView = { id: 'a1', sourceId: 'pi-a1', turnId: 'u1', role: 'assistant', state: 'complete', timestamp: 2,
  blocks: [{ id: 'a1:0', type: 'tool-call', toolCallId: 'todo-1', name: 'todo_write', status: 'completed',
    args: JSON.stringify({ todos: [{ content: 'inspect', status: 'completed' }, { content: 'edit', status: 'in_progress' }] }),
    result: '任务清单已更新：1/2 已完成，1 进行中，0 待处理。' }] }

const coding = (todos?: CodingView['todos']): CodingView => ({ workspaceRoot: 'C:/work', workspaceId: 'ws', sessionId: 's',
  messages: [], permissionMode: 'workspace-write', toolCalls: [], ...(todos === undefined ? {} : { todos }) })

describe('todo projection', () => {
  it('exposes the Host todo list through the DSH task panel projection', () => {
    const todos = [{ content: 'inspect', status: 'completed' as const }, { content: 'edit', status: 'in_progress' as const }]
    expect(sessionProjection(coding(todos)).values.todos).toEqual(todos)
    expect(sessionProjection(coding()).values.todos).toEqual([])
  })

  it('adds a durable todo/write record for the original todo row history', () => {
    const records = projectJournalMessages([user, todoMessage])
    const write = records.find(row => row.event.type === 'todo/write')
    expect(write?.event.data).toMatchObject({ todos: [
      { content: 'inspect', status: 'completed' },
      { content: 'edit', status: 'in_progress' },
    ] })
  })

  it('does not record malformed todo_write arguments as a durable write', () => {
    const malformed = { ...todoMessage, blocks: [{ ...todoMessage.blocks[0]!, args: '{"todos":[{"content":"","status":"pending"}]}' }] }
    expect(projectJournalMessages([user, malformed]).some(row => row.event.type === 'todo/write')).toBe(false)
  })

  it('does not record failed, cancelled or unexecuted todo_write calls as durable writes', () => {
    for (const status of ['failed', 'cancelled', 'queued', 'running'] as const) {
      const block = { ...todoMessage.blocks[0]!, status }
      const message = { ...todoMessage, blocks: [block] }
      expect(projectJournalMessages([user, message]).some(row => row.event.type === 'todo/write')).toBe(false)
    }
  })
})
