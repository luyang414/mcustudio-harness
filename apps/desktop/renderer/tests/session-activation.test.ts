import { expect, it, vi } from 'vitest'
import type { LiveView } from '../src/adapters/desktop-client/binding'
import { createSessionActivation } from '../src/adapters/desktop-client/sessions/activation'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

function sessionView(sessionId: string): LiveView {
  return {
    sessionId: `ws:${sessionId}`,
    view: { connection: 'connected', viewRevision: 1 },
    context: { hostInstanceId: 'host', workspaceId: 'ws', sessionId },
    coding: {
      workspaceId: 'ws', workspaceRoot: 'C:/ws', sessionId, permissionMode: 'read-only', toolCalls: [], messages: [],
      sessions: [{ id: 'first', name: 'First' }, { id: 'second', name: 'Second' }],
    },
  }
}

it('retains the newest pending activation in a workspace after an aborted invoke settles', async () => {
  let current = sessionView('initial')
  const firstInvoke = deferred()
  const secondInvoke = deferred()
  const firstSignal = new AbortController()
  const secondSignal = new AbortController()
  const switchSession = vi.fn(async ({ targetSessionId }: { targetSessionId: string }) => {
    await (targetSessionId === 'first' ? firstInvoke.promise : secondInvoke.promise)
    current = sessionView(targetSessionId)
    return { sessionId: targetSessionId }
  })
  const notify = vi.fn()
  const activation = createSessionActivation({
    current: () => current,
    opening: async () => current,
    getView: async () => current.view,
    acceptView: () => {},
    sessionState: async () => ({ archivedSessionIds: [] }),
    workspaceCatalog: vi.fn(),
    changeWorkspace: vi.fn(),
    switchSession,
    notify,
  })
  const preview = Promise.resolve(undefined)
  const first = activation.activate('ws:first', 'ws', firstSignal.signal, preview).catch((error: unknown) => error)
  try {
    await vi.waitFor(() => expect(switchSession).toHaveBeenCalledTimes(1))
    const second = activation.activate('ws:second', 'ws', secondSignal.signal, preview)
    firstSignal.abort()
    expect(switchSession).toHaveBeenCalledTimes(1)
    expect(activation.hasPending('ws')).toBe(true)
    firstInvoke.resolve()
    expect(await first).toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(switchSession).toHaveBeenCalledTimes(2))
    expect(activation.hasPending('ws')).toBe(true)
    expect(notify).not.toHaveBeenCalled()
    secondInvoke.resolve()
    await expect(second).resolves.toMatchObject({ sessionId: 'ws:second' })
    expect(activation.hasPending()).toBe(false)
    expect(notify).toHaveBeenCalledOnce()
  } finally {
    firstInvoke.resolve()
    secondInvoke.resolve()
  }
})
