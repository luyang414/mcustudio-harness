import { describe, expect, it, vi } from 'vitest'
import type { DesktopView } from '@agent-desktop/desktop-protocol'
import { bindDesktopView } from '../src/adapters/desktop-client/binding'

function delayedRead() {
  let push: ((view: DesktopView) => void) | undefined
  let resolve!: (view: DesktopView) => void
  let reject!: (error: unknown) => void
  const read = new Promise<DesktopView>((done, fail) => { resolve = done; reject = fail })
  const off = vi.fn()
  const api = {
    onView: vi.fn((listener: (view: DesktopView) => void) => { push = listener; return off }),
    getView: vi.fn(() => {
      expect(push).toBeDefined()
      return read
    }),
  }
  const sink = { accept: vi.fn(), reportError: vi.fn() }
  return { api, off, sink, resolve, reject, emit: (view: DesktopView) => push?.(view) }
}

const before = { viewRevision: 10, connection: 'connected', hostInstanceId: 'old' } as const
const disconnected = { viewRevision: 11, connection: 'disconnected', hostInstanceId: 'old' } as const
const after = { viewRevision: 12, connection: 'connected', hostInstanceId: 'new' } as const

describe('desktop view binding', () => {
  it('subscribes first and keeps a disconnect newer than the pending initial read', async () => {
    const harness = delayedRead()
    const binding = bindDesktopView(harness.api, harness.sink)
    harness.emit(disconnected)
    harness.resolve(before)
    await binding.ready
    expect(harness.sink.accept.mock.calls).toEqual([[disconnected]])
    harness.emit(after)
    expect(harness.sink.accept).toHaveBeenLastCalledWith(after)
    binding.dispose()
  })

  it('drops pushes and pending reads after disposal, and unsubscribes once', async () => {
    const harness = delayedRead()
    const binding = bindDesktopView(harness.api, harness.sink)
    binding.dispose()
    binding.dispose()
    harness.emit(disconnected)
    harness.resolve(after)
    await binding.ready
    expect(harness.off).toHaveBeenCalledTimes(1)
    expect(harness.sink.accept).not.toHaveBeenCalled()
    expect(harness.sink.reportError).not.toHaveBeenCalled()
  })

  it('reports a failed initial read when no view has arrived', async () => {
    const harness = delayedRead()
    const binding = bindDesktopView(harness.api, harness.sink)
    const error = new Error('bridge unavailable')
    harness.reject(error)
    await binding.ready
    expect(harness.sink.accept).not.toHaveBeenCalled()
    expect(harness.sink.reportError).toHaveBeenCalledWith(error)
    binding.dispose()
  })
})
