import { describe, expect, it, vi } from 'vitest'
import { createDecisionGate } from '../decision-gate'

function deferred() {
  let resolve!: (value: boolean) => void
  let reject!: (error: Error) => void
  const promise = new Promise<boolean>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('single in-flight decision (no double approval)', () => {
  it('does not dispatch a second decision while the first is waiting', async () => {
    const pending = deferred()
    const send = vi.fn(() => pending.promise)
    const gate = createDecisionGate({ canAnswer: () => true })
    expect(gate.submit(send)).toBe(true)
    expect(gate.submit(send)).toBe(false)
    expect(gate.isBusy()).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    pending.resolve(true)
    await vi.waitFor(() => expect(gate.isBusy()).toBe(true))
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('stays busy after an accepted decision and waits for Host convergence', async () => {
    const busy: boolean[] = []
    const gate = createDecisionGate({ canAnswer: () => true, onBusyChange: (value) => busy.push(value) })
    gate.submit(async () => true)
    await vi.waitFor(() => expect(gate.isBusy()).toBe(true))
    expect(busy).toEqual([true])
    expect(gate.submit(async () => true)).toBe(false)
  })

  it('re-arms after a rejected (expired/duplicate) decision', async () => {
    const changes: boolean[] = []
    const gate = createDecisionGate({ canAnswer: () => true, onBusyChange: (value) => changes.push(value) })
    expect(gate.submit(async () => false)).toBe(true)
    await vi.waitFor(() => expect(changes).toEqual([true, false]))
    expect(gate.submit(async () => true)).toBe(true)
  })

  it('re-arms after a transport error', async () => {
    const gate = createDecisionGate({ canAnswer: () => true })
    expect(gate.submit(async () => { throw new Error('host-exit') })).toBe(true)
    await vi.waitFor(() => expect(gate.isBusy()).toBe(false))
    expect(gate.submit(async () => true)).toBe(true)
  })

  it('never dispatches when answering is disabled', () => {
    const send = vi.fn(async () => true)
    const gate = createDecisionGate({ canAnswer: () => false })
    expect(gate.submit(send)).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('does not re-arm or dispatch after unmount', async () => {
    const gate = createDecisionGate({ canAnswer: () => true })
    gate.submit(async () => false)
    gate.dispose()
    await vi.waitFor(() => expect(gate.isBusy()).toBe(true))
    expect(gate.submit(async () => true)).toBe(false)
  })

  it('activate() supports a StrictMode remount while idle', () => {
    const gate = createDecisionGate({ canAnswer: () => true })
    gate.dispose()
    expect(gate.submit(async () => true)).toBe(false)
    gate.activate()
    expect(gate.submit(async () => true)).toBe(true)
  })
})
