import { expect, it, vi } from 'vitest'
import { startReplacementHost } from '../src/workspace-host.js'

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
