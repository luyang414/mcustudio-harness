import { expect, it, vi } from 'vitest'
import { restartHostWithLock, type RestartCandidate } from '../src/restart-host.js'

function candidate(ready = true): RestartCandidate & { dispose: ReturnType<typeof vi.fn> } {
  return {
    connected: ready,
    start: async () => undefined,
    dispose: vi.fn(async () => undefined),
    view: () => ({ snapshot: { session: ready ? { status: 'ready' } : { status: 'idle', reason: 'model-not-configured' } } }),
  }
}

it('重启持有忙锁并在启动完成后写回新 Host', async () => {
  const owner = candidate()
  const next = candidate()
  let busy = false
  let current: RestartCandidate = owner
  const adopt = vi.fn((value: RestartCandidate) => { current = value })
  const setBusy = vi.fn((value: boolean) => { busy = value })
  const result = await restartHostWithLock({
    owner, create: () => next, isBusy: () => busy, setBusy, current: () => current, workspace: () => 'A',
    activeTasks: async () => ({ tasks: [], known: true }), adopt, onView: () => undefined,
  })
  expect(result).toBe(true)
  expect(setBusy).toHaveBeenNthCalledWith(1, true)
  expect(setBusy).toHaveBeenLastCalledWith(false)
  expect(adopt).toHaveBeenCalledWith(next)
  expect(owner.dispose).toHaveBeenCalledOnce()
})

it('新 Host 启动期间工作区已切换时不写回旧 Host 的迟到结果', async () => {
  const owner = candidate()
  const next = candidate()
  let release!: () => void
  next.start = () => new Promise<void>(resolve => { release = resolve })
  let busy = false
  let current: RestartCandidate = owner
  let workspace = 'A'
  const adopt = vi.fn()
  const restarting = restartHostWithLock({
    owner, create: () => next, isBusy: () => busy, setBusy: value => { busy = value }, current: () => current,
    workspace: () => workspace, activeTasks: async () => ({ tasks: [], known: true }), adopt, onView: () => undefined,
  })
  await expect.poll(() => busy).toBe(true)
  // 替身模拟切换工作区完成，随后旧项目的重启结果才返回。
  current = candidate()
  workspace = 'B'
  release()
  expect(await restarting).toBe(false)
  expect(adopt).not.toHaveBeenCalled()
  expect(next.dispose).toHaveBeenCalledOnce()
  expect(busy).toBe(false)
})
