import { describe, expect, it, vi } from 'vitest'
import type { DesktopView } from '@mcustudio/desktop-protocol'
import { createTurnChangesFetch } from '../src/adapters/desktop-client/turn-changes-fetch'

const view = (sessionId = 's1'): DesktopView => ({
  viewRevision: 1,
  connection: 'connected',
  hostInstanceId: 'h1',
  snapshot: { coding: { workspaceId: 'w1', sessionId, workspaceRoot: '/workspace' } },
} as unknown as DesktopView)

function bridge() {
  const summary = vi.fn(async () => ({ turn: 0, cwd: '/workspace', files: [], total: 0, added: 0, deleted: 0 }))
  const diff = vi.fn(async () => ({ kind: 'binary' as const, path: 'a.bin', display: 'a.bin' }))
  return { bridge: { getView: async () => view(), codingTurnChangesSummary: summary, codingTurnChangesDiff: diff }, summary, diff }
}

describe('changed-files local fetch', () => {
  it('serves summary and comparison only for the active DSH session', async () => {
    const { bridge: local, summary, diff } = bridge()
    const fetchRoute = createTurnChangesFetch(local)
    const url = 'api/changes.summary?sessionId=w1%3As1&seq=7'
    const response = await fetchRoute(url)
    expect(response?.status).toBe(200)
    expect(await response?.json()).toEqual({ turn: 0, cwd: '/workspace', files: [], total: 0, added: 0, deleted: 0 })
    expect(summary).toHaveBeenCalledWith({ hostInstanceId: 'h1', workspaceId: 'w1', sessionId: 's1', seq: 7 })

    const comparison = await fetchRoute('api/changes.diff?sessionId=w1%3As1&seq=7&index=2')
    expect(await comparison?.json()).toEqual({ kind: 'binary', path: 'a.bin', display: 'a.bin' })
    expect(diff).toHaveBeenCalledWith({ hostInstanceId: 'h1', workspaceId: 'w1', sessionId: 's1', seq: 7, index: 2 })
  })

  it('does not intercept another session, malformed coordinates or unrelated URLs', async () => {
    const { bridge: local, summary } = bridge()
    const fetchRoute = createTurnChangesFetch(local)
    expect((await fetchRoute('api/changes.summary?sessionId=w1%3As2&seq=7'))?.status).toBe(404)
    expect((await fetchRoute('api/changes.summary?sessionId=w1%3As1&seq=x'))?.status).toBe(404)
    expect(await fetchRoute('api/session.export?sessionId=w1%3As1&seq=7')).toBeUndefined()
    expect(await fetchRoute('https://example.com/api/changes.summary?sessionId=w1%3As1&seq=7')).toBeUndefined()
    expect(summary).not.toHaveBeenCalled()
  })

  it('leaves POST and missing Host methods to the original transport', async () => {
    const { bridge: local } = bridge()
    const fetchRoute = createTurnChangesFetch(local)
    expect(await fetchRoute('api/changes.summary?sessionId=w1%3As1&seq=7', { method: 'POST' })).toBeUndefined()
    const missing = createTurnChangesFetch({ getView: async () => view() })
    expect((await missing('api/changes.summary?sessionId=w1%3As1&seq=7'))?.status).toBe(404)
  })

  it('returns concrete snapshot failure results for the active session only', async () => {
    const summary = { kind: 'unavailable', reason: 'snapshot-missing' } as const
    const diff = { kind: 'unavailable', reason: 'storage-limit' } as const
    const fetchRoute = createTurnChangesFetch({ getView: async () => view(),
      codingTurnChangesSummary: async () => summary, codingTurnChangesDiff: async () => diff })
    const cleared = await fetchRoute('api/changes.summary?sessionId=w1%3As1&seq=7')
    expect(cleared?.status).toBe(410)
    expect(await cleared?.json()).toEqual(summary)
    const truncated = await fetchRoute('api/changes.diff?sessionId=w1%3As1&seq=7&index=0')
    expect(truncated?.status).toBe(413)
    expect(await truncated?.json()).toEqual(diff)
    expect((await fetchRoute('api/changes.summary?sessionId=w1%3As2&seq=7'))?.status).toBe(404)
  })
  it('pins each request before the view switches and discards responses after a Host replacement', async () => {
    const scope = { hostInstanceId: 'h1', workspaceId: 'w1', sessionId: 's1' }
    const summary = { turn: 1, cwd: '/workspace-b', files: [], total: 0, added: 0, deleted: 0 }
    const diff = { kind: 'binary' as const, path: 'a.bin', display: 'a.bin' }
    const request = vi.fn(async (input: unknown) => {
      // Host dispatch sees s2 even though both renderer reads still report s1.
      const dispatchView = view('s2')
      if (typeof input === 'number' || !('hostInstanceId' in Object(input))) return summary
      const context = input as typeof scope
      return context.sessionId === dispatchView.snapshot?.coding?.sessionId ? summary : undefined
    })
    const route = createTurnChangesFetch({ getView: async () => view(), codingTurnChangesSummary: request })
    const url = 'api/changes.summary?sessionId=w1%3As1&seq=7'
    expect((await route(url))?.status).toBe(404)
    expect(request).toHaveBeenCalledWith({ ...scope, seq: 7 })

    const getView = vi.fn(async () => view()).mockResolvedValueOnce(view()).mockResolvedValueOnce({ ...view(), hostInstanceId: 'h2' })
    const replaced = createTurnChangesFetch({ getView, codingTurnChangesDiff: async () => diff })
    expect((await replaced('api/changes.diff?sessionId=w1%3As1&seq=7&index=0'))?.status).toBe(404)
  })

})
