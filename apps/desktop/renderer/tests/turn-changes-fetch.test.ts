import { describe, expect, it, vi } from 'vitest'
import type { DesktopView } from '@agent-desktop/desktop-protocol'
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
    expect(summary).toHaveBeenCalledWith(7)

    const comparison = await fetchRoute('api/changes.diff?sessionId=w1%3As1&seq=7&index=2')
    expect(await comparison?.json()).toEqual({ kind: 'binary', path: 'a.bin', display: 'a.bin' })
    expect(diff).toHaveBeenCalledWith({ seq: 7, index: 2 })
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
})
