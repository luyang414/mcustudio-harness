import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HostClient } from '../src/host-client.js'
import { LocalWorkspaces } from '../src/local-workspaces.js'
import { ProjectWindowRegistry } from '../src/project-window-registry.js'
import { registerWorkspaceIpc } from '../src/workspace/ipc.js'
import { WorkspaceRuntime } from '../src/workspace/runtime.js'
import { canonicalWorkspaceRoot, workspaceFiles } from '@agent-desktop/workspace-fs'

const rootSession = 'source-session'
const targetSessionId = 'target-session'
const workspaceOpen = 'desktop:dsh-open-workspace'
const files = 'desktop:workspace-files'
let temporary: string

beforeEach(() => { temporary = mkdtempSync(join(tmpdir(), 'workspace-ipc-')) })
afterEach(() => { rmSync(temporary, { recursive: true, force: true }) })

function deferred() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function fixture(existingTarget = false, read = workspaceFiles) {
  const source = join(temporary, 'source')
  const target = join(temporary, 'target')
  mkdirSync(source)
  mkdirSync(target)
  writeFileSync(join(source, 'note.md'), 'source\n')
  writeFileSync(join(target, 'note.md'), 'target\n')
  const workspaces = new LocalWorkspaces(join(temporary, 'workspaces.json'), source)
  const sourceId = workspaces.currentIdForPath(source)
  const targetId = workspaces.registerActive(target).workspaceId
  const windows = new ProjectWindowRegistry()
  windows.openProject(source, 'source-window')
  if (existingTarget) windows.openProject(target, 'target-window')

  const sourceCoding = { workspaceId: sourceId, sessionId: rootSession }
  const owner = {
    start: vi.fn(async () => {}), dispose: vi.fn(async () => {}), instanceId: 'old-host',
    snapshot: () => ({ coding: sourceCoding }), activeTasks: async () => [],
  } as unknown as HostClient
  const runtime = new WorkspaceRuntime(source, () => false, () => {})
  runtime.register(owner, { root: source, projectKey: canonicalWorkspaceRoot(source), workspaceId: sourceId, stateRoot: temporary })
  runtime.publish(owner)
  let boot = deferred()
  let starting = deferred()
  const dispose = vi.fn(async () => {})
  const candidate = {
    start: () => { starting.resolve(); return boot.promise }, dispose,
    view: () => ({ snapshot: { session: { status: 'ready' } } }),
    snapshot: () => ({ coding: { workspaceId: targetId, sessionId: targetSessionId } }),
  } as unknown as HostClient

  function event(windowId: string) {
    const frame = { send: vi.fn(), isDestroyed: () => false }
    return { frame, windowId, senderFrame: frame }
  }
  const sender = event('source-window')
  const destination = event('target-window')
  const catalog = vi.fn()
  const select = vi.fn()
  const focus = vi.fn()
  const publish = vi.fn()
  const handlers = new Map<string, Parameters<Electron.IpcMain['handle']>[1]>()
  registerWorkspaceIpc({ handle: (name, handler) => { handlers.set(name, handler) } }, {
    runtime, windows, workspaces: () => workspaces,
    acceptsOperations: () => true, configuringModel: () => false, canReadFiles: () => true,
    isFrame: () => true, windowId: event => (event as unknown as typeof sender).windowId,
    createdRoot: () => undefined, assertRootAllowed: () => {}, archived: () => false,
    hasSavedSession: () => true, activeTasks: async () => ({ tasks: [], known: true }),
    assertNoPendingBuildSwitch: async () => {}, waitForHostExits: async () => {},
    createHost: () => {
      runtime.register(candidate, { root: target, projectKey: canonicalWorkspaceRoot(target), workspaceId: targetId, stateRoot: temporary })
      return candidate
    },
    lastSessionInWindow: () => undefined, rememberProjectRoot: () => {},
    moveWindow: (id, root) => { windows.reassignProject(id, root) },
    pushView: publish, selectSession: select, focusWindow: focus, pushCatalog: catalog, read,
  })
  const invoke = (channel: string, payload: unknown, caller = sender) =>
    Promise.resolve(handlers.get(channel)!(caller as unknown as Electron.IpcMainInvokeEvent, payload))
  const open = () => invoke(workspaceOpen, { context: { ...sourceCoding, hostInstanceId: owner.instanceId }, workspaceId: targetId, targetSessionId })
  return {
    runtime, owner, source, target, candidate, boot, starting: starting.promise, dispose, sender, destination, select, focus, publish, windows,
    open,
    retry: () => {
      boot = deferred()
      starting = deferred()
      return { opening: open(), boot, starting: starting.promise }
    },
    read: (caller = sender, id = targetId) => invoke(files, { scope: { workspaceId: id, sessionId: targetSessionId }, kind: 'read', path: 'note.md', offset: 1, limit: 1 }, caller),
    sourceId,
  }
}

it('grants the target only to the initiating frame while keeping the source visible until commit', async () => {
  const f = fixture()
  const opening = f.open()
  await f.starting
  expect(f.runtime.current()).toEqual({ client: f.owner, root: f.source })
  expect(f.publish).not.toHaveBeenCalled()
  await expect(f.read()).resolves.toMatchObject({ text: 'target' })
  await expect(f.read(f.sender, f.sourceId)).resolves.toMatchObject({ text: 'source' })
  await expect(f.read({ ...f.sender, senderFrame: { ...f.sender.frame } })).resolves.toBeUndefined()
  await expect(f.read({ ...f.sender, windowId: 'other-window' })).resolves.toBeUndefined()
  f.boot.resolve()
  await expect(opening).resolves.toMatchObject({ path: f.target })
  expect(f.runtime.current()).toEqual({ client: f.candidate, root: f.target })
  expect(f.windows.projectRootForWindow('source-window')).toBe(f.target)
  expect(f.sender.frame.send).toHaveBeenCalledTimes(2)
  expect(f.sender.frame.send).toHaveBeenLastCalledWith('desktop:dsh-workspace-file-transition', undefined)
})

it('routes to an existing target window without granting the sender target file access', async () => {
  const f = fixture(true)
  const opening = f.open()
  await f.starting
  await expect(f.read()).resolves.toBeUndefined()
  await expect(f.read(f.destination)).resolves.toMatchObject({ text: 'target' })
  f.boot.resolve()
  await expect(opening).resolves.toMatchObject({ openedInOtherWindow: true })
  expect(f.sender.frame.send).not.toHaveBeenCalled()
  expect(f.windows.projectRootForWindow('source-window')).toBe(f.source)
  expect(f.select).toHaveBeenCalledTimes(2)
  expect(f.focus).toHaveBeenCalledExactlyOnceWith('target-window')
})

it('reports an overlapping session selection as busy while the candidate Host is starting', async () => {
  const f = fixture()
  const opening = f.open()
  try {
    await f.starting
    await expect(f.open()).resolves.toMatchObject({ error: { code: 'workspace/busy' } })
    expect(f.runtime.client).toBe(f.owner)
  } finally {
    f.boot.resolve()
    await opening
  }
})

it('delivers an in-flight target file when that transition commits to the same window', async () => {
  const disk = deferred()
  const reading = vi.fn(async (...args: Parameters<typeof workspaceFiles>) => { await disk.promise; return workspaceFiles(...args) })
  const f = fixture(false, reading)
  const opening = f.open()
  await f.starting
  const result = f.read()
  expect(reading).toHaveBeenCalledOnce()
  f.boot.resolve()
  await expect(opening).resolves.toMatchObject({ path: f.target })
  disk.resolve()
  await expect(result).resolves.toMatchObject({ text: 'target' })
})

it('revokes a failed transition even when a retry has already committed the same project', async () => {
  const disk = deferred()
  const reading = vi.fn(async (...args: Parameters<typeof workspaceFiles>) => { await disk.promise; return workspaceFiles(...args) })
  const f = fixture(false, reading)
  const opening = f.open()
  await f.starting
  const result = f.read()
  expect(reading).toHaveBeenCalledOnce()
  f.boot.reject(new Error('startup failed'))
  await expect(opening).rejects.toThrow('startup failed')
  expect(f.dispose).toHaveBeenCalledOnce()
  expect(f.owner.dispose).not.toHaveBeenCalled()
  expect(f.runtime.current()).toEqual({ client: f.owner, root: f.source })
  expect(f.runtime.busy).toBe(false)
  const retry = f.retry()
  await retry.starting
  retry.boot.resolve()
  await expect(retry.opening).resolves.toMatchObject({ path: f.target })
  disk.resolve()
  await expect(result).resolves.toBeUndefined()
  await expect(f.read()).resolves.toMatchObject({ text: 'target' })
})

it('disposes a superseded candidate when the initiating frame is replaced', async () => {
  const f = fixture()
  const opening = f.open()
  await f.starting
  f.sender.senderFrame = { ...f.sender.frame }
  f.boot.resolve()
  await expect(opening).rejects.toMatchObject({ reason: 'superseded' })
  expect(f.dispose).toHaveBeenCalledOnce()
  expect(f.owner.dispose).not.toHaveBeenCalled()
  expect(f.publish).not.toHaveBeenCalled()
  await expect(f.read()).resolves.toBeUndefined()
})
