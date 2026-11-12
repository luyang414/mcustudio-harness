import { expect, it } from 'vitest'
import type { DesktopView } from '@agent-desktop/desktop-protocol'
import { createLiveContextPressure } from '../src/adapters/desktop-client/live-context-pressure'

it('shows only the active session reading and clears unknown or disconnected readings', () => {
  const source = createLiveContextPressure()
  const coding = { workspaceId: 'workspace', workspaceRoot: 'C:/work', sessionId: 'one', permissionMode: 'workspace-write', messages: [], toolCalls: [] } as const
  const push = (sessionId: string, tokens: number | null) => source.accept({
    viewRevision: 1, connection: 'connected', hostInstanceId: 'host', snapshot: {
      connected: true, runState: 'idle', session: { mode: 'coding', status: 'ready' },
      enforcement: { mode: 'workspace-write', level: 'acl-partial', reasons: [] },
      pending: [], changedFiles: [], mcp: [], transcript: [], recovery: { orphanRuns: [], unknownExecutions: [] },
      coding: { ...coding, sessionId, contextUsage: { tokens, contextWindow: 8192, percent: null } } },
  } satisfies DesktopView)
  push('one', 1040)
  expect(source.getSnapshot('workspace:one')).toEqual({ projectedTokens: 1040, contextWindow: 8192 })
  push('two', 0)
  expect(source.getSnapshot('workspace:one')).toBeUndefined()
  expect(source.getSnapshot('workspace:two')?.projectedTokens).toBe(0)
  push('two', null)
  expect(source.getSnapshot('workspace:two')).toBeUndefined()
  push('two', 420)
  source.accept({ connection: 'disconnected', viewRevision: 4 })
  expect(source.getSnapshot('workspace:two')).toBeUndefined()
})
