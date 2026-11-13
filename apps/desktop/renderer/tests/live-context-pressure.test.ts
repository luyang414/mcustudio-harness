import { expect, it } from 'vitest'
import type { DesktopView } from '@agent-desktop/desktop-protocol'
import { createLiveContextPressure } from '../src/adapters/desktop-client/live-context-pressure'

it('shows only the active session reading and clears unknown or disconnected readings', () => {
  const source = createLiveContextPressure()
  const coding = { workspaceId: 'workspace', workspaceRoot: 'C:/work', sessionId: 'one', permissionMode: 'workspace-write',
    messages: [{ id: 'u', role: 'user', turnId: 'u', timestamp: 1, state: 'complete', blocks: [{ id: 'text', type: 'text', text: 'hello' }] }], toolCalls: [] } as const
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

it('空会话不显示上下文，收到消息后才展示当前会话的总量和估算明细', () => {
  const source = createLiveContextPressure()
  const breakdown = { systemTokens: 200, toolsTokens: 300, messageTokens: 500 }
  const view: DesktopView = { viewRevision: 1, connection: 'connected', hostInstanceId: 'host', snapshot: {
    connected: true, runState: 'idle', session: { mode: 'coding', status: 'ready' },
    enforcement: { mode: 'workspace-write', level: 'acl-partial', reasons: [] }, pending: [], changedFiles: [], mcp: [], transcript: [], recovery: { orphanRuns: [], unknownExecutions: [] },
    coding: { workspaceId: 'w', workspaceRoot: 'C:/work', sessionId: 's', permissionMode: 'workspace-write', messages: [], toolCalls: [],
      contextUsage: { tokens: 1000, contextWindow: 1_000_000, percent: 0, breakdown } },
  } }
  source.accept(view)
  expect(source.getSnapshot('w:s')).toBeUndefined()
  const withMessage: DesktopView = { ...view, snapshot: { ...view.snapshot!, coding: { ...view.snapshot!.coding!,
    messages: [{ id: 'u', role: 'user', turnId: 'u', timestamp: 1, state: 'complete', blocks: [{ id: 't', type: 'text', text: 'hello' }] }] } } }
  source.accept(withMessage)
  expect(source.getSnapshot('w:s')).toEqual({ projectedTokens: 1000, contextWindow: 1_000_000, breakdown })
  source.accept({ ...withMessage, snapshot: { ...withMessage.snapshot!, coding: { ...withMessage.snapshot!.coding!,
    contextUsage: { tokens: 1000, contextWindow: 1_000_000, percent: 0, breakdown: { ...breakdown, toolsTokens: 250, messageTokens: 550 } } } } })
  expect(source.getSnapshot('w:s')?.breakdown).toEqual({ systemTokens: 200, toolsTokens: 250, messageTokens: 550 })
})
