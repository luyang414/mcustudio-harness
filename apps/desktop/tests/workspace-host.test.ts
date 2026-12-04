import { expect, it, vi } from 'vitest'
import { createWorkspaceFocusResume, projectHostView, publishWorkspaceSwitch, startReplacementHost } from '../src/workspace-host.js'
import { ProjectWindowRegistry } from '../src/project-window-registry.js'

it.each(['b', undefined])('rechecks focus after the workspace lock is released (focused: %s)', async focusedAfterSwitch => {
  let busy = true
  let focused: string | undefined = 'a'
  const resume = vi.fn()
  const focus = createWorkspaceFocusResume(() => busy, id => id === focused, resume)
  focus.request('a')
  focused = 'b'
  focus.request('b')
  expect(resume).not.toHaveBeenCalled()

  focused = focusedAfterSwitch
  busy = false
  focus.onIdle()
  busy = true
  await Promise.resolve()
  expect(resume).not.toHaveBeenCalled()

  busy = false
  focus.onIdle()
  await Promise.resolve()
  if (focusedAfterSwitch === undefined) expect(resume).not.toHaveBeenCalled()
  else expect(resume).toHaveBeenCalledExactlyOnceWith('b')
  focus.onIdle()
  await Promise.resolve()
  expect(resume).toHaveBeenCalledTimes(focusedAfterSwitch === undefined ? 0 : 1)
})

it('routes an existing project to its own window and scopes both windows to their registered roots', () => {
  const windows = new ProjectWindowRegistry()
  const a = windows.openProject('project-a', 'a')
  const b = windows.openProject('project-b', 'b')
  const sourceView = { viewRevision: 1, connection: 'connected' as const, hostInstanceId: 'host-a' }
  const targetView = { viewRevision: 2, connection: 'connected' as const, hostInstanceId: 'host-b' }
  expect(projectHostView(sourceView, a.projectKey, windows.window('a')?.projectKey)).toEqual(sourceView)
  const publish = vi.fn(() => ['a', 'b'].map(id => projectHostView(targetView, b.projectKey, windows.window(id)?.projectKey)))
  const reassign = vi.fn()
  const reveal = vi.fn()
  expect(publishWorkspaceSwitch(windows, 'a', 'project-b', reassign, publish, reveal)).toBe(true)
  expect(publish).toHaveReturnedWith([{ viewRevision: 2, connection: 'starting' }, targetView])
  expect(reassign).not.toHaveBeenCalled()
  expect(reveal).toHaveBeenCalledExactlyOnceWith('b')
  expect(publish.mock.invocationCallOrder[0]).toBeLessThan(reveal.mock.invocationCallOrder[0]!)
  expect(windows.windowForProject('project-a')).toBe('a')
  expect(windows.windowForProject('project-b')).toBe('b')

  // The destination may have closed while its Host was starting.
  windows.detach('b')
  expect(publishWorkspaceSwitch(windows, 'a', 'project-b', () => windows.reassignProject('a', 'project-b'), publish, reveal)).toBe(false)
  expect(publish).toHaveLastReturnedWith([targetView, { viewRevision: 2, connection: 'starting' }])
  expect(reveal).toHaveBeenCalledOnce()
})

it('新 Host 握手后的 booting 快照不替换可见工作区', async () => {
  vi.useFakeTimers()
  try {
    const owner = { start: vi.fn(), dispose: vi.fn(async () => {}) }
    let status = 'booting'
    const candidate = { start: async () => {}, dispose: vi.fn(async () => {}), view: () => ({ snapshot: { session: { status } } }) }
    const replacing = startReplacementHost(owner, candidate)
    await vi.advanceTimersByTimeAsync(100)
    expect(owner.dispose).not.toHaveBeenCalled()
    status = 'ready'
    await vi.advanceTimersByTimeAsync(100)
    expect(await replacing).toBe(candidate)
    expect(owner.dispose).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})

it('keeps the current Host when the destination loses focus during startup', async () => {
  const owner = { start: vi.fn(), dispose: vi.fn(async () => {}) }
  const candidate = { start: vi.fn(async () => {}), dispose: vi.fn(async () => {}),
    view: () => ({ snapshot: { session: { status: 'ready' } } }) }
  await expect(startReplacementHost(owner, candidate, () => false)).rejects.toMatchObject({ reason: 'superseded' })
  expect(candidate.dispose).toHaveBeenCalledOnce()
  expect(owner.dispose).not.toHaveBeenCalled()
})

it('disposes the candidate when the previous Host cannot be released', async () => {
  const owner = { start: vi.fn(), dispose: vi.fn(async () => { throw new Error('retirement failed') }) }
  const candidate = { start: vi.fn(async () => {}), dispose: vi.fn(async () => {}) }
  await expect(startReplacementHost(owner, candidate)).rejects.toThrow('retirement failed')
  expect(candidate.dispose).toHaveBeenCalledOnce()
})

it('新工作区启动失败时清理候选 Host，原 Host 保持可用；成功才释放原 Host', async () => {
  const owner = { start: vi.fn(), dispose: vi.fn(async () => {}) }
  const failed = { start: vi.fn(async () => { throw new Error('handshake timeout') }), dispose: vi.fn(async () => {}) }
  await expect(startReplacementHost(owner, failed)).rejects.toThrow('handshake timeout')
  expect(failed.dispose).toHaveBeenCalledOnce()
  expect(owner.dispose).not.toHaveBeenCalled()
  let ready!: () => void
  const candidate = { start: () => new Promise<void>(resolve => { ready = resolve }), dispose: vi.fn(async () => {}) }
  const replacing = startReplacementHost(owner, candidate)
  expect(owner.dispose).not.toHaveBeenCalled()
  ready()
  expect(await replacing).toBe(candidate)
  expect(owner.dispose).toHaveBeenCalledOnce()
  expect(candidate.dispose).not.toHaveBeenCalled()
})

it('模型未配置的 idle 也是可切换状态：进入目标工作区后再修正配置', async () => {
  const owner = { start: vi.fn(), dispose: vi.fn(async () => {}) }
  const candidate = { start: vi.fn(async () => {}), dispose: vi.fn(async () => {}),
    view: () => ({ snapshot: { session: { status: 'idle', reason: 'model-credential-missing' } } }) }
  expect(await startReplacementHost(owner, candidate)).toBe(candidate)
  expect(owner.dispose).toHaveBeenCalledOnce()
  expect(candidate.dispose).not.toHaveBeenCalled()
})

it('retains the current project while the candidate has only published its initial idle snapshot', async () => {
  vi.useFakeTimers()
  try {
    const owner = { start: vi.fn(), dispose: vi.fn(async () => {}) }
    let status = 'idle'
    const candidate = { start: async () => {}, dispose: vi.fn(async () => {}), view: () => ({ snapshot: { session: { status } } }) }
    const replacing = startReplacementHost(owner, candidate)
    const observed = replacing.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(100)
    expect.soft(owner.dispose).not.toHaveBeenCalled()
    status = 'failed'
    await vi.advanceTimersByTimeAsync(100)
    expect(await observed).toEqual(new Error('Workspace session failed to start'))
    expect(candidate.dispose).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})

it.each([
  [{ status: 'failed', error: 'model initialization failed' }, /model initialization failed/u],
])('候选 Host 未就绪时保留当前 Host', async (session, error) => {
  const owner = { start: vi.fn(), dispose: vi.fn(async () => {}) }
  const candidate = { start: vi.fn(async () => {}), dispose: vi.fn(async () => {}), view: () => ({ snapshot: { session } }) }

  await expect(startReplacementHost(owner, candidate)).rejects.toThrow(error)

  expect(candidate.dispose).toHaveBeenCalledOnce()
  expect(owner.dispose).not.toHaveBeenCalled()
})

it('preserves the failed candidate reason for an unavailable saved Agent preset', async () => {
  const owner = { start: vi.fn(), dispose: vi.fn(async () => {}) }
  const session = { status: 'failed', reason: 'agent-preset-unavailable', error: 'Saved preset is unavailable.' }
  const candidate = { start: async () => {}, dispose: vi.fn(async () => {}), view: () => ({ snapshot: { session } }) }
  await expect(startReplacementHost(owner, candidate)).rejects.toMatchObject({ reason: session.reason, message: session.error })
  expect(owner.dispose).not.toHaveBeenCalled()
  expect(candidate.dispose).toHaveBeenCalledOnce()
})
