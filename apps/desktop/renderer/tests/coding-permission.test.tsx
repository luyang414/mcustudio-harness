import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { SnapshotV1 } from '@agent-desktop/desktop-protocol'
import { CodingApp } from '../src/components/coding/CodingApp'

it('兼容桌面顶部准确显示完全权限', () => {
  const snapshot: SnapshotV1 = { connected: true, runState: 'idle', session: { status: 'ready', mode: 'coding' },
    enforcement: { mode: 'danger-full-access', level: 'unrestricted', reasons: [] }, pending: [], changedFiles: [], mcp: [], transcript: [],
    recovery: { orphanRuns: [], unknownExecutions: [] }, coding: { workspaceRoot: 'C:/work', workspaceId: 'w', sessionId: 's',
      permissionMode: 'danger-full-access', messages: [], toolCalls: [] } }
  const html = renderToStaticMarkup(<CodingApp snapshot={snapshot} connected={true} instanceId="host" onDecide={async () => false} />)
  const header = html.match(/<header[\s\S]*?<\/header>/u)?.[0]
  expect(header).toContain('完全权限')
  expect(header).not.toContain('工作区写')
})
