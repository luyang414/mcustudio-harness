import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { persistCodingSessions, readCodingSessionEntries } from '../src/coding-session-catalog.js'
import { SessionLifecycle, type SessionLifecycleDeps } from '../src/session/lifecycle.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(ready => { resolve = ready })
  return { promise, resolve }
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'session-lifecycle-'))
  roots.push(root)
  const entries = ['alpha', 'beta', 'gamma'].map(id => ({ id, name: id, blank: true }))
  persistCodingSessions(root, entries)
  const rows = () => readCodingSessionEntries(root)
  let active = 'alpha'
  const disposeSession = vi.fn<SessionLifecycleDeps['disposeSession']>(async () => {})
  const replaceSession = vi.fn<SessionLifecycleDeps['replaceSession']>(async (target, _options, close) => {
    await close()
    active = target.id
    return { ok: true }
  })
  const removeStoredSession = vi.fn((id: string) => persistCodingSessions(root, rows().filter(row => row.id !== id)))
  const delivering = vi.fn(() => false)
  const queuePending = vi.fn((_id: string) => false)
  const acquireFirstTurnGate = vi.fn(async () => () => {})
  const lifecycle = new SessionLifecycle({
    currentSession: () => active,
    session: id => rows().find(row => row.id === id),
    replacementFor: id => rows().find(row => row.id !== id)?.id,
    savedPresetProblem: () => undefined,
    switchBlockReason: () => undefined,
    settleFinalizing: () => undefined,
    disposed: () => false,
    acquireFirstTurnGate,
    hasHistory: () => false,
    keepCurrent: () => false,
    delivering,
    queuePending,
    replaceSession,
    disposeSession,
    removeStoredSession,
  })
  return { lifecycle, rows, replaceSession, removeStoredSession, disposeSession, delivering, queuePending, acquireFirstTurnGate, active: () => active }
}

it('rechecks the live queue after waiting for the first-turn gate', async () => {
  const f = fixture()
  const gate = deferred<() => void>()
  const release = vi.fn()
  f.acquireFirstTurnGate.mockReturnValueOnce(gate.promise)
  const switching = f.lifecycle.switchTo('beta')
  await vi.waitFor(() => expect(f.acquireFirstTurnGate).toHaveBeenCalledOnce())
  f.delivering.mockReturnValue(true)
  gate.resolve(release)
  expect(await switching).toMatchObject({ ok: false, code: 'agent-preset/busy' })
  expect(release).toHaveBeenCalledOnce()
  expect(f.replaceSession).not.toHaveBeenCalled()
  expect(f.active()).toBe('alpha')
})

it('allows switching away from a recovery receipt but blocks deleting the active session with that receipt', async () => {
  const f = fixture()
  f.queuePending.mockImplementation(id => id === 'alpha')
  expect(await f.lifecycle.remove('alpha')).toBe(false)
  expect(f.removeStoredSession).not.toHaveBeenCalled()
  expect(f.rows().map(row => row.id)).toContain('alpha')
  expect(await f.lifecycle.switchTo('beta')).toEqual({ ok: true })
})

it('keeps the source index on candidate failure and removes it only after the replacement is active', async () => {
  const f = fixture()
  f.replaceSession.mockResolvedValueOnce({ ok: false, code: 'agent-preset/unavailable', message: 'open failed' })
  expect(await f.lifecycle.remove('alpha')).toBe(false)
  expect(f.rows().map(row => row.id)).toContain('alpha')

  const closing = deferred<void>()
  f.disposeSession.mockReturnValueOnce(closing.promise)
  const removing = f.lifecycle.remove('alpha')
  await vi.waitFor(() => expect(f.disposeSession).toHaveBeenCalledOnce())
  expect(f.active()).toBe('alpha')
  expect(f.rows().map(row => row.id)).toContain('alpha')
  expect(f.removeStoredSession).not.toHaveBeenCalled()
  closing.resolve()
  expect(await removing).toBe(true)
  expect(f.active()).toBe('beta')
  expect(f.rows().map(row => row.id)).toEqual(['beta', 'gamma'])
})

it('serializes two rapid switches through completion of the first replacement', async () => {
  const f = fixture()
  const closing = deferred<void>()
  f.disposeSession.mockReturnValueOnce(closing.promise)
  const first = f.lifecycle.switchTo('beta')
  const second = f.lifecycle.switchTo('gamma')
  await vi.waitFor(() => expect(f.disposeSession).toHaveBeenCalledOnce())
  expect(f.replaceSession.mock.calls.map(([target]) => target.id)).toEqual(['beta'])
  closing.resolve()
  expect(await first).toEqual({ ok: true })
  expect(await second).toEqual({ ok: true })
  expect(f.replaceSession.mock.calls.map(([target]) => target.id)).toEqual(['beta', 'gamma'])
  expect(f.active()).toBe('gamma')
})

it('shares the in-flight close and allows a later session to close separately', async () => {
  const f = fixture()
  const closing = deferred<void>()
  let reentrant: Promise<void> | undefined
  f.disposeSession.mockImplementationOnce(() => {
    reentrant = f.lifecycle.close()
    return closing.promise
  })
  const first = f.lifecycle.close({ preserveAttachments: true })
  expect(reentrant).toBe(first)
  expect(f.lifecycle.close()).toBe(first)
  expect(f.disposeSession).toHaveBeenCalledExactlyOnceWith({ preserveAttachments: true })
  closing.resolve()
  await first
  await f.lifecycle.close()
  expect(f.disposeSession).toHaveBeenCalledTimes(2)
})
