import { describe, expect, it } from 'vitest'
import type { CodingMessageView, CodingView, DesktopView } from '@agent-desktop/desktop-protocol'
import { SessionJournal, sessionProjection } from '../src/adapters/desktop-client/projection'
import { createLiveCommandOutputSource } from '../src/adapters/desktop-client/live-command-output'

const user: CodingMessageView = { id: 'u1', sourceId: 'u1', turnId: 'u1', role: 'user', state: 'complete', timestamp: 1, blocks: [{ id: 'u1:0', type: 'text', text: 'read file' }] }
const draft = (text: string): CodingMessageView => ({ id: 'a1', turnId: 'u1', role: 'assistant', state: 'streaming', timestamp: 2, blocks: [{ id: 'a1:0', type: 'text', text }] })
const final: CodingMessageView = { ...draft('hello'), sourceId: 'pi-a1', state: 'complete', blocks: [
  { id: 'a1:0', type: 'text', text: 'hello' },
  { id: 'a1:1', type: 'tool-call', toolCallId: 'read-1', name: 'read_file', args: '{"path":"test.txt"}', status: 'completed', result: 'fixture contents' },
] }
const followUp: CodingMessageView = { ...draft('done'), id: 'a2', sourceId: 'pi-a2', state: 'complete', blocks: [{ id: 'a2:0', type: 'text', text: 'done' }] }

function coding(messages: readonly CodingMessageView[], active = false): CodingView {
  return { workspaceRoot: 'C:/work', workspaceId: 'ws', sessionId: 's', messages, permissionMode: 'read-only', toolCalls: [],
    ...(active ? { activeTurnId: 'turn', activeMessageTurnId: 'u1' } : {}),
  }
}

describe('DSH journal projection', () => {
  it('为原版会话用量胶囊累计真实计费桶，未知与全零用量不投影', () => {
    const first = { ...final, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 40, cacheWriteTokens: 0, totalTokens: 160 } }
    const second = { ...followUp, usage: { inputTokens: 30, outputTokens: 10, cacheReadTokens: 15, cacheWriteTokens: 5, totalTokens: 60 } }
    expect(sessionProjection(coding([user, first, second])).values).toMatchObject({
      tokenUsage: { uncachedInputTokens: 130, outputTokens: 30, cacheReadTokens: 55, cacheWriteTokens: 5 },
    })
    const zero = { ...followUp, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 } }
    expect(sessionProjection(coding([user, zero])).values).not.toHaveProperty('tokenUsage')
    expect(sessionProjection(coding([user, followUp])).values).not.toHaveProperty('tokenUsage')
  })

  it('保留真实模型路由与 token 计费桶，未知用量不伪造', () => {
    const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 40, cacheWriteTokens: 0, totalTokens: 160 }
    const complete = { ...followUp, provider: 'command-go', model: 'deepseek/deepseek-v4.1-flash', usage }
    const frame = new SessionJournal().update(coding([user, complete]))[0]
    if (frame?.type !== 'snapshot') throw new Error('missing snapshot')
    const assistant = frame.records.find(row => row.event.type === 'assistant/message')!.event.data
    expect(assistant).toMatchObject({ usage, message: { source: { provider: 'command-go', model: 'deepseek/deepseek-v4.1-flash' } } })
    const unknown = new SessionJournal().update(coding([user, followUp]))[0]
    if (unknown?.type !== 'snapshot') throw new Error('missing snapshot')
    expect(unknown.records.find(row => row.event.type === 'assistant/message')!.event.data).not.toHaveProperty('usage')
  })

  it('keeps live output transient, clears it on disconnect, and restores only the final result', () => {
    const block = { id: 'stream-view', type: 'tool-call' as const, toolCallId: 'stream-host', name: 'exec_command', args: '{"command":"node","args":["stream.mjs"]}', status: 'running' as const, commandOutput: { stdout: 'first\n', stderr: '', cwd: 'C:/work', timedOut: false } }
    const message: CodingMessageView = { ...final, blocks: [block] }
    const c = coding([user, message], true)
    const view: DesktopView = { viewRevision: 1, connection: 'connected', hostInstanceId: 'host-1', snapshot: {
      connected: true, session: { mode: 'coding', status: 'ready' }, runState: 'running', enforcement: { mode: 'workspace-write', level: 'acl', reasons: [] },
      transcript: [], pending: [], changedFiles: [], mcp: [], recovery: { orphanRuns: [], unknownExecutions: [] }, coding: c,
    } }
    const output = createLiveCommandOutputSource()
    output.accept(view)
    const first = output.getSnapshot('ws:s', 'stream-view')
    expect(first).toEqual({ output: 'first\n', cwd: 'C:/work' })
    expect(output.getSnapshot('other-session', 'stream-view')).toBeUndefined()
    expect(output.getSnapshot('ws:s', 'stream-host')).toBeUndefined()
    output.accept({ ...view, viewRevision: 2 })
    expect(output.getSnapshot('ws:s', 'stream-view')).toBe(first)
    output.accept({ ...view, connection: 'disconnected' })
    expect(output.getSnapshot('ws:s', 'stream-view')).toBeUndefined()
    const journal = new SessionJournal()
    const [opening] = journal.update(c)
    expect(opening?.type === 'snapshot' && opening.records.some(frame => frame.event.type === 'tool/result')).toBe(false)
    const next = { ...c, messages: [user, { ...message, blocks: [{ ...block, commandOutput: { ...block.commandOutput, stdout: 'first\nsecond\n' } }] }] }
    expect(journal.update(next)).toEqual([])
    const done = coding([user, { ...message, blocks: [{ ...block, status: 'completed', exitCode: 0, commandOutput: { ...block.commandOutput, stdout: 'first\nsecond\n' } }] }])
    const end = journal.update(done)
    expect(end.filter(frame => frame.type === 'event' && frame.event.type === 'tool/result')).toHaveLength(1)
    output.accept({ ...view, snapshot: { ...view.snapshot!, coding: done } })
    expect(output.getSnapshot('ws:s', 'stream-view')).toBeUndefined()
    expect(journal.update(done)).toEqual([])
  })

  it('never invents a successful exit for an unknown status and keeps execution errors generic', () => {
    const message: CodingMessageView = { ...final, blocks: [
      { id: 'unknown', type: 'tool-call', toolCallId: 'unknown-real', name: 'exec_command', args: '{"command":"node"}', status: 'failed', commandOutput: { stdout: '', stderr: 'process exited without a code', cwd: 'C:/work', timedOut: false } },
      { id: 'denied', type: 'tool-call', toolCallId: 'denied-real', name: 'exec_command', args: '{"command":"node"}', status: 'failed', result: 'approval denied' },
    ] }
    const [snapshot] = new SessionJournal().update(coding([user, message]))
    if (snapshot?.type !== 'snapshot') throw new Error('missing snapshot')
    const results = snapshot.records.filter(frame => frame.event.type === 'tool/result')
    expect(results[0]?.event.data).toMatchObject({ message: { isError: false, content: [{ text: 'process exited without a code\n[exit code: null]' }] } })
    expect(results[1]?.event.data).toMatchObject({ message: { isError: true, content: [{ text: 'approval denied' }] } })
  })
  it('feeds actual file contents and nonzero command results to the original Diff and terminal cards', () => {
    const fileDiffs = [{ path: 'test.txt', oldText: 'before\n', newText: 'after\n' }]
    const message: CodingMessageView = { ...final, blocks: [
      { id: 'edit', type: 'tool-call', toolCallId: 'edit-real', name: 'edit_file', args: '{"path":"test.txt","edits":[{"oldText":"before","newText":"after"}]}', status: 'completed', fileDiffs },
      { id: 'exec', type: 'tool-call', toolCallId: 'exec-real', name: 'exec_command', args: '{"command":"node","args":["--test","file with spaces.mjs"]}', status: 'failed', exitCode: 1, truncated: true, result: 'untrusted JSON', commandOutput: { stdout: 'actual stdout', stderr: 'actual stderr', cwd: 'C:/work', timedOut: false } },
    ] }
    const [snapshot] = new SessionJournal().update(coding([user, message]))
    if (snapshot?.type !== 'snapshot') throw new Error('missing snapshot')
    const events = snapshot.records.map(frame => frame.event)
    expect(events.find(event => event.type === 'tool/call')?.data).toMatchObject({ name: 'edit' })
    const results = events.filter(event => event.type === 'tool/result').map(event => event.data)
    expect(results[0]).toMatchObject({ meta: { diffs: fileDiffs }, message: { isError: false } })
    expect(results[1]).toMatchObject({ meta: { cwd: 'C:/work' }, message: { isError: false, content: [{ text: 'actual stdout\nactual stderr\n[输出已截断，可用 read_output 读取已保留内容；超出执行器上限的部分无法恢复]\n[exit code: 1]' }] } })
    const command = events.find(event => event.type === 'tool/call' && event.data['callId'] === 'exec')?.data
    expect(command).toMatchObject({ name: 'bash' })
    expect(JSON.parse(command?.['arguments'] as string)).toMatchObject({ command: 'node --test "file with spaces.mjs"', description: 'node --test "file with spaces.mjs"' })
  })
  it('sends only the appended text and retires the same attempt at durable settlement', () => {
    const journal = new SessionJournal()
    expect(journal.update(coding([user]))[0]).toMatchObject({ type: 'snapshot', assistantStream: { revision: 0 } })
    // An existing turn is closed before the next user message, so use a fresh
    // subscription for the new live attempt in this scenario.
    const live = new SessionJournal()
    live.update(coding([user], true))
    expect(live.update(coding([user, draft('hel')], true))).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'assistant-stream', frame: expect.objectContaining({ type: 'start', attemptId: 'a1' }) }),
      expect.objectContaining({ type: 'assistant-stream', frame: expect.objectContaining({ chunk: { type: 'text-delta', index: 0, text: 'hel' } }) }),
    ]))
    expect(live.update(coding([user, draft('hello')], true))).toEqual([
      expect.objectContaining({ type: 'assistant-stream', frame: expect.objectContaining({ chunk: { type: 'text-delta', index: 0, text: 'lo' } }) }),
    ])
    const finished = live.update(coding([user, final, followUp]))
    const first = finished.findIndex((frame) => frame.type === 'event' && frame.event.type === 'assistant/message')
    expect(finished[first + 1]).toMatchObject({ type: 'assistant-stream', frame: { type: 'end', attemptId: 'a1', outcome: { kind: 'committed', eventType: 'assistant/message' } } })
    expect(finished.flatMap(frame => frame.type === 'event' ? [frame.event.type] : [])).toEqual([
      'assistant/message', 'tool/call', 'tool/result', 'step/end', 'step/start', 'assistant/message', 'step/end', 'turn/end',
    ])
    expect(live.update(coding([user, final, followUp]))).toEqual([])
  })

  it('restores durable history without a second live attempt or a second tool result', () => {
    const [opening] = new SessionJournal().update(coding([user, final, followUp]))
    expect(opening?.type).toBe('snapshot')
    if (opening?.type !== 'snapshot') throw new Error('missing snapshot')
    expect(opening.records.map(({ event }) => event.seq)).toEqual(opening.records.map((_, index) => index))
    expect(opening.records.filter(({ event }) => event.type === 'tool/result')).toHaveLength(1)
    expect(opening.assistantStream).toEqual({ revision: 0 })
  })
})
