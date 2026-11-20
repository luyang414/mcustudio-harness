import { afterEach, describe, expect, it, vi } from 'vitest'
import { watchParentProcess } from '../src/parent-watchdog.ts'

afterEach(() => {
  vi.useRealTimers()
})

describe('parent watchdog', () => {
  it('calls onGone once the parent process disappears', () => {
    vi.useFakeTimers()
    let alive = true
    const onGone = vi.fn()
    const watchdog = watchParentProcess({ parentPid: 4321, intervalMs: 100, alive: () => alive, onGone })
    vi.advanceTimersByTime(300)
    expect(onGone).not.toHaveBeenCalled()
    alive = false
    vi.advanceTimersByTime(100)
    expect(onGone).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1_000)
    expect(onGone).toHaveBeenCalledTimes(1)
    watchdog.stop()
  })

  it('treats an unknown parent as gone and stops after an explicit stop', () => {
    vi.useFakeTimers()
    const onGone = vi.fn()
    const unknown = watchParentProcess({ parentPid: 0, intervalMs: 50, onGone })
    vi.advanceTimersByTime(50)
    expect(onGone).toHaveBeenCalledTimes(1)
    unknown.stop()

    const stopped = vi.fn()
    const watchdog = watchParentProcess({ parentPid: 77, intervalMs: 50, alive: () => false, onGone: stopped })
    watchdog.stop()
    vi.advanceTimersByTime(500)
    expect(stopped).not.toHaveBeenCalled()
  })

  it('keeps the watchdog alive when liveness cannot be queried', () => {
    vi.useFakeTimers()
    const onGone = vi.fn()
    const watchdog = watchParentProcess({
      parentPid: 99,
      intervalMs: 50,
      alive: () => {
        const error = new Error('denied') as NodeJS.ErrnoException
        error.code = 'EPERM'
        throw error
      },
      onGone,
    })
    vi.advanceTimersByTime(200)
    expect(onGone).not.toHaveBeenCalled()
    watchdog.stop()
  })
})
