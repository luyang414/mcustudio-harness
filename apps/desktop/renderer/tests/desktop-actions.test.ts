import { describe, expect, it, vi } from 'vitest'
import type { CodingAction, CodingAttachmentResult, CodingView, DesktopView, WorkspaceFileResult } from '@agent-desktop/desktop-protocol'
import { createDshTransport } from '../src/adapters/desktop-client/transport'

const coding: CodingView = { workspaceId: 'ws-a', workspaceRoot: 'C:/a', sessionId: 'same-session', permissionMode: 'read-only', toolCalls: [], messages: [] }
const session = 'ws-a:same-session'
const approval = { id: 'approval-1', proposalId: 'approval-1', runId: 'run-1', toolCallId: 'exec-1', toolName: 'exec_command', diff: '', diffHash: 'hash', paths: [], command: 'node', args: ['--test'], executable: 'C:/node.exe', cwd: 'C:/a', external: null, expiresAt: '2099-01-01T00:00:00Z', requestedAt: '2026-01-01T00:00:00Z' }
function view(c: CodingView, revision = 1): DesktopView {
  return { viewRevision: revision, connection: 'connected', hostInstanceId: 'host', snapshot: {
    connected: true, session: { mode: 'coding', status: 'ready' }, runState: 'idle', enforcement: { mode: 'read-only', level: 'denied', reasons: [] },
    transcript: [], pending: [], changedFiles: [], mcp: [], recovery: { orphanRuns: [], unknownExecutions: [] }, coding: c,
  } }
}

describe('DSH transport actions', () => {
  it('重载空白会话可携带已记录的标准模式，不接受其他 Agent 配置', async () => {
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action })
    try {
      const create = (agentPreset: string) => carrier.rpc.call('/api', 'session/create', { args: { workspaceId: coding.workspaceId, sessionId: session, agentPreset } })
      expect(await create('local-coding')).toMatchObject({ ok: true, value: { sessionId: session } })
      expect(await create('cordis')).toMatchObject({ ok: false })
      expect(action).not.toHaveBeenCalled()
    } finally { carrier.dispose() }
  })
  it('反馈保留原版二层结果和 CAS 冲突，拒绝外部会话', async () => {
    const item = { messageId: 'assistant', rating: 'positive' as const, version: 'v1', createdAt: 1, updatedAt: 1 }
    const action = vi.fn(async (input: CodingAction) => ({ sessionId: coding.sessionId, feedback: input.kind === 'feedback' && input.request.kind === 'list' ? { items: [item] } : { item, conflict: true } }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action })
    try {
      expect(await carrier.rpc.call('/api', 'messageFeedback/list', { args: { sessionId: session } })).toMatchObject({ ok: true, value: { ok: true, value: { items: [item] } } })
      expect(await carrier.rpc.call('/api', 'messageFeedback/put', { args: { sessionId: session, messageId: 'assistant', rating: 'positive', ifVersion: null } })).toMatchObject({ ok: true, value: { ok: false, error: { code: 'version-conflict', current: item } } })
      expect(await carrier.rpc.call('/api', 'messageFeedback/put', { args: { sessionId: 'foreign', messageId: 'assistant', rating: 'positive', ifVersion: null } })).toMatchObject({ ok: false })
      expect(action).toHaveBeenCalledTimes(2)
    } finally { carrier.dispose() }
  })
  it('模型目录保留原版 Default 推理菜单，只允许 Host 提供的模型和等级', async () => {
    const model = { configured: true, providerId: 'command-go', modelId: 'deepseek/deepseek-v4.1-flash', reasoningEfforts: [] }
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => view({ ...coding, model }), onView: () => () => {}, codingAction: action })
    try {
      expect(await carrier.rpc.call('/api', 'session/modelCatalog', {})).toMatchObject({ ok: true, value: { groups: [{ models: [{ reasoning: { efforts: [] } }] }] } })
      expect(await carrier.rpc.call('/api', 'session/selectModel', { args: { sessionId: session, provider: model.providerId, model: model.modelId } })).toMatchObject({ ok: true })
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'selectModel', providerId: model.providerId, modelId: model.modelId }))
      expect(await carrier.rpc.call('/api', 'session/selectModel', { args: { sessionId: session, provider: model.providerId, model: model.modelId, reasoningEffort: 'invented' } })).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('projects title and permissions after metadata-only changes and rejects foreign mutations', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const current = { ...coding, permissionOptions: ['read-only', 'workspace-write'] as const, sessions: [{ id: coding.sessionId, name: '当前会话' }] }
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => view(current), onView: listener => { push = listener; return () => {} }, codingAction: action })
    const stop = new AbortController()
    try {
      const stream = carrier.rpc.open('/api', 'session/control', {}, stop.signal)
      expect((await stream.next()).value).toMatchObject({ type: 'baseline' })
      const next = stream.next()
      push?.(view({ ...current, permissionMode: 'workspace-write', sessions: [{ id: coding.sessionId, name: '新的标题' }] }, 9))
      expect((await next).value).toMatchObject({ type: 'projection', sessionId: session, seq: 9,
        changes: expect.arrayContaining([{ key: 'title', val: '新的标题' }, { key: 'permissions', val: expect.objectContaining({ currentValue: 'workspace-write' }) }]) })
      expect(await carrier.rpc.call('/api', 'permissionPresets/catalog', {})).toMatchObject({ ok: true, value: { options: [{ value: 'read-only' }, { value: 'workspace-write' }] } })
      expect(await carrier.rpc.call('/api', 'session/rename', { args: { sessionId: 'foreign', title: 'bad' } })).toMatchObject({ ok: false })
      expect(await carrier.rpc.call('/api', 'commands/execute', { args: { agentId: 'foreign', line: '/permission workspace-write', submittedAttachments: [] } })).toMatchObject({ ok: false })
      expect(action).not.toHaveBeenCalled()
      expect(await carrier.rpc.call('/api', 'session/rename', { args: { sessionId: session, title: '  用户标题  ' } })).toMatchObject({ ok: true, value: { title: '用户标题' } })
      expect(action).toHaveBeenCalledWith({ kind: 'renameSession', context: { hostInstanceId: 'host', workspaceId: coding.workspaceId, sessionId: coding.sessionId }, name: '用户标题' })
      expect(await carrier.rpc.call('/api', 'commands/execute', { args: { agentId: session, line: '/permission read-only', submittedAttachments: [] } })).toMatchObject({ ok: true })
      expect(action).toHaveBeenCalledWith({ kind: 'setPermissionMode', context: { hostInstanceId: 'host', workspaceId: coding.workspaceId, sessionId: coding.sessionId }, mode: 'read-only' })
    } finally { stop.abort(); carrier.dispose() }
  })

  it('keeps every registered workspace and its persisted session rows across Host switches', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const updatedAt = Date.UTC(2026, 10, 12, 9)
    const summaries = [{ id: 'desktop-session', name: 'A history', blank: false, createdAt: updatedAt - 1000, updatedAt }]
    const first = { ...coding, sessionId: 'desktop-session', sessions: summaries }
    const second = { ...first, workspaceId: 'ws-b', workspaceRoot: 'C:/b', sessions: [{ ...summaries[0]!, name: 'B history' }] }
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: second.sessionId }))
    const carrier = createDshTransport({ getView: async () => view(first), onView: listener => { push = listener; return () => {} },
      codingAction: action, listWorkspaces: async () => [
        { workspaceId: first.workspaceId, path: first.workspaceRoot, title: 'a', sessions: first.sessions },
        { workspaceId: second.workspaceId, path: second.workspaceRoot, title: 'b', sessions: second.sessions },
      ], openWorkspace: async () => {
        push?.({ ...view(second, 2), hostInstanceId: 'host-b' })
        return { workspaceId: second.workspaceId }
      } })
    const stop = new AbortController()
    try {
      const list = () => carrier.rpc.call('/api', 'session/list', {})
      const expected = { ok: true, value: { items: [
        { sessionId: 'ws-a:desktop-session', updatedAt, blank: true },
        { sessionId: 'ws-b:desktop-session', updatedAt, blank: false },
      ] } }
      expect(await list()).toMatchObject(expected)
      expect(await carrier.rpc.call('/api', 'session/projections', { args: { sessionId: 'ws-b:desktop-session' } }))
        .toMatchObject({ ok: true, value: { kind: 'sequenced', asOfSeq: -1, values: { title: 'B history' } } })
      const baseline = async () => (await carrier.rpc.open('/api', 'workspace/follow', {}, stop.signal).next()).value
      expect(await baseline()).toMatchObject({ value: { items: [
        { workspaceId: 'ws-a', sessionIds: ['ws-a:desktop-session'] },
        { workspaceId: 'ws-b', sessionIds: ['ws-b:desktop-session'] },
      ] } })
      await carrier.rpc.call('/api', 'workspace/create', { args: { path: second.workspaceRoot } })
      expected.value.items[0]!.blank = false
      expected.value.items[1]!.blank = true
      expect(await list()).toMatchObject(expected)
      expect(await baseline()).toMatchObject({ value: { items: [
        { workspaceId: 'ws-a', sessionIds: ['ws-a:desktop-session'] },
        { workspaceId: 'ws-b', sessionIds: ['ws-b:desktop-session'] },
      ] } })
    } finally { stop.abort(); carrier.dispose() }
  })

  it('separates the default session of two workspaces and rejects requests from the previous one', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const first = { ...coding, sessionId: 'desktop-session' }
    const second = { ...first, workspaceId: 'ws-b', workspaceRoot: 'C:/b' }
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: second.sessionId }))
    const carrier = createDshTransport({ getView: async () => view(first), onView: listener => { push = listener; return () => {} },
      codingAction: action, openWorkspace: async () => {
        push?.({ ...view(second, 2), hostInstanceId: 'host-b' })
        return { workspaceId: second.workspaceId }
      } })
    try {
      const list = async () => await carrier.rpc.call('/api', 'session/list', {}) as { value: { items: { sessionId: string }[] } }
      const before = (await list()).value.items[0]!.sessionId
      const opened = await carrier.rpc.call('/api', 'workspace/create', { args: { path: second.workspaceRoot } })
      const after = (await list()).value.items[0]!.sessionId
      expect(after).not.toBe(before)
      expect(opened).toMatchObject({ ok: true, value: { workspace: { workspaceId: second.workspaceId, sessionIds: [after] } } })
      const create = (sessionId: string) => carrier.rpc.call('/api', 'session/create', { args: { workspaceId: second.workspaceId, sessionId } })
      expect(await create(before)).toMatchObject({ ok: false })
      expect(await create(after)).toMatchObject({ ok: true, value: { sessionId: after } })
      expect(await carrier.rpc.call('/api', 'session/prompt', { args: { sessionId: before, requestId: 'stale', mode: 'queue', content: [{ type: 'text', text: 'must not reach B' }] } })).toMatchObject({ ok: false })
      expect(action).not.toHaveBeenCalled()
    } finally { carrier.dispose() }
  })

  it('activates another registered workspace before following one of its saved sessions', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const second = { ...coding, workspaceId: 'ws-b', workspaceRoot: 'C:/b', sessionId: 'desktop-session',
      sessions: [{ id: 'desktop-session', name: 'B current' }, { id: 'saved', name: 'B saved' }] }
    const open = vi.fn(async () => {
      push?.({ ...view(second, 2), hostInstanceId: 'host-b' })
      return { workspaceId: second.workspaceId }
    })
    const action = vi.fn(async (input: CodingAction) => {
      if (input.kind !== 'switchSession') throw new Error('no mutation should be requested')
      push?.({ ...view({ ...second, sessionId: input.targetSessionId }, 3), hostInstanceId: 'host-b' })
      return { sessionId: input.targetSessionId }
    })
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} },
      codingAction: action, openWorkspace: open,
      listWorkspaces: async () => [{ workspaceId: second.workspaceId, path: second.workspaceRoot, title: 'b', sessions: second.sessions }] })
    const stop = new AbortController()
    const follow = (sessionId: string, activate = true) => carrier.rpc.open('/api', 'session/follow', { args: { address: { kind: 'session', sessionId }, activate } }, stop.signal)
    try {
      await expect(follow('ws-b:unknown').next()).rejects.toThrow()
      await expect(follow('ws-b:saved', false).next()).rejects.toThrow()
      expect(open).not.toHaveBeenCalled()
      const frame = (await follow('ws-b:saved').next()).value
      expect(frame).toMatchObject({ type: 'snapshot', header: { id: 'ws-b:saved', cwd: second.workspaceRoot } })
      expect(open).toHaveBeenCalledExactlyOnceWith({ context: { hostInstanceId: 'host', workspaceId: coding.workspaceId, sessionId: coding.sessionId }, workspaceId: second.workspaceId })
      expect(action).toHaveBeenCalledExactlyOnceWith({ kind: 'switchSession', context: { hostInstanceId: 'host-b', workspaceId: second.workspaceId, sessionId: second.sessionId }, targetSessionId: 'saved' })
    } finally { stop.abort(); carrier.dispose() }
  })

  it('serves the original reference lookup and drops results from an inactive workspace', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let complete!: (result: WorkspaceFileResult) => void
    const read = vi.fn(() => new Promise<WorkspaceFileResult>(resolve => { complete = resolve }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} },
      codingAction: async () => ({ sessionId: coding.sessionId }), workspaceFiles: read })
    try {
      await carrier.ready
      const list = (agentId: string) => carrier.rpc.call('/api', 'fileReferences/list', { args: { agentId, query: 'src/' } })
      expect(await list('inactive')).toMatchObject({ ok: false })
      expect(read).not.toHaveBeenCalled()
      const items = [{ path: 'src/test.ts', kind: 'file' }] as const
      const first = list(session)
      await vi.waitFor(() => expect(read).toHaveBeenCalledWith({ kind: 'references', path: 'src/', context: { hostInstanceId: 'host', workspaceId: 'ws-a', sessionId: coding.sessionId } }))
      complete({ kind: 'references', items })
      expect(await first).toEqual({ ok: true, value: items })
      const second = list(session)
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
      push?.(view({ ...coding, workspaceId: 'other' }, 2))
      complete({ kind: 'references', items })
      expect(await second).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('reactivates a named member blank rather than rejecting the original DSH create request', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const sessions = [{ id: coding.sessionId, name: 'current' }, { id: 'saved-blank', name: 'saved blank' }]
    const action = vi.fn(async (input: CodingAction) => {
      if (input.kind !== 'switchSession') throw new Error('must reuse the saved blank')
      push?.(view({ ...coding, sessions, sessionId: input.targetSessionId }, 2))
      return { sessionId: input.targetSessionId }
    })
    const carrier = createDshTransport({ getView: async () => view({ ...coding, sessions }), onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      const create = (sessionId: string) => carrier.rpc.call('/api', 'session/create', { args: { workspaceId: coding.workspaceId, sessionId } })
      expect(await create('ws-a:unknown')).toMatchObject({ ok: false })
      expect(action).not.toHaveBeenCalled()
      expect(await create('ws-a:saved-blank')).toMatchObject({ ok: true, value: { sessionId: 'ws-a:saved-blank' } })
      expect(action).toHaveBeenCalledExactlyOnceWith({ kind: 'switchSession', context: { hostInstanceId: 'host', workspaceId: coding.workspaceId, sessionId: coding.sessionId }, targetSessionId: 'saved-blank' })
    } finally { carrier.dispose() }
  })

  it('offers the original slash command and only compacts the active idle session', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', 'commands/list', { args: { agentId: session } })).toMatchObject({ ok: true, value: [{ name: 'compact' }, { name: 'permission' }] })
      const execute = (sessionId: string, attachments: readonly unknown[] = []) => carrier.rpc.call('/api', 'commands/execute', { args: { agentId: sessionId, line: '/compact', submittedAttachments: attachments } })
      expect(await execute('inactive')).toMatchObject({ ok: false })
      expect(await execute(session, [{}])).toMatchObject({ ok: false })
      push?.(view({ ...coding, activeTurnId: 'active' }, 2))
      expect(await execute(session)).toMatchObject({ ok: false })
      expect(action).not.toHaveBeenCalled()
      push?.(view(coding, 3))
      expect(await execute(session)).toMatchObject({ ok: true, value: { result: { kind: 'success' } } })
      expect(action).toHaveBeenCalledExactlyOnceWith({ kind: 'compact', context: { hostInstanceId: 'host', workspaceId: coding.workspaceId, sessionId: coding.sessionId } })
    } finally { carrier.dispose() }
  })

  it.each(['turn', 'session', 'workspace', 'host', 'withdrawn', 'disconnect', 'stream', 'generation'])('rejects an unanswered approval after %s changes', async change => {
    let push: ((next: DesktopView) => void) | undefined
    const writable: CodingView = { ...coding, permissionMode: 'workspace-write', activeTurnId: 'turn-1' }
    const initial = view(writable)
    const pending: DesktopView = { ...initial, snapshot: { ...initial.snapshot!, pending: [approval] } }
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => pending, onView: listener => { push = listener; return () => {} }, codingAction: action })
    const cancel = new AbortController()
    try {
      await carrier.ready
      const events = carrier.rpc.open('/api', '$events', {}, cancel.signal)
      const ready = (await events.next()).value as { clientId: string }
      const request = (await events.next()).value as { eventId: string }
      if (change === 'stream') cancel.abort()
      else if (change === 'generation') await carrier.rpc.open('/api', '$events', {}, cancel.signal).next()
      else {
        const next = view({ ...writable, ...(change === 'turn' ? { activeTurnId: 'turn-2' } : {}), ...(change === 'session' ? { sessionId: 'new' } : {}), ...(change === 'workspace' ? { workspaceId: 'new' } : {}) }, 2)
        push?.({ ...next, ...(change === 'host' ? { hostInstanceId: 'other' } : {}), ...(change === 'disconnect' ? { connection: 'disconnected' } : {}),
          snapshot: { ...next.snapshot!, pending: change === 'withdrawn' ? [] : [approval] } })
      }
      expect(await carrier.rpc.call('/api', '$events/result', { args: { clientId: ready.clientId, eventId: request.eventId, outcome: { kind: 'result', value: 'allowed-once' } } })).toMatchObject({ ok: false })
      expect(action).not.toHaveBeenCalled()
    } finally { cancel.abort(); carrier.dispose() }
  })

  it('uses the original approval waterfall once and rejects stale answers', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const writable: CodingView = { ...coding, permissionMode: 'workspace-write', activeTurnId: 'turn-1' }
    const pending = approval
    const base = view(writable)
    const initial: DesktopView = { ...base, snapshot: { ...base.snapshot!, pending: [pending] } }
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => initial, onView: listener => { push = listener; return () => {} }, codingAction: action })
    const cancel = new AbortController()
    try {
      await carrier.ready
      const events = carrier.rpc.open('/api', '$events', {}, cancel.signal)
      const ready = (await events.next()).value as { clientId: string }
      const request = (await events.next()).value as { type: string; eventId: string; agentId: string; request: unknown }
      expect(request).toMatchObject({ type: 'waterfall', agentId: session, event: 'approval/request', request: { toolName: 'bash', reason: expect.stringContaining('C:/node.exe') } })
      const answer = () => carrier.rpc.call('/api', '$events/result', { args: { clientId: ready.clientId, eventId: request.eventId, outcome: { kind: 'result', value: 'allowed-once' } } })
      expect(await answer()).toMatchObject({ ok: true })
      expect(action).toHaveBeenCalledExactlyOnceWith({ kind: 'decide', context: { hostInstanceId: 'host', workspaceId: 'ws-a', sessionId: coding.sessionId }, turnId: 'turn-1', runId: 'run-1', approvalId: pending.id, decision: 'approved' })
      expect(await answer()).toMatchObject({ ok: false })
      push?.(view({ ...writable, activeTurnId: 'turn-2' }, 2))
      expect(await answer()).toMatchObject({ ok: false })
      expect(action).toHaveBeenCalledOnce()
    } finally { cancel.abort(); carrier.dispose() }
  })

  it('allows prompts in a ready workspace-write session', async () => {
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => view({ ...coding, permissionMode: 'workspace-write' }), onView: () => () => {}, codingAction: action })
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', 'session/prompt', { args: { sessionId: session, requestId: 'write-1', mode: 'queue', content: [{ type: 'text', text: 'fix' }] } })).toMatchObject({ ok: true })
      expect(action).toHaveBeenCalledOnce()
    } finally { carrier.dispose() }
  })
  it('discards a file response after switching sessions or aborting the read', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let complete!: (result: { kind: 'stat'; absolutePath: string; version: string }) => void
    const read = vi.fn(() => new Promise<{ kind: 'stat'; absolutePath: string; version: string }>(resolve => { complete = resolve }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} },
      codingAction: async () => ({ sessionId: coding.sessionId }), workspaceFiles: read })
    try {
      await carrier.ready
      const first = carrier.rpc.call('/api', 'workspaceFiles/stat', { args: { workspaceFileScopeId: session, path: 'file.txt' } })
      await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
      push?.(view({ ...coding, sessionId: 'other' }, 2))
      complete({ kind: 'stat', absolutePath: 'C:/a/file.txt', version: 'old' })
      expect(await first).toMatchObject({ ok: false })
      expect(await carrier.rpc.call('/api', 'workspaceFiles/stat', { args: { workspaceFileScopeId: session, path: 'file.txt' } })).toMatchObject({ ok: false })
      expect(read).toHaveBeenCalledOnce()
      const cancel = new AbortController()
      const second = carrier.rpc.call('/api', 'workspaceFiles/stat', { args: { workspaceFileScopeId: 'ws-a:other', path: 'file.txt' } }, cancel.signal)
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
      cancel.abort()
      complete({ kind: 'stat', absolutePath: 'C:/a/file.txt', version: 'new' })
      expect(await second).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('reads the model catalog and provider directory from the initialized Host view', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const starting = view(coding)
    const carrier = createDshTransport({
      getView: async () => ({ ...starting, snapshot: { ...starting.snapshot!, session: { mode: 'coding', status: 'idle' } } }),
      onView: listener => { push = listener; return () => {} },
      codingAction: async () => { throw new Error('read-only directory must not send an action') },
    })
    try {
      await carrier.ready
      const catalog = carrier.rpc.call('/api', 'session/modelCatalog', {})
      const providers = carrier.rpc.call('/api', 'llm/listProviders', {})
      const model = { providerId: 'local-provider', modelId: 'local-model', api: 'anthropic-messages', displayName: 'Local Model', configured: true }
      push?.(view({ ...coding, model }, 2))
      expect(await catalog).toMatchObject({ ok: true, value: {
        default: { provider: model.providerId, model: model.modelId },
        groups: [{ id: model.providerId, models: [{ id: model.modelId, name: model.displayName }] }],
      } })
      expect(await providers).toEqual({ ok: true, value: [{ id: model.providerId, name: model.providerId }] })
      expect(await carrier.rpc.call('/api', 'settings/describe', {})).toMatchObject({ ok: true, value: { writable: false } })
    } finally { carrier.dispose() }
  })

  it('rejects malformed uploads and raw prompt attachments without calling preload', async () => {
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action })
    try {
      expect(await carrier.rpc.call('/api', 'fileUploads/upload', {})).toMatchObject({ ok: false })
      expect(await carrier.rpc.call('/api', 'session/prompt', { args: [{ sessionId: session, requestId: 'p', mode: 'queue', content: [{ type: 'file', path: 'C:/unapproved.txt' }] }] })).toMatchObject({ ok: false })
      expect(action).not.toHaveBeenCalled()
    } finally { carrier.dispose() }
  })

  it('drops an upload reply after leaving and reopening its session', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let resolveReply!: (reply: CodingAttachmentResult) => void
    const reply = new Promise<CodingAttachmentResult>(resolve => { resolveReply = resolve })
    const upload = vi.fn(() => reply)
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} },
      codingAction: async () => ({ sessionId: coding.sessionId }), codingAttachment: upload })
    try {
      await carrier.ready
      const response = carrier.uploadFetch('api/session/uploadFileBinary?sessionId=' + session + '&name=test.txt',
        { method: 'POST', body: new Blob(['real file']) })
      await vi.waitFor(() => expect(upload).toHaveBeenCalledWith({ kind: 'stage',
        context: { hostInstanceId: 'host', workspaceId: coding.workspaceId, sessionId: coding.sessionId },
        upload: { name: 'test.txt', data: 'cmVhbCBmaWxl' } }))
      push?.(view({ ...coding, sessionId: 'other' }, 2))
      push?.(view(coding, 3))
      resolveReply({ kind: 'file', receiptId: 'old', attachment: { attachmentId: 'id', bytes: 9, name: 'test.txt' } })
      expect(await (await response).json()).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('drops an in-flight reply after a workspace change, even with the same session ID', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let complete!: (result: { sessionId: string }) => void
    const action = vi.fn((_action: CodingAction) => new Promise<{ sessionId: string }>(resolve => { complete = resolve }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      await carrier.ready
      const pending = carrier.rpc.call('/api', 'session/prompt', { args: [{ sessionId: session, requestId: 'p', mode: 'queue', content: [{ type: 'text', text: 'hello' }] }] })
      await vi.waitFor(() => expect(action).toHaveBeenCalledExactlyOnceWith({ kind: 'prompt', context: { hostInstanceId: 'host', workspaceId: 'ws-a', sessionId: coding.sessionId }, text: 'hello' }))
      push?.(view({ ...coding, workspaceId: 'ws-b', workspaceRoot: 'C:/b' }, 2))
      complete({ sessionId: coding.sessionId })
      expect(await pending).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('accepts another prompt when the Host failed before persisting a user message', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} }, codingAction: action })
    const prompt = (id: string) => carrier.rpc.call('/api', 'session/prompt', { args: [{ sessionId: session, requestId: id, mode: 'queue', content: [{ type: 'text', text: id }] }] })
    try {
      await carrier.ready
      expect(await prompt('first')).toMatchObject({ ok: true })
      const failed = view(coding, 2)
      push?.({ ...failed, snapshot: { ...failed.snapshot!, runState: 'failed' } })
      expect(await prompt('second')).toMatchObject({ ok: true })
      expect(action).toHaveBeenCalledTimes(2)
    } finally { carrier.dispose() }
  })

  it('publishes a created session only after its view reaches the renderer', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const created = 'new-session'
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: created }))
    const carrier = createDshTransport({ getView: async () => view({ ...coding, messages: [{ id: 'u', turnId: 'u', role: 'user', state: 'complete', timestamp: 1, blocks: [{ id: 'u:0', type: 'text', text: 'used' }] }] }), onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      await carrier.ready
      let settled = false
      const pending = carrier.rpc.call('/api', 'session/create', { args: { request: { workspaceId: coding.workspaceId } } }).then(result => { settled = true; return result })
      await vi.waitFor(() => expect(action).toHaveBeenCalledOnce())
      expect(settled).toBe(false)
      push?.(view({ ...coding, sessionId: created }, 2))
      expect(await pending).toMatchObject({ ok: true, value: { sessionId: 'ws-a:' + created } })
    } finally { carrier.dispose() }
  })
})
