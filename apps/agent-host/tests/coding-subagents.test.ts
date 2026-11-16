import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { subagentDirectory } from '@agent-desktop/runtime-pi'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

for (const action of ['abort', 'dispose'] as const) it(`settles a running child on parent ${action} without replaying it on reopen`, async () => {
  const root = fixture.temp()
  const requests: unknown[] = []
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'lifecycle-child', name: 'Agent', arguments: { subagent_type: 'scout', task: 'wait' } }] },
    { text: 'partial child output', waitForAbort: true },
    { text: 'new turn' },
  ], { env: { MCU_CODING_SUBAGENTS: '1' }, requests })
  await service.start()
  const otherId = await service.createSession('existing switch target')
  expect(await service.switchSession('test-session')).toBe(true)
  const running = service.prompt('delegate')
  await vi.waitFor(() => expect(requests).toHaveLength(2))
  // A running foreground turn owns the session; switching cannot strand its child.
  expect(otherId).toBeTruthy()
  expect(await service.switchSession(otherId!)).toBe(false)
  await service[action]()
  await running
  expect(requests).toHaveLength(2)
  if (action === 'abort') {
    const call = service.snapshot().coding!.messages.flatMap(message => message.blocks).find(block => block.type === 'tool-call')
    expect(call).toMatchObject({ status: 'cancelled' })
    await service.dispose()
  }
  const reopenedRequests: unknown[] = []
  const reopened = await fixture.open(root, [{ text: 'continued' }], {
    env: { MCU_CODING_SUBAGENTS: '1' }, requests: reopenedRequests,
  })
  await reopened.start()
  expect(reopenedRequests).toHaveLength(0)
  expect(await reopened.createSession('other')).toBeTruthy()
  expect(await reopened.switchSession('test-session')).toBe(true)
  expect(reopenedRequests).toHaveLength(0)
  expect(await reopened.prompt('continue without replay')).toBe(true)
  expect(reopenedRequests).toHaveLength(1)
})

it('runs a read-only Agent call through a real parent Pi session and returns the child report', async () => {
  const root = fixture.temp()
  const requests: unknown[] = []
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'delegate-1', name: 'Agent', arguments: { subagent_type: 'scout', task: 'inspect the workspace' } }] },
    { text: 'child report' },
    { text: 'parent done' },
  ], { env: { MCU_CODING_SUBAGENTS: '1' }, requests })
  await service.start()
  expect(await service.prompt('delegate this investigation')).toBe(true)
  const coding = service.snapshot().coding!
  const call = coding.messages.flatMap(message => message.blocks).find(block => block.type === 'tool-call' && block.name === 'Agent')
  expect(call).toBeDefined()
  if (call?.type !== 'tool-call') throw new Error('missing Agent call')
  expect(call.result).toContain('child report')
  expect(call.status).toBe('completed')
  expect(call.subagent).toMatchObject({ roleName: 'scout', status: 'completed' })
  expect(call.subagent?.childSessionId).toBeTruthy()
  expect(JSON.stringify(requests[1])).toContain('read_file')
  expect(JSON.stringify(requests[1])).not.toContain('exec_command')
  expect(coding.messages.at(-1)?.blocks.some(block => block.type === 'text' && block.text.includes('parent done'))).toBe(true)
})

it('keeps the Agent tool unavailable by default', async () => {
  const root = fixture.temp()
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'delegate-off', name: 'Agent', arguments: { subagent_type: 'scout', task: 'inspect' } }] },
    { text: 'parent continued' },
  ])
  await service.start()
  expect(await service.prompt('try a subagent')).toBe(true)
  const call = service.snapshot().coding!.messages.flatMap(message => message.blocks)
    .find(block => block.type === 'tool-call' && block.name === 'Agent')
  expect(call).toMatchObject({ status: 'failed' })
  if (call?.type !== 'tool-call') throw new Error('missing Agent call')
  expect(call.subagent).toBeUndefined()
})

it('publishes queued and running subagent states into the live journal', async () => {
  let releaseFirst = () => {}
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
  const root = fixture.temp()
  const service = await fixture.open(root, [
    { toolCalls: [
      { id: 'delegate-live-a', name: 'Agent', arguments: { subagent_type: 'scout', task: 'inspect a' } },
      { id: 'delegate-live-b', name: 'Agent', arguments: { subagent_type: 'scout', task: 'inspect b' } },
    ] },
    { text: 'child a', waitBeforeFinish: firstGate },
    { text: 'child b' },
    { text: 'parent done' },
  ], { env: { MCU_CODING_SUBAGENTS: '1', MCU_CODING_SUBAGENTS_MAX_CONCURRENT: '1' } })
  const states = new Set<string>()
  const unsubscribe = service.subscribe(view => {
    const records = view.coding?.journal?.records ?? []
    for (const row of records) {
      if (row.event.type !== 'tool/call' || row.event.data['name'] !== 'subagent') continue
      const subagent = row.event.data['subagent'] as { status?: unknown } | undefined
      if (typeof subagent?.status === 'string') states.add(subagent.status)
    }
  })
  try {
    await service.start()
    const running = service.prompt('delegate both')
    await new Promise(resolve => setTimeout(resolve, 40))
    releaseFirst()
    expect(await running).toBe(true)
    expect([...states]).toEqual(expect.arrayContaining(['queued', 'running']))
  } finally {
    unsubscribe()
  }
})

it('does not load project APPEND_SYSTEM.md into a child session', async () => {
  const root = fixture.temp()
  mkdirSync(join(root, '.pi'), { recursive: true })
  writeFileSync(join(root, '.pi', 'APPEND_SYSTEM.md'), 'PROJECT_APPEND_MUST_NOT_ENTER_CHILD')
  const requests: unknown[] = []
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'delegate-append', name: 'Agent', arguments: { subagent_type: 'scout', task: 'inspect' } }] },
    { text: 'child report' },
    { text: 'parent done' },
  ], { env: { MCU_CODING_SUBAGENTS: '1' }, requests })
  await service.start()
  expect(await service.prompt('delegate')).toBe(true)
  expect(JSON.stringify(requests[1])).not.toContain('PROJECT_APPEND_MUST_NOT_ENTER_CHILD')
})

it('keeps the per-turn quota across multiple model steps in one Host turn', async () => {
  const root = fixture.temp()
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'step-a', name: 'Agent', arguments: { subagent_type: 'scout', task: 'inspect a' } }] },
    { text: 'child a' },
    { toolCalls: [{ id: 'step-b', name: 'Agent', arguments: { subagent_type: 'scout', task: 'inspect b' } }] },
    { text: 'child b' },
    { toolCalls: [{ id: 'step-c', name: 'Agent', arguments: { subagent_type: 'scout', task: 'inspect c' } }] },
    { text: 'parent done' },
  ], { env: { MCU_CODING_SUBAGENTS: '1' } })
  await service.start()
  expect(await service.prompt('delegate across steps')).toBe(true)
  const calls = service.snapshot().coding!.messages.flatMap(message => message.blocks)
    .filter(block => block.type === 'tool-call' && block.name === 'Agent')
  expect(calls).toHaveLength(3)
  expect(calls.filter(call => call.type === 'tool-call' && call.status === 'completed')).toHaveLength(2)
  expect(calls.filter(call => call.type === 'tool-call' && call.status === 'failed')).toHaveLength(1)
})

it('rejects the third Agent call in one parent turn without creating a third child', async () => {
  const root = fixture.temp()
  const service = await fixture.open(root, [
    { toolCalls: [
      { id: 'delegate-a', name: 'Agent', arguments: { subagent_type: 'scout', task: 'inspect a' } },
      { id: 'delegate-b', name: 'Agent', arguments: { subagent_type: 'scout', task: 'inspect b' } },
      { id: 'delegate-c', name: 'Agent', arguments: { subagent_type: 'scout', task: 'inspect c' } },
    ] },
    { text: 'child a' },
    { text: 'child b' },
    { text: 'parent done' },
  ], { env: { MCU_CODING_SUBAGENTS: '1' } })
  await service.start()
  expect(await service.prompt('delegate three things')).toBe(true)
  const calls = service.snapshot().coding!.messages.flatMap(message => message.blocks)
    .filter(block => block.type === 'tool-call' && block.name === 'Agent')
  expect(calls).toHaveLength(3)
  expect(calls.filter(call => call.type === 'tool-call' && call.status === 'completed')).toHaveLength(2)
  expect(calls.filter(call => call.type === 'tool-call' && call.status === 'failed')).toHaveLength(1)
})

it('removes the child transcript with the parent session using the shared safe directory', async () => {
  const root = fixture.temp()
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'delegate-cleanup', name: 'Agent', arguments: { subagent_type: 'scout', task: 'inspect' } }] },
    { text: 'child report' },
    { text: 'parent done' },
  ], { env: { MCU_CODING_SUBAGENTS: '1' } })
  await service.start()
  expect(await service.prompt('delegate then cleanup')).toBe(true)
  const directory = subagentDirectory(join(root, '.mcu-desktop', 'agent'), 'test-session')
  expect(existsSync(directory)).toBe(true)
  expect(await service.createSession('second')).toBeTruthy()
  expect(await service.removeSession('test-session')).toBe(true)
  expect(existsSync(directory)).toBe(false)
})

it('surfaces a child error as a failed subagent card instead of a successful report', async () => {
  const root = fixture.temp()
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'delegate-error', name: 'Agent', arguments: { subagent_type: 'scout', task: 'inspect' } }] },
    { errorMessage: 'scout exploded' },
    { text: 'parent handled the error' },
  ], { env: { MCU_CODING_SUBAGENTS: '1' } })
  await service.start()
  expect(await service.prompt('delegate this investigation')).toBe(true)
  const call = service.snapshot().coding!.messages.flatMap(message => message.blocks)
    .find(block => block.type === 'tool-call' && block.name === 'Agent')
  expect(call?.type).toBe('tool-call')
  if (call?.type !== 'tool-call') throw new Error('missing Agent call')
  expect(call.status).toBe('failed')
  expect(call.subagent?.status).toBe('error')
})
