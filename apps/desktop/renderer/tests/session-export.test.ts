import { expect, it, vi } from 'vitest'
import type { CodingView, DesktopView } from '@agent-desktop/desktop-protocol'
import { createDshTransport } from '../src/adapters/desktop-client/transport'

const coding: CodingView = { workspaceRoot: 'C:/a', workspaceId: 'w1', sessionId: 's1', permissionMode: 'read-only', messages: [], toolCalls: [] }
const initial: DesktopView = { viewRevision: 1, connection: 'connected', hostInstanceId: 'h1', snapshot: {
  connected: true, session: { status: 'ready', mode: 'coding' }, runState: 'idle', enforcement: { mode: 'read-only', level: 'denied', reasons: [] },
  transcript: [], pending: [], changedFiles: [], mcp: [], recovery: { orphanRuns: [], unknownExecutions: [] }, coding,
} }

it('原版导出 HEAD 先检查可用性，保存和 Markdown 仅委托当前作用域的本地固定动作', async () => {
  const sessionExport = vi.fn(async (input: { kind: string }) => input.kind === 'save' ? { cancelled: false } : { markdown: '# test\n' })
  const carrier = createDshTransport({ getView: async () => initial, onView: () => () => {}, codingAction: async () => ({ sessionId: 's1' }), sessionExport })
  try {
    await carrier.ready
    expect((await carrier.exportFetch('api/session.export?sessionId=w1%3As1&includeDescendants=true', { method: 'HEAD' })).status).toBe(200)
    expect(sessionExport).not.toHaveBeenCalled()
    expect(await carrier.saveExport('api/session.export?sessionId=w1%3As1')).toBe(true)
    expect(sessionExport).toHaveBeenLastCalledWith({ kind: 'save', context: { hostInstanceId: 'h1', workspaceId: 'w1', sessionId: 's1' } })
    const markdown = await carrier.exportFetch('api/session.markdown?sessionId=w1%3As1')
    expect(await markdown.text()).toBe('# test\n')
    expect((await carrier.exportFetch('https://other.example/api/session.markdown?sessionId=w1%3As1')).status).toBe(404)
    expect((await carrier.exportFetch('api/session.export?sessionId=w1%3As2', { method: 'HEAD' })).status).toBe(404)
    expect(sessionExport).toHaveBeenCalledTimes(2)
  } finally { carrier.dispose() }
})
