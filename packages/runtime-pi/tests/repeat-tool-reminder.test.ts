import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openHostSession, type HostSessionHandle, type ToolDefinition } from '../src/index.ts'
import { createFakeModel, type FakeModelHandle, type FakeTurn } from './fake-provider.ts'
import { descriptor, gate } from './helpers.ts'

const handles: HostSessionHandle[] = []
const models: FakeModelHandle[] = []
const roots: string[] = []
afterEach(() => {
  for (const handle of handles.splice(0)) handle.dispose()
  for (const model of models.splice(0)) model.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const call = (id: string, name = 'probe', args: Record<string, unknown> = { q: 1 }): FakeTurn => ({ toolCalls: [{ id, name, arguments: args }] })
async function open(turns: FakeTurn[], onExecute = () => {}, allowed = true) {
  const root = mkdtempSync(join(tmpdir(), 'repeat-reminder-')); roots.push(root)
  const agentDir = join(root, 'agent'); mkdirSync(agentDir)
  const model = await createFakeModel(turns, { contextWindow: 1_000_000 }); models.push(model)
  const tool = (name: string): ToolDefinition => ({ name, label: name, description: 'Read-only probe',
    parameters: { type: 'object', properties: { q: {} }, additionalProperties: true },
    async execute() { onExecute(); return { content: [{ type: 'text', text: 'ok' }], details: {} } },
  })
  const sessionFile = join(root, 'session.jsonl')
  const handle = await openHostSession({ cwd: root, agentDir, sessionFile, sessionId: 'repeat', runId: 'repeat',
    mode: 'coding', systemPrompt: 'Use the available tools.', modelRuntime: model.runtime, model: model.model,
    codingTools: () => [tool('probe'), tool('other')], codingToolAllowed: () => allowed,
    sink: { append() {} }, approval: gate(), descriptor: descriptor(),
  }); handles.push(handle)
  const notices = () => readFileSync(sessionFile, 'utf8').trim().split(/\r?\n/u).map(line => JSON.parse(line) as {
    type: string; customType?: string; content: string; display: boolean; details: { source: { kind: string }; toolName: string; count: number }
  }).filter(row => row.type === 'custom_message' && row.customType === 'coding-repeat-tool-reminder')
  return { handle, model, notices }
}

it('同参数对象键顺序不影响重复识别，3/5/8 次提示被持久化并进入下一请求', async () => {
  let executed = 0
  const { handle, model, notices } = await open([
    ...Array.from({ length: 8 }, (_, index) => call(`c${index}`, 'probe', index % 2 === 0
      ? { q: { a: 1, b: 2 }, secret: 'DO_NOT_COPY_ARGUMENTS' } : { secret: 'DO_NOT_COPY_ARGUMENTS', q: { b: 2, a: 1 } })),
    { text: 'done' },
  ], () => { executed++ })
  await handle.session.prompt('go')
  expect(executed).toBe(8)
  expect(notices().map(row => row.details.count)).toEqual([3, 5, 8])
  expect(notices().every(row => row.display === false && row.details.source.kind === 'repeat-tool-reminder')).toBe(true)
  expect(notices()[0]!.content).toContain('repeating the exact same tool call')
  expect(notices()[1]!.content).toContain('consecutive_calls: 5')
  expect(JSON.stringify(notices())).not.toContain('DO_NOT_COPY_ARGUMENTS')
  expect(JSON.stringify(model.requests[2])).not.toContain('repeating the exact same tool call')
  expect(JSON.stringify(model.requests[3])).toContain('repeating the exact same tool call')
  expect(JSON.stringify(model.requests[8])).toContain('consecutive_calls: 8')
})

it('不同工具或不同参数会重置连续计数', async () => {
  const { handle, notices } = await open([
    call('a'), call('b'), call('c', 'other'), call('d'), call('e'),
    call('f', 'probe', { q: 2 }), call('g', 'probe', { q: 2 }), call('h', 'probe', { q: 2 }), { text: 'done' },
  ])
  await handle.session.prompt('go')
  expect(notices().map(row => [row.details.toolName, row.details.count])).toEqual([['probe', 3]])
})

it('拒绝的调用也计数，提醒不放行工具', async () => {
  let executed = 0
  const { handle, model, notices } = await open([call('a'), call('b'), call('c'), { text: 'done' }], () => { executed++ }, false)
  await handle.session.prompt('go')
  expect(executed).toBe(0)
  expect(notices().map(row => row.details.count)).toEqual([3])
  expect(JSON.stringify(model.requests[3])).toContain('repeating the exact same tool call')
})

it('用户新消息重置计数，包含运行中的 steering', async () => {
  let executed = 0
  const { handle, notices } = await open([call('a'), call('b'), call('c'), call('d'), { text: 'done' }, call('e'), call('f'), { text: 'done again' }], () => {
    if (++executed === 2) handle.session.steer('Inspect the new result before continuing.')
  })
  await handle.session.prompt('go')
  await handle.session.prompt('new user objective')
  expect(executed).toBe(6)
  expect(notices()).toEqual([])
})

it('同一步的多个相同调用按模型顺序计数，提醒不覆盖其他边界条目', async () => {
  const { handle, model, notices } = await open([{ toolCalls: ['a', 'b', 'c'].map(id => ({ id, name: 'probe', arguments: { q: 1 } })) }, { text: 'done' }])
  await handle.session.prompt('go')
  expect(notices().map(row => row.details.count)).toEqual([3])
  expect(JSON.stringify(model.requests[1])).toContain('repeating the exact same tool call')
  expect(JSON.stringify(model.requests[1])).toContain('time_context')
})
