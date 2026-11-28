import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { createSubagentService, ensureSubagentDirectory, removeSubagentDirectory, subagentDirectory, subagentDirectoryName } from '../src/subagents/index.ts'
import { createFakeModel, type FakeModelHandle } from './fake-provider.ts'

const roots: string[] = []
const models: FakeModelHandle[] = []
afterEach(() => {
  for (const model of models.splice(0)) model.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const readTool: ToolDefinition = {
  name: 'read_file',
  label: 'Read',
  description: 'Read a test file',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  async execute() {
    return { content: [{ type: 'text', text: 'tool result' }], details: {} }
  },
}

async function fixture(turns: Parameters<typeof createFakeModel>[0], maxConcurrentPerParent = 2) {
  const root = mkdtempSync(join(tmpdir(), 'subagents-core-'))
  roots.push(root)
  mkdirSync(join(root, 'agent'), { recursive: true })
  const model = await createFakeModel(turns)
  models.push(model)
  const service = createSubagentService({ maxConcurrentPerParent })
  return { root, model, service }
}

function spec(root: string, model: FakeModelHandle) {
  return {
    parentSessionId: 'parent-1',
    roleName: 'scout',
    systemPrompt: 'Read only.',
    workspaceRoot: root,
    cwd: root,
    agentDir: join(root, 'agent'),
    modelRuntime: model.runtime,
    model: model.model,
    tools: [readTool],
    toolNames: ['read_file'],
  }
}

it('creates a fresh child session, injects only the requested custom tool, and returns its report', async () => {
  const { root, model, service } = await fixture([{ text: 'child report', usage: { input: 3, output: 2, totalTokens: 5 } }])
  try {
    const child = await service.createChild(spec(root, model))
    expect(child.session.settingsManager.isProjectTrusted()).toBe(false)
    const outcome = await child.run('inspect the repository')
    expect(outcome.status).toBe('completed')
    expect(outcome.finalText).toBe('child report')
    expect(outcome.details.childSessionId).toBe(child.sessionId)
    expect(outcome.details.usage.input).toBe(3)
    expect(outcome.details.usage.output).toBe(2)
    expect(outcome.details.usage).toMatchObject({ measured: true, modelAttempts: 1, toolCalls: 0 })
    expect(JSON.stringify(model.requests[0])).toContain('read_file')
    expect(JSON.stringify(model.requests[0])).not.toContain('exec_command')
    expect(service.childrenOf('parent-1')).toHaveLength(1)
  } finally {
    await service.dispose()
  }
})

it('counts child tools separately from model turns, including failed tools', async () => {
  const { root, model, service } = await fixture([
    { toolCalls: [{ id: 'read', name: 'read_file', arguments: { path: 'x' } }, { id: 'bad', name: 'missing', arguments: {} }] },
    { text: 'report' },
  ])
  try {
    const child = await service.createChild(spec(root, model))
    const outcome = await child.run('inspect')
    expect(outcome.details.usage).toMatchObject({ turns: 2, toolCalls: 2, measured: false, modelAttempts: 2 })
  } finally { await service.dispose() }
})

it('does not label an empty assistant response as a completed child report', async () => {
  const { root, model, service } = await fixture([{ text: '' }])
  try {
    const child = await service.createChild(spec(root, model))
    const outcome = await child.run('produce a report')
    expect(outcome.status).toBe('error')
    expect(outcome.errorMessage).toContain('no report')
    expect(outcome.finalText).toBeUndefined()
  } finally { await service.dispose() }
})

it('queues a second child when the per-parent concurrency limit is one', async () => {
  let releaseFirst = () => {}
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
  const { root, model, service } = await fixture([{ text: 'first', waitBeforeFinish: firstGate }, { text: 'second' }], 1)
  try {
    const firstChild = await service.createChild(spec(root, model))
    const secondChild = await service.createChild(spec(root, model))
    const first = firstChild.run('one')
    await new Promise(resolve => setTimeout(resolve, 20))
    const statuses: string[] = []
    const second = secondChild.run('two', { onUpdate: details => statuses.push(details.status) })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(statuses[0]).toBe('queued')
    releaseFirst()
    expect((await first).status).toBe('completed')
    expect((await second).status).toBe('completed')
  } finally {
    await service.dispose()
  }
})

it('derives safe child directories from Host session IDs', () => {
  expect(subagentDirectoryName('../outside')).toMatch(/^[a-f0-9]{32}$/u)
  expect(subagentDirectory('C:/workspace/agent', '../outside')).toContain('delegation')
  expect(() => subagentDirectoryName('')).toThrow()
})

it('rejects a linked delegation root before creating or deleting a child directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'subagents-link-'))
  roots.push(root)
  const agent = join(root, 'agent')
  const outside = join(root, 'outside')
  mkdirSync(agent)
  mkdirSync(outside)
  try {
    symlinkSync(outside, join(agent, 'delegation'), process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    return
  }
  expect(() => ensureSubagentDirectory(root, agent, 'parent')).toThrow(/link|junction/iu)
  expect(() => removeSubagentDirectory(root, agent, 'parent')).toThrow(/link|junction/iu)
})

it('rejects a linked agent directory and leaves its target untouched on delete', () => {
  const root = mkdtempSync(join(tmpdir(), 'subagents-agent-link-'))
  roots.push(root)
  const outside = mkdtempSync(join(tmpdir(), 'subagents-outside-'))
  roots.push(outside)
  const agent = join(root, 'agent')
  try {
    symlinkSync(outside, agent, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    return
  }
  const victim = join(outside, 'delegation', subagentDirectoryName('parent'))
  mkdirSync(victim, { recursive: true })
  expect(() => ensureSubagentDirectory(root, agent, 'parent')).toThrow(/link|junction/iu)
  expect(() => removeSubagentDirectory(root, agent, 'parent')).toThrow(/link|junction/iu)
  expect(existsSync(victim)).toBe(true)
})

it('rejects a linked workspace state root before creating or deleting below it', () => {
  const root = mkdtempSync(join(tmpdir(), 'subagents-state-link-'))
  roots.push(root)
  const outside = mkdtempSync(join(tmpdir(), 'subagents-state-outside-'))
  roots.push(outside)
  const state = join(root, '.mcu-desktop')
  try {
    symlinkSync(outside, state, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    return
  }
  const agent = join(state, 'agent')
  expect(() => ensureSubagentDirectory(root, agent, 'parent')).toThrow(/link|junction/iu)
  expect(() => removeSubagentDirectory(root, agent, 'parent')).toThrow(/link|junction/iu)
})

it('rejects a linked external state root before creating or deleting below it', () => {
  const root = mkdtempSync(join(tmpdir(), 'subagents-external-state-link-'))
  roots.push(root)
  const outside = mkdtempSync(join(tmpdir(), 'subagents-external-state-outside-'))
  roots.push(outside)
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  const stateRoot = join(root, 'data', 'workspace-a')
  mkdirSync(join(root, 'data'))
  try {
    symlinkSync(outside, stateRoot, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    return
  }
  const agent = join(stateRoot, 'agent')
  expect(() => ensureSubagentDirectory(workspace, agent, 'parent')).toThrow(/link|junction/iu)
  expect(() => removeSubagentDirectory(workspace, agent, 'parent')).toThrow(/link|junction/iu)
})

it('hard-stops at the turn limit before issuing the ninth model request', async () => {
  const turns = Array.from({ length: 9 }, (_, index) => ({
    toolCalls: [{ id: `turn-${index}`, name: 'read_file', arguments: { path: 'x' } }],
  }))
  const { root, model, service } = await fixture(turns)
  try {
    const child = await service.createChild({ ...spec(root, model), maxTurns: 8 })
    const outcome = await child.run('keep using tools')
    expect(outcome.status).toBe('aborted')
    expect(outcome.details.abortReason).toBe('turn-limit')
    expect(model.requests).toHaveLength(8)
  } finally {
    await service.dispose()
  }
})

it('aborts a queued child before it starts when the caller signal is aborted', async () => {
  let releaseFirst = () => {}
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
  const { root, model, service } = await fixture([{ text: 'first', waitBeforeFinish: firstGate }, { text: 'second' }], 1)
  try {
    const first = await service.createChild(spec(root, model))
    const second = await service.createChild(spec(root, model))
    const firstRun = first.run('first')
    await new Promise(resolve => setTimeout(resolve, 20))
    const controller = new AbortController()
    const secondRun = second.run('second', { signal: controller.signal })
    controller.abort()
    expect((await secondRun).status).toBe('aborted')
    releaseFirst()
    expect((await firstRun).status).toBe('completed')
  } finally {
    await service.dispose()
  }
})

it('aborts a running child when the caller signal is aborted', async () => {
  const { root, model, service } = await fixture([{ text: 'working', waitForAbort: true }])
  try {
    const child = await service.createChild(spec(root, model))
    const controller = new AbortController()
    const running = child.run('wait forever', { signal: controller.signal })
    await new Promise(resolve => setTimeout(resolve, 30))
    controller.abort()
    const outcome = await running
    expect(outcome.status).toBe('aborted')
  } finally {
    await service.dispose()
  }
})

it('aborts a running child and converges its cleanup', async () => {
  const { root, model, service } = await fixture([{ text: 'working', waitForAbort: true }])
  try {
    const child = await service.createChild(spec(root, model))
    const running = child.run('wait forever')
    await new Promise(resolve => setTimeout(resolve, 30))
    await child.abort('user')
    const outcome = await running
    expect(outcome.status).toBe('aborted')
    expect(outcome.details.abortReason).toBe('user')
    await service.disposeChildrenOf('parent-1')
    expect(service.childrenOf('parent-1')).toHaveLength(0)
  } finally {
    await service.dispose()
  }
})

it('closes admission while a child is still being assembled', async () => {
  const { root, model, service } = await fixture([{ text: 'must not run' }])
  const creating = service.createChild(spec(root, model)).then(() => 'published', (error: Error) => error.message)
  await service.dispose()
  expect(await creating).toMatch(/closed|disposed/iu)
  expect(service.childrenOf('parent-1')).toHaveLength(0)
  expect(model.requests).toHaveLength(0)
})

it('parent disposal settles pending assembly and allows a later fresh parent lifetime', async () => {
  const { root, model, service } = await fixture([{ text: 'new lifetime' }])
  try {
    const creating = service.createChild(spec(root, model)).then(() => 'published', (error: Error) => error.message)
    await service.disposeChildrenOf('parent-1')
    expect(await creating).toMatch(/closed|disposed/iu)
    expect(service.childrenOf('parent-1')).toHaveLength(0)
    const fresh = await service.createChild(spec(root, model))
    expect((await fresh.run('fresh')).finalText).toBe('new lifetime')
  } finally { await service.dispose() }
})
