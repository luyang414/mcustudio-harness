import { expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSnapshot } from '@mcustudio/desktop-protocol'
import { TurnChangesStore } from '../src/turn-changes-store.js'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

function gitWorkspace() {
  const root = fixture.temp()
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root })
  git('init', '-q')
  git('config', 'core.autocrlf', 'false')
  writeFileSync(join(root, '.git', 'info', 'exclude'), '.mcu-desktop/\n')
  writeFileSync(join(root, 'firmware.c'), 'committed\n')
  git('add', 'firmware.c')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base')
  return root
}

it('reopens historical turn changes at the same journal sequence and compares the original dirty workspace', async () => {
  const root = gitWorkspace()
  writeFileSync(join(root, 'firmware.c'), 'dirty before the turn\n')
  let release!: () => void
  const waitBeforeFinish = new Promise<void>(resolve => { release = resolve })
  const service = await fixture.open(root, [
    { toolCalls: [{ name: 'write_file', id: 'write', arguments: { path: 'firmware.c', content: 'turn result\n' } }] },
    { toolCalls: [{ name: 'present', id: 'present-edit', arguments: { files: [{ path: 'firmware.c' }] } }] },
    { text: 'done', waitBeforeFinish },
    { text: 'second turn' },
  ])
  await service.start()
  const prompt = service.prompt('edit firmware.c')
  try {
    await vi.waitFor(() => {
      const calls = service.snapshot().coding?.toolCalls ?? []
      expect(calls.find(row => row.id === 'write')?.fileDiffs).toHaveLength(1)
      expect(calls.find(row => row.id === 'present-edit')?.status).toBe('completed')
    }, { timeout: 10_000 })
    writeFileSync(join(root, 'unrelated.txt'), 'concurrent user change\n')
    writeFileSync(join(root, 'firmware.c'), 'turn result\nmanual edit in the same file\n')
  } finally { release() }
  expect(await prompt).toBe(true)
  const live = service.snapshot().coding!.journal!.records
  const announced = live.find(row => row.event.type === 'workspace/changes')?.event
  const delivered = live.find(row => row.event.type === 'deliverables/presented')
  expect(announced).toBeDefined()
  expect(delivered?.event.data).toMatchObject({ turn: 1, files: [{ path: 'firmware.c' }] })
  const seq = announced!.seq
  expect(await service.turnChangesSummary!(seq)).toMatchObject({ turn: 1, total: 2 })
  const revert = await service.previewRevert()
  expect(revert.files.find(file => file.path === 'unrelated.txt')?.revertible).not.toBe(true)
  expect(revert.files.find(file => file.path === 'firmware.c')?.revertible).not.toBe(true)
  expect(await service.prompt('one more turn')).toBe(true)
  await service.dispose()

  writeFileSync(join(root, 'firmware.c'), 'edited after settlement\n')
  const reopened = await fixture.open(root)
  await reopened.start()
  const coding = reopened.snapshot().coding!
  const queryWorkspace = { workspaceId: coding.workspaceId, workspaceName: 'Test', workspaceRoot: root, stateRoot: join(root, '.mcu-desktop') }
  expect(coding.journal!.records.find(row => row.event.type === 'workspace/changes')?.event).toEqual(announced)
  const history = await reopened.codingQuery({ kind: 'history', limit: 200, context: {
    hostInstanceId: 'host', workspaceId: coding.workspaceId, sessionId: coding.sessionId,
  } }, [queryWorkspace])
  expect(history).toMatchObject({ kind: 'history', records: expect.arrayContaining([delivered, { type: 'event', event: announced }]) })
  expect(await reopened.turnChangesList!()).toMatchObject({ entries: [{ seq, summary: { turn: 1, total: 2 } }], hasUnavailable: false })
  expect(await reopened.turnChangesSummary!(seq)).toMatchObject({ turn: 1, files: [
    { path: 'firmware.c', added: 2, deleted: 1 }, { path: 'unrelated.txt', added: 1, deleted: 0 },
  ] })
  expect(await reopened.turnChangesDiff!(seq, 0)).toMatchObject({ kind: 'text', before: true, after: true,
    hunks: [{ lines: ['-dirty before the turn', '+turn result', '+manual edit in the same file'] }] })
  expect(await reopened.turnChangesDiff!(seq, 1)).toMatchObject({ kind: 'text', before: false, after: true,
    hunks: [{ lines: ['+concurrent user change'] }] })
  expect(await reopened.previewRevert()).toMatchObject({ allowed: false })
  // The second turn's branch contains the first turn's marker in Pi history.
  const child = await reopened.forkSession(coding.messages.filter(row => row.role === 'assistant').at(-1)!.sourceId!)
  expect(child).toBeTruthy()
  expect(await reopened.turnChangesList!()).toEqual({ entries: [], hasUnavailable: false, truncated: false })
  expect(await reopened.turnChangesSummary!(seq)).toBeUndefined()

  const other = await fixture.open(gitWorkspace())
  await other.start()
  expect(other.snapshot().coding?.sessionId).toBe(coding.sessionId)
  expect(await other.turnChangesSummary!(seq)).toBeUndefined()
})

it('retains the turn change marker and snapshot across manual Pi compaction and reopen', async () => {
  const root = gitWorkspace()
  const service = await fixture.open(root, [
    { toolCalls: [{ name: 'write_file', id: 'write-before-compact', arguments: { path: 'firmware.c', content: 'compacted source\n' } }] },
    { text: 'saved edit' },
    { text: 'recent reply' },
    { text: 'summary after compaction' },
  ], { contextWindow: 131_072 })
  await service.start()
  expect(await service.prompt('edit firmware. ' + 'old context '.repeat(8_000))).toBe(true)
  expect(await service.prompt('keep some context. ' + 'recent context '.repeat(8_000))).toBe(true)
  const event = service.snapshot().coding!.journal!.records.find(row => row.event.type === 'workspace/changes')!.event
  expect(await service.compactContext('Keep the file change')).toBe(true)
  expect(await service.turnChangesSummary!(event.seq)).toMatchObject({ turn: 1, total: 1 })
  await service.dispose()

  const reopened = await fixture.open(root)
  await reopened.start()
  expect(reopened.snapshot().coding!.journal!.records.find(row => row.event.type === 'workspace/changes')?.event).toEqual(event)
  expect(await reopened.turnChangesDiff!(event.seq, 0)).toMatchObject({
    kind: 'text', path: 'firmware.c', hunks: [{ lines: ['-committed', '+compacted source'] }],
  })
})

it('warns in the live session when the Pi marker fails without shifting journal sequences', async () => {
  const root = gitWorkspace()
  const service = await fixture.open(root, [
    { toolCalls: [{ name: 'write_file', id: 'write-with-no-marker', arguments: { path: 'firmware.c', content: 'edited\n' } }] },
    { text: 'saved source' },
  ])
  await service.start()
  const marker = vi.spyOn(TurnChangesStore.prototype, 'marker').mockImplementation(() => { throw new Error('injected marker failure') })
  try {
    expect(await service.prompt('edit firmware')).toBe(true)
  } finally { marker.mockRestore() }
  const live = service.snapshot().coding!
  expect(live.turnChangesMarkerFailed).toBeTruthy()
  expect(parseSnapshot(service.snapshot())).toMatchObject({ ok: true, value: { coding: { turnChangesMarkerFailed: live.turnChangesMarkerFailed } } })
  expect(live.journal!.records.some(row => row.event.type === 'workspace/changes')).toBe(false)
  const dir = join(root, '.mcu-desktop', 'turn-changes')
  expect(readdirSync(join(dir, readdirSync(dir)[0]!))).toEqual([])
  await service.dispose()

  const reopened = await fixture.open(root)
  await reopened.start()
  expect(reopened.snapshot().coding?.turnChangesMarkerFailed).toBeUndefined()
  expect(reopened.snapshot().coding?.journal?.records).toEqual(live.journal?.records)
})

it('reports missing and corrupt snapshots at their original sequences while keeping the session open', async () => {
  const root = gitWorkspace()
  const service = await fixture.open(root, [
    { toolCalls: [{ name: 'write_file', id: 'first', arguments: { path: 'firmware.c', content: 'first\n' } }] },
    { text: 'first' },
    { toolCalls: [{ name: 'write_file', id: 'second', arguments: { path: 'firmware.c', content: 'second\n' } }] },
    { text: 'second' },
  ])
  await service.start()
  await service.prompt('first change')
  await service.prompt('second change')
  const events = service.snapshot().coding!.journal!.records.filter(row => row.event.type === 'workspace/changes')
  expect(events).toHaveLength(2)
  const [first, second] = events.map(row => row.event.seq)
  await service.dispose()
  const changesDir = join(root, '.mcu-desktop', 'turn-changes')
  const ownerDir = join(changesDir, readdirSync(changesDir)[0]!)
  const snapshots = readdirSync(ownerDir).map(name => join(ownerDir, name))
  expect(snapshots).toHaveLength(2)
  // Overwrite one payload and remove the other. Both journal coordinates remain valid.
  writeFileSync(snapshots[0]!, '{')
  rmSync(snapshots[1]!)

  const reopened = await fixture.open(root)
  await reopened.start()
  expect(reopened.snapshot().session.status).toBe('ready')
  expect(reopened.snapshot().coding!.journal!.records.filter(row => row.event.type === 'workspace/changes')).toEqual(events)
  expect(await reopened.turnChangesList!()).toEqual({ entries: [], hasUnavailable: true, truncated: false })
  const statuses = await Promise.all([reopened.turnChangesSummary!(first!), reopened.turnChangesSummary!(second!)])
  expect(statuses).toEqual(expect.arrayContaining([
    { kind: 'unavailable', reason: 'snapshot-corrupt' }, { kind: 'unavailable', reason: 'snapshot-missing' },
  ]))
  expect(await reopened.turnChangesDiff!(first!, 0)).toEqual(statuses[0])
  expect(await reopened.turnChangesDiff!(second!, 0)).toEqual(statuses[1])
})

it('retains a completed legacy session when a new snapshot cannot be saved', async () => {
  const root = gitWorkspace()
  const oldHost = await fixture.open(root, [{ text: 'old answer' }])
  await oldHost.start()
  await oldHost.prompt('old question')
  const oldJournal = oldHost.snapshot().coding!.journal!.records
  await oldHost.dispose()
  writeFileSync(join(root, '.mcu-desktop', 'turn-changes'), 'injected file where the snapshot directory belongs')

  let release!: () => void
  const waitBeforeFinish = new Promise<void>(resolve => { release = resolve })
  const service = await fixture.open(root, [{ text: 'new answer', waitBeforeFinish }])
  await service.start()
  expect(service.snapshot().coding!.journal!.records).toEqual(oldJournal)
  const prompt = service.prompt('new question')
  try {
    await vi.waitFor(() => expect(service.snapshot().coding!.messages.at(-1)?.state).toBe('streaming'))
    writeFileSync(join(root, 'firmware.c'), 'concurrent user edit\n')
  } finally { release() }
  expect(await prompt).toBe(true)
  const announced = service.snapshot().coding!.journal!.records.find(row => row.event.type === 'workspace/changes')!.event
  expect(announced.data['turn']).toBe(2)
  expect(await service.turnChangesSummary!(announced.seq)).toEqual({ kind: 'unavailable', reason: 'write-failed' })
  expect(await service.previewRevert()).toMatchObject({ allowed: false })
  await service.dispose()

  const reopened = await fixture.open(root)
  await reopened.start()
  expect(reopened.snapshot().coding!.journal!.records).toEqual(expect.arrayContaining([...oldJournal]))
  expect(await reopened.turnChangesSummary!(announced.seq)).toEqual({ kind: 'unavailable', reason: 'write-failed' })
})

it('publishes durable Pi context sections in both the live journal and paged history without adding model steps', async () => {
  const root = fixture.temp()
  writeFileSync(join(root, 'AGENTS.md'), 'PROJECT_CONTEXT_MARKER')
  const service = await fixture.open(root, [{ text: 'first' }, { text: 'second' }], { projectResources: ['AGENTS.md'] })
  await service.start()
  await service.prompt('first question')
  await service.prompt('second question')
  const snapshot = service.snapshot()
  expect(parseSnapshot(snapshot).ok).toBe(true)
  const coding = snapshot.coding!
  const contexts = coding.journal!.records.filter(row => row.event.type === 'user/message' && (row.event.data['source'] as { kind: string }).kind !== 'user')
  expect(contexts.map(row => (row.event.data['source'] as { kind: string }).kind)).toEqual(expect.arrayContaining([
    'agent-instructions', 'runtime-context', 'skill-catalog', 'time-context',
  ]))
  expect(JSON.stringify(contexts)).toContain('PROJECT_CONTEXT_MARKER')
  expect(coding.journal!.records.filter(row => row.event.type === 'step/start')).toHaveLength(2)
  expect(coding.journal!.records.filter(row => row.event.type === 'turn/start')).toHaveLength(2)
  const durable = await service.codingQuery({ kind: 'history', limit: 200, context: {
    hostInstanceId: 'host', workspaceId: coding.workspaceId, sessionId: coding.sessionId,
  } }, [{ workspaceId: coding.workspaceId, workspaceName: 'Test workspace', workspaceRoot: root, stateRoot: join(root, '.mcu-desktop') }])
  expect(durable.kind).toBe('history')
  if (durable.kind !== 'history') throw new Error('missing durable journal')
  expect(coding.journal!.records).toEqual(durable.records)
})

it('reuses completed message and journal rows on successive Pi streaming updates', async () => {
  const service = await fixture.open(fixture.temp(), [
    { toolCalls: [{ id: 'list', name: 'list_files', arguments: { path: '.' } }] },
    { text: 'first answer', usage: { input: 3, output: 2, totalTokens: 5 } },
    { text: 'second answer', usage: { input: 7, output: 4, totalTokens: 11 } },
  ])
  await service.start()
  await service.prompt('first question')
  const streaming: Array<NonNullable<ReturnType<typeof service.snapshot>['coding']>> = []
  const unsubscribe = service.subscribe(snapshot => {
    if (snapshot.coding?.messages.at(-1)?.state === 'streaming') streaming.push(snapshot.coding)
  })
  try { await service.prompt('second question') } finally { unsubscribe() }
  expect(streaming.length).toBeGreaterThan(1)
  const first = streaming[0]!
  const firstToolResult = first.journal!.records.find(row => row.event.type === 'tool/result')
  expect(firstToolResult?.event.data['turn']).toBe(1)
  for (const next of streaming.slice(1)) {
    expect(next.messages[0]).toBe(first.messages[0])
    expect(next.journal!.records.find(row => row.event.type === 'tool/result')).toBe(firstToolResult)
  }
  const settled = service.snapshot().coding!
  expect(settled.journal!.usage).toMatchObject({ uncachedInputTokens: 10, outputTokens: 6 })
  expect(settled.journal!.records.filter(row => row.event.type === 'turn/end').map(row => row.event.data['turn'])).toEqual([1, 2])
  const durable = await service.codingQuery({ kind: 'history', context: {
    hostInstanceId: 'host', workspaceId: settled.workspaceId, sessionId: settled.sessionId,
  } }, [{ workspaceId: settled.workspaceId, workspaceName: 'Test workspace', workspaceRoot: settled.workspaceRoot, stateRoot: join(settled.workspaceRoot, '.mcu-desktop') }])
  expect(durable.kind).toBe('history')
  if (durable.kind !== 'history') throw new Error('missing durable journal')
  expect(settled.journal!.cursor).toBe(durable.throughSeq)
  expect(settled.journal!.records).toEqual(durable.records)
})
