import { describe, expect, it, vi } from 'vitest'
import { build } from 'esbuild'
import dshManifest from '../../../../vendor/dsh-frontend/manifest.json'
import { MAX_PROMPT_CHARS, projectJournalMessages, type CodingAction, type CodingAttachmentResult, type CodingJournalRecord, type CodingMessageView, type CodingQuery, type CodingQuestionView, type CodingView, type DesktopView, type DshCodingActionResult, type WorkspaceFileResult } from '@mcustudio/desktop-protocol'
import { createDshTransport, reasoningEffortLabel, type SessionStateSnapshot } from '../src/adapters/desktop-client/transport'
import { historyPage } from '../src/adapters/desktop-client/projection'
import { nativeOpenTransport } from '../src/adapters/desktop-client/native-open'

const coding: CodingView = { workspaceId: 'ws-a', workspaceRoot: 'C:/a', sessionId: 'same-session', permissionMode: 'read-only', toolCalls: [], messages: [],
  agentPreset: 'mcu', agentPresetLocked: false, agentPresetReusable: true,
  agentPresets: [{ id: 'standard', isDefault: false }, { id: 'mcu', name: 'MCU 开发', isDefault: true },
    { id: 'knowledge', name: '厂商知识制作', isDefault: false }] }
const session = 'ws-a:same-session'
const approval = { id: 'approval-1', proposalId: 'approval-1', runId: 'run-1', toolCallId: 'exec-1', toolName: 'exec_command', diff: '', diffHash: 'hash', paths: [], command: 'node', args: ['--test'], executable: 'C:/node.exe', cwd: 'C:/a', external: null, expiresAt: '2099-01-01T00:00:00Z', requestedAt: '2026-01-01T00:00:00Z' }
function view(c: CodingView, revision = 1, hostInstanceId = 'host'): DesktopView {
  return { viewRevision: revision, connection: 'connected', hostInstanceId, snapshot: {
    connected: true, session: { mode: 'coding', status: 'ready' }, runState: 'idle', enforcement: { mode: 'read-only', level: 'denied', reasons: [] },
    transcript: [], pending: [], changedFiles: [], mcp: [], recovery: { orphanRuns: [], unknownExecutions: [] }, coding: c,
  } }
}

function longHistory(firstTool?: Extract<CodingMessageView['blocks'][number], { type: 'tool-call' }>): CodingView {
  return { ...coding, messages: Array.from({ length: 60 }, (_, index): CodingMessageView[] => [
    { id: `user-${index}`, turnId: `turn-${index}`, role: 'user', state: 'complete', timestamp: index * 2 + 1, blocks: [] },
    { id: `assistant-${index}`, sourceId: `pi-assistant-${index}`, turnId: `turn-${index}`, role: 'assistant', state: 'complete', timestamp: index * 2 + 2,
      blocks: index === 0 && firstTool !== undefined ? [firstTool] : [] },
  ]).flat() }
}

function boundedView(c: CodingView, records: readonly CodingJournalRecord[]): CodingView {
  return { ...c, messages: c.messages.slice(-100), journal: { cursor: records.at(-1)?.event.seq ?? -1,
    records: records.slice(-100), hasMore: records.length > 100, createdAt: 1 } }
}

describe('DSH transport actions', () => {
  it('opens an inactive session directory using its registered workspace on Windows', async () => {
    const open = vi.fn(async (_input: Record<string, unknown>) => true)
    const bridge = { getView: async () => view(coding), onView: () => () => {},
      codingAction: async () => { throw new Error('native open must not change sessions') }, nativeOpen: open,
      listWorkspaces: async () => [
        { workspaceId: 'ws-parent', path: 'D:/Project', title: 'Parent' },
        { workspaceId: 'ws-project', path: 'D:/Project/12345', title: 'Project' },
      ] }
    const carrier = createDshTransport(bridge)
    const context = { hostInstanceId: 'host', workspaceId: 'ws-a', sessionId: coding.sessionId }
    const menu = nativeOpenTransport(bridge, () => context, carrier.rpc)
    try {
      const path = 'd:\\project\\12345'
      const response = await menu.fetch('open-in-app/open', { method: 'POST', body: JSON.stringify({ app: 'explorer', path }) })
      expect(response.status).toBe(204)
      expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'open', context: { ...context, workspaceId: 'ws-project' }, app: 'explorer', path })
    } finally { carrier.dispose() }
  })

  it('reports a refused open and keeps unregistered absolute paths away from the native bridge', async () => {
    const open = vi.fn(async (_input: Record<string, unknown>) => false)
    const bridge = { getView: async () => view(coding), onView: () => () => {},
      codingAction: async () => { throw new Error('native open must not change sessions') }, nativeOpen: open }
    const carrier = createDshTransport(bridge)
    try {
      const openPath = (path: string) => carrier.rpc.call('/api', 'session/openWorkspacePath', { args: { path } })
      await expect(openPath('D:/not-registered')).resolves.toMatchObject({ ok: false })
      expect(open).not.toHaveBeenCalled()
      await expect(openPath('C:/a')).resolves.toMatchObject({ ok: false, error: { code: 'workspace/busy' } })
      const menu = nativeOpenTransport(bridge, () => undefined, carrier.rpc)
      const response = await menu.fetch('open-in-app/open', { method: 'POST', body: JSON.stringify({ app: 'explorer', path: 'C:/a' }) })
      expect(response.status).toBe(409)
      expect(open).toHaveBeenCalledTimes(2)
    } finally { carrier.dispose() }
  })

  it('appends a subagent result on the same follow stream after it leaves the queue', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const state = (status: 'queued' | 'running' | 'completed') => {
      const current: CodingView = { ...coding, activeTurnId: 'live', activeMessageTurnId: 'subagent-turn',
        messages: [...longHistory().messages, { id: 'subagent-message', turnId: 'subagent-turn', role: 'assistant',
          state: 'complete', timestamp: 121, blocks: [{ id: 'child-block', type: 'tool-call', toolCallId: 'pi-call', name: 'Agent',
            args: '{"subagent_type":"scout","task":"inspect code"}', status,
            ...(status === 'completed' ? { result: 'child report', completedAt: 122 } : {}),
          }] }] }
      return boundedView(current, projectJournalMessages(current.messages, undefined,
        { activeTurnId: 'live', activeMessageTurnId: 'subagent-turn' }))
    }
    const queued = state('queued')
    const running = state('running')
    expect(running.journal?.cursor).toBe(queued.journal?.cursor)
    const carrier = createDshTransport({ getView: async () => view(queued),
      onView: listener => { push = listener; return () => {} }, codingAction: async () => ({ sessionId: coding.sessionId }) })
    const stop = new AbortController()
    try {
      const follow = carrier.rpc.open('/api', 'session/follow', { args: { address: { kind: 'session', sessionId: session }, activate: true } }, stop.signal)
      expect((await follow.next()).value).toMatchObject({ type: 'snapshot', hasMore: true, cursor: queued.journal!.cursor })
      // Observe rejections immediately so a broken stream fails this assertion.
      const next = follow.next().catch((error: unknown) => ({ value: error }))
      push?.(view(running, 2))
      // Let the running view reach the waiting stream before the result arrives.
      await new Promise<void>(resolve => setImmediate(resolve))
      push?.(view(state('completed'), 3))
      expect((await next).value).toMatchObject({ type: 'event', event: {
        type: 'tool/result', seq: queued.journal!.cursor + 1,
        data: { message: { toolCallId: 'child-block', content: [{ type: 'text', text: 'child report' }] } },
      } })
    } finally { stop.abort(); carrier.dispose() }
  })

  it('reconciles the first prompt echo when a Host journal already includes tool calls', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const user: CodingMessageView = { id: 'pi-user', turnId: 'pi-user', role: 'user', state: 'complete', timestamp: 1,
      blocks: [{ id: 'input', type: 'text', text: '检查 GPIO 配置' }] }
    const assistant: CodingMessageView = { id: 'pi-assistant', turnId: user.turnId, role: 'assistant', state: 'complete', timestamp: 2,
      blocks: [{ id: 'list', type: 'tool-call', toolCallId: 'list', name: 'list_files', args: '{"path":"v3"}', status: 'completed', result: 'v3/ips' }] }
    const running = { ...coding, activeTurnId: 'live-turn', activeMessageTurnId: user.turnId, messages: [user, assistant] }
    const rows = projectJournalMessages(running.messages, undefined, { activeTurnId: running.activeTurnId, activeMessageTurnId: running.activeMessageTurnId })
    const action = vi.fn(async () => {
      push?.(view(boundedView(running, rows), 2))
      return { sessionId: coding.sessionId }
    })
    const carrier = createDshTransport({ getView: async () => view(boundedView(coding, [])),
      onView: listener => { push = listener; return () => {} }, codingAction: action })
    const stop = new AbortController()
    try {
      const follow = carrier.rpc.open('/api', 'session/follow', { args: { address: { kind: 'session', sessionId: session }, activate: true } }, stop.signal)
      expect((await follow.next()).value).toMatchObject({ type: 'snapshot', cursor: -1 })
      const requestId = 'first-prompt'
      expect(await carrier.rpc.call('/api', 'session/prompt', { args: { sessionId: session, requestId, mode: 'queue', content: [{ type: 'text', text: '检查 GPIO 配置' }] } })).toMatchObject({ ok: true })
      expect(action).toHaveBeenCalledTimes(1)
      const events: CodingJournalRecord['event'][] = []
      for (const _ of rows) {
        const frame = (await follow.next()).value as CodingJournalRecord
        events.push(frame.event)
      }
      expect(events.filter(event => event.type === 'user/message')).toEqual([
        expect.objectContaining({ data: expect.objectContaining({ id: user.id, source: { kind: 'user', rpcId: requestId } }) }),
      ])
      expect(events.findIndex(event => event.type === 'tool/call')).toBeGreaterThan(events.findIndex(event => event.type === 'user/message'))
      expect(rows.find(row => row.event.type === 'user/message')?.event.data['source']).toEqual({ kind: 'user' })
    } finally { stop.abort(); carrier.dispose() }
  })

  it('preserves partial search reasons across the DSH remote without returning log identities', async () => {
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: async () => ({ sessionId: coding.sessionId }),
      codingQuery: async () => ({ kind: 'search', items: [], hasMore: true, scanLimited: true, readErrors: true,
        errors: [{ workspaceId: 'source', sessionId: 'failed', code: 'invalid-log' }] }) })
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', 'session/search', { args: { query: 'needle' } })).toEqual({
        ok: true, value: { items: [], hasMore: true, scanLimited: true, readErrors: true },
      })
    } finally { carrier.dispose() }
  })

  it('shows a specific error for a stale skill and accepts a corrected resend', async () => {
    const action = vi.fn(async (input: CodingAction) => ({ sessionId: coding.sessionId,
      ...(input.kind === 'prompt' && input.text === '/skill:missing' ? { skillError: 'skill-unavailable' as const } : {}),
    }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action })
    try {
      await carrier.ready
      const prompt = (text: string) => carrier.rpc.call('/api', 'session/prompt', { args: { sessionId: session, requestId: 'retry-skill', mode: 'queue', content: [{ type: 'text', text }] } })
      expect(await prompt('/skill:missing')).toMatchObject({ ok: false, error: { message: expect.stringContaining('技能不存在或已失效') } })
      expect(await prompt('/skill:available')).toMatchObject({ ok: true, value: { accepted: true } })
      expect(action).toHaveBeenCalledTimes(2)
    } finally { carrier.dispose() }
  })
  it('observes an older tool result through a bounded read-only history query', async () => {
    const record = { type: 'event' as const, event: { type: 'tool/result', seq: 5, time: 1,
      data: { message: { content: [{ type: 'text', text: 'older result' }], isError: false }, meta: { localToolName: 'read_file' } } } }
    const codingQuery = vi.fn(async (_query: CodingQuery) => ({ kind: 'history' as const, records: [record], hasMore: true, generation: 'g', cursor: 'c', throughSeq: 5 }))
    const carrier = createDshTransport({ getView: async () => view({ ...coding, journal: { cursor: 500, records: [], hasMore: true, createdAt: 1 } }),
      onView: () => () => {}, codingQuery, codingAction: async () => { throw new Error('observing must not execute tools') } })
    const stop = new AbortController()
    try {
      const stream = carrier.rpc.open('/api', 'toolResults/watch', { args: { sessionId: session, seq: 5 } }, stop.signal)
      expect((await stream.next()).value).toEqual({ available: true, value: { content: [{ type: 'text', text: 'older result' }], isError: false, meta: { localToolName: 'read_file' } } })
      expect(codingQuery).toHaveBeenCalledExactlyOnceWith({ kind: 'history', context: { hostInstanceId: 'host', workspaceId: 'ws-a', sessionId: coding.sessionId }, throughSeq: 5, beforeSeq: 6, limit: 1 })
      const pending = stream.next()
      stop.abort()
      expect(await pending).toMatchObject({ done: true })
    } finally { stop.abort(); carrier.dispose() }
  })

  it('does not query the active journal for a Prompt template body from a different session', async () => {
    const codingQuery = vi.fn(async () => { throw new Error('Unexpected query') })
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingQuery,
      codingAction: async () => { throw new Error('Unexpected action') } })
    const expected = { hostInstanceId: 'host', workspaceId: coding.workspaceId, sessionId: 'preview-session' }
    try {
      await expect(carrier.resolveRecordContentRef(5, expected)).rejects.toThrow(/会话已切换/u)
      await expect(carrier.readRecordContent({ seq: 5, recordId: 'record' }, 0, undefined, true, expected)).rejects.toThrow(/会话已切换/u)
      expect(codingQuery).not.toHaveBeenCalled()
    } finally { carrier.dispose() }
  })

  it('forwards applied preferences to the shared DSH settings mirror', async () => {
    const events = new EventTarget()
    vi.stubGlobal('window', events)
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: async () => ({ sessionId: coding.sessionId }) })
    const stop = new AbortController()
    try {
      const stream = carrier.rpc.open('/api', '$events', {}, stop.signal)
      expect((await stream.next()).value).toMatchObject({ type: 'ready' })
      const pending = stream.next()
      events.dispatchEvent(new CustomEvent('mcu:preferences-changed'))
      expect(await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve('missing settings invalidation'), 200))]))
        .toMatchObject({ value: { type: 'emit', event: 'settings/document-updated', args: [] } })
    } finally { stop.abort(); carrier.dispose(); vi.unstubAllGlobals() }
  })

  it('推理等级展示名首字母大写，未知等级保留原值语义', () => {
    expect(['default', 'off', 'minimal', 'low', 'medium', 'high', 'max'].map(reasoningEffortLabel))
      .toEqual(['Default', 'Off', 'Minimal', 'Low', 'Medium', 'High', 'Max'])
    expect(reasoningEffortLabel('custom-level')).toBe('Custom-level')
  })
  it('settings/openSettingsDocument opens the fixed native settings file and reports unavailable bridges', async () => {
    const settingsDocument = vi.fn(async () => ({ opened: true as const }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: async () => ({ sessionId: coding.sessionId }), settingsDocument })
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', 'settings/openSettingsDocument', { args: {} })).toEqual({ ok: true, value: { opened: true } })
      expect(settingsDocument).toHaveBeenCalledWith({ op: 'open' })
    } finally { carrier.dispose() }
    const unavailable = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: async () => ({ sessionId: coding.sessionId }) })
    try {
      await unavailable.ready
      expect(await unavailable.rpc.call('/api', 'settings/openSettingsDocument', { args: {} })).toMatchObject({ ok: false })
    } finally { unavailable.dispose() }
  })
  it('同一会话的 Host 重启后会话流要求重连，避免停留在旧快照', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} },
      codingAction: async () => ({ sessionId: coding.sessionId }) })
    const stop = new AbortController()
    try {
      const follow = carrier.rpc.open('/api', 'session/follow', { args: { address: { kind: 'session', sessionId: session }, activate: true } }, stop.signal)
      expect((await follow.next()).value).toMatchObject({ type: 'snapshot' })
      const next = follow.next()
      const rejected = expect(next).rejects.toThrow()
      push?.({ ...view(coding, 2), hostInstanceId: 'restarted-host' })
      await rejected
    } finally { stop.abort(); carrier.dispose() }
  })
  it('工作区切换时全局控制流保持连接并发布目标工程，旧会话流等待导航释放', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} },
      codingAction: async () => ({ sessionId: coding.sessionId }) })
    const stop = new AbortController()
    try {
      const control = carrier.rpc.open('/api', 'session/control', {}, stop.signal)
      expect((await control.next()).value).toMatchObject({ type: 'baseline' })
      const follow = carrier.rpc.open('/api', 'session/follow', { args: { address: { kind: 'session', sessionId: session }, activate: true } }, stop.signal)
      expect((await follow.next()).value).toMatchObject({ type: 'snapshot' })
      const nextControl = control.next()
      const oldFollow = follow.next()
      push?.({ ...view({ ...coding, workspaceId: 'ws-b' }, 2), hostInstanceId: 'host-b' })
      expect((await nextControl).value).toMatchObject({ type: 'projection', sessionId: 'ws-b:same-session' })
      stop.abort()
      expect(await oldFollow).toMatchObject({ done: true })
    } finally { stop.abort(); carrier.dispose() }
  })
  it('原版计划预览从当前会话历史读取完整计划，并拒绝越界地址', async () => {
    const plan = '# 修复计划\n\n1. 读取代码\n2. 修改并验证'
    const current: CodingView = { ...coding, messages: [{ id: 'assistant-plan', turnId: 'turn-plan', role: 'assistant', state: 'complete', timestamp: 1,
      blocks: [{ id: 'plan-call', type: 'tool-call', toolCallId: 'plan-call', name: 'exit_plan_mode', args: JSON.stringify({ plan }), status: 'completed', result: 'Plan submitted for review.' }] }] }
    const carrier = createDshTransport({ getView: async () => view(current), onView: () => () => {}, codingAction: async () => { throw new Error('history read must not mutate') },
      codingQuery: async query => {
        if (query.kind !== 'history') throw new Error('unexpected query')
        const page = historyPage(current, { ...(query.throughSeq === undefined ? {} : { throughSeq: query.throughSeq }),
          ...(query.beforeSeq === undefined ? {} : { beforeSeq: query.beforeSeq }) })
        return { kind: 'history', generation: page.generation, cursor: 'history-cursor', records: page.records, hasMore: page.hasMore, throughSeq: page.cursor }
      } })
    try {
      await carrier.ready
      const events = await carrier.rpc.call('/api', 'session/events', { args: { address: { kind: 'session', sessionId: session } } }) as { ok: true; value: { cursor: number; generation: string; records: CodingJournalRecord[] } }
      expect(events).toMatchObject({ ok: true, value: { hasMore: false } })
      const call = events.value.records.find(row => row.event.type === 'tool/call')
      expect(call?.event.data).toMatchObject({ name: 'exit_plan_mode', callId: 'plan-call', arguments: JSON.stringify({ plan }) })
      const page = await carrier.rpc.call('/api', 'session/page', { args: { address: { kind: 'session', sessionId: session }, throughSeq: events.value.cursor, generation: events.value.generation, beforeSeq: call!.event.seq + 1 } })
      expect(page).toMatchObject({ ok: true, value: { records: expect.arrayContaining([call]), hasMore: false } })
      expect(await carrier.rpc.call('/api', 'session/events', { args: { address: { kind: 'session', sessionId: 'other' } } })).toMatchObject({ ok: false })
      expect(await carrier.rpc.call('/api', 'session/events', { args: { address: { kind: 'subagent', sessionId: session } } })).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('pages from the same durable cut to find an older plan after the live tail has moved', async () => {
    const markdown = '# Older plan\n\nWork one step at a time.'
    const full = longHistory({ id: 'old-plan', type: 'tool-call', toolCallId: 'provider-plan', name: 'exit_plan_mode',
      args: JSON.stringify({ plan: markdown }), status: 'completed', result: 'Plan submitted for review.' })
    const all = projectJournalMessages(full.messages)
    let durable = all
    let generation = 'disk-generation'
    const live = boundedView(full, all)
    const carrier = createDshTransport({ getView: async () => view(live), onView: () => () => {}, codingAction: async () => { throw new Error('must not mutate') },
      codingQuery: async query => {
        if (query.kind !== 'history') throw new Error('unexpected query')
        const throughSeq = query.throughSeq ?? durable.length - 1
        const beforeSeq = query.beforeSeq ?? throughSeq + 1
        if (throughSeq >= durable.length || beforeSeq > throughSeq + 1 || (query.generation !== undefined && query.generation !== generation)) {
          return { kind: 'error', code: 'cursor-invalid', message: 'invalid cursor' }
        }
        const start = Math.max(0, beforeSeq - (query.limit ?? 100))
        return { kind: 'history', records: durable.slice(start, beforeSeq), throughSeq, cursor: 'disk-cursor', generation, hasMore: start > 0 }
      } })
    try {
      const address = { kind: 'session', sessionId: session }
      const cursor = all.at(-1)!.event.seq
      const beforeSeq = live.journal!.records[0]!.event.seq
      const args = { address, throughSeq: cursor, beforeSeq }
      expect(await carrier.rpc.call('/api', 'session/page', { args })).toMatchObject({ ok: false })
      const source = (path: string) => './vendor/dsh-frontend/source/packages/' + path
      const bundle = await build({ stdin: { contents: `export { planResourceProvider } from ${JSON.stringify(source('client/ui-plan/src/client/plan-resource.ts'))};
        export { TYPERT_REMOTE } from ${JSON.stringify(source('api/session-controller/generated/typert.remote-client.js'))};`, resolveDir: process.cwd() },
        bundle: true, write: false, platform: 'node', format: 'esm',
        alias: { '@deepseek-ai/dsh-typert-protocol': source('typert/protocol/src/remote-error.ts'),
          '@deepseek-ai/dsh-typert-protocol/remote-info': source('typert/protocol/src/remote-info.ts') } })
      const { planResourceProvider, TYPERT_REMOTE } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0]!.text).toString('base64'))
      const codecs = TYPERT_REMOTE.methods
      let pinned: string | undefined
      const provider = planResourceProvider({
        events: async (request: object, signal: AbortSignal) => {
          const first = await carrier.rpc.call('/api', 'session/events', { args: request }, signal) as { ok: true; value: unknown }
          const value = codecs['session/events'].result.create().parse(first.value)
          expect(value.cursor).toBe(cursor)
          pinned = value.generation
          durable = [...durable, { type: 'event', event: { seq: all.length, type: 'turn/start', time: 1000, data: { turn: 60 } } }]
          return { ok: true, value }
        },
        page: (request: object, signal: AbortSignal) => carrier.rpc.call('/api', 'session/page',
          { args: codecs['session/page'].parameters[0].strictCodec.create().parse(request) }, signal),
      })
      const result = await provider.open('dsh-resource://plan/ws-a%3Asame-session/old-plan', { signal: new AbortController().signal }).next()
      expect(result.value).toEqual({ ok: true, value: { callId: 'old-plan', markdown, title: 'Older plan' } })
      generation = 'changed-generation'
      expect(pinned).toBe('disk-generation')
      expect(await carrier.rpc.call('/api', 'session/page', { args: { ...args, generation: pinned } })).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('prepends contiguous older events when the DSH stream cursor includes a provisional tail', async () => {
    const full = longHistory()
    const durable = projectJournalMessages(full.messages)
    const live = boundedView(full, [...durable, { type: 'event', event: { seq: durable.length, type: 'step/start', time: 1000, data: { turn: 60 } } }])
    const carrier = createDshTransport({ getView: async () => view(live), onView: () => () => {}, codingAction: async () => { throw new Error('must not mutate') },
      codingQuery: async query => {
        if (query.kind !== 'history') throw new Error('unexpected query')
        const throughSeq = query.throughSeq ?? durable.length - 1
        const beforeSeq = query.beforeSeq ?? throughSeq + 1
        if (throughSeq >= durable.length || beforeSeq > throughSeq + 1 || query.generation !== undefined) return { kind: 'error', code: 'cursor-invalid', message: 'invalid cursor' }
        const start = Math.max(0, beforeSeq - (query.limit ?? 100))
        return { kind: 'history', records: durable.slice(start, beforeSeq), throughSeq, cursor: 'disk-cursor', generation: 'disk-generation', hasMore: start > 0 }
      } })
    try {
      const args = { address: { kind: 'session', sessionId: session }, throughSeq: live.journal!.cursor, beforeSeq: live.journal!.records[0]!.event.seq,
        maxMessages: 500, turnWindow: { minMessages: 50, minTurns: 2 } }
      const result = await carrier.rpc.call('/api', 'session/page', { args }) as { ok: true; value: { cursor: number; records: CodingJournalRecord[] } }
      expect(result.ok).toBe(true)
      expect(result.value.cursor).toBe(args.throughSeq)
      expect(result.value.records.at(-1)?.event.seq).toBe(args.beforeSeq - 1)
      expect(result.value.records.every((row, index, rows) => index === 0 || row.event.seq === rows[index - 1]!.event.seq + 1)).toBe(true)
      expect(await carrier.rpc.call('/api', 'session/page', { args: { ...args, generation: 'stale' } })).toMatchObject({ ok: false })
      expect(await carrier.rpc.call('/api', 'session/page', { args: { ...args, throughSeq: args.throughSeq + 1 } })).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('目标激活变化通过原版事件推送，不依赖 running 翻转', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const goal = { id: 'goal-live', revision: 1, objective: '继续开发', phase: 'active', activation: 'disarmed', roundsStarted: 0, maxGoalRounds: 5, createdAt: 1, updatedAt: 1 } as const
    const carrier = createDshTransport({ getView: async () => view({ ...coding, goal }), onView: listener => { push = listener; return () => {} }, codingAction: async () => ({ sessionId: coding.sessionId }) })
    const stop = new AbortController()
    try {
      const stream = carrier.rpc.open('/api', '$events', {}, stop.signal)
      expect((await stream.next()).value).toMatchObject({ type: 'ready' })
      expect((await stream.next()).value).toMatchObject({ event: 'goal/activation-changed', args: [{ sessionId: session, goal: { id: goal.id, revision: 1, activation: 'disarmed' } }] })
      const next = stream.next()
      push?.(view({ ...coding, goal: { ...goal, activation: 'armed' } }, 2))
      expect((await next).value).toMatchObject({ event: 'goal/activation-changed', args: [{ sessionId: session, goal: { activation: 'armed' } }] })
    } finally { stop.abort(); carrier.dispose() }
  })

  it('菜单提供目标、计划、压缩、权限与导出，并将目标和计划交给当前 Host', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let current = { ...coding, goal: null, planMode: false } as CodingView
    let revision = 1
    const action = vi.fn(async (input: CodingAction) => {
      if (input.kind === 'goal' && input.operation === 'create') current = { ...current, goal: { id: 'goal-one', revision: 1,
        objective: input.objective, phase: 'active', activation: 'disarmed', roundsStarted: 0, maxGoalRounds: 50, createdAt: 1, updatedAt: 1 } }
      if (input.kind === 'setPlanMode') current = { ...current, planMode: input.active }
      revision += 1
      push?.(view(current, revision))
      return { sessionId: coding.sessionId, viewRevision: revision }
    })
    const carrier = createDshTransport({ getView: async () => view(current), onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      await carrier.ready
      const catalog = await carrier.rpc.call('/api', 'commands/list', { args: { agentId: session } })
      expect(catalog).toMatchObject({ ok: true, value: [
        { name: 'goal', definitionId: '@deepseek-ai/dsh-command-goal', input: { hint: expect.any(String) } },
        { name: 'plan', definitionId: '@deepseek-ai/dsh-plan-mode' },
        { name: 'compact' }, { name: 'permission' }, { name: 'export' },
      ] })
      const execute = (line: string) => carrier.rpc.call('/api', 'commands/execute', { args: { agentId: session, line, submittedAttachments: [] } })
      expect(await execute('/goal 修复登录')).toMatchObject({ ok: true, value: { result: { kind: 'success' } } })
      expect(action).toHaveBeenCalledWith({ kind: 'goal', operation: 'create', context: { hostInstanceId: 'host', workspaceId: 'ws-a', sessionId: 'same-session' }, objective: '修复登录' })
      expect(await execute('/plan')).toMatchObject({ ok: true })
      expect(action).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'setPlanMode', active: true }))
      const projection = await carrier.rpc.call('/api', 'session/projections', { args: { sessionId: session } })
      expect(projection).toMatchObject({ ok: true, value: { values: { goal: { goal: { id: 'goal-one', objective: '修复登录' } }, plan: { active: true, pending: false } } } })
      expect(await execute('/export')).toMatchObject({ ok: true, value: { result: { kind: 'success' } } })
      expect(await execute('/goal ')).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('Prompt 模板出现在斜杠菜单，执行时把原文交给 Host 由 Pi 展开', async () => {
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({
      getView: async () => view(coding), onView: () => () => {}, codingAction: action,
      codingQuery: async () => ({ kind: 'skills', version: 'refreshed', diagnostics: [], skills: [],
        promptTemplates: [{ name: 'review', filePath: '/ws/.pi/prompts/review.md', revision: 'a'.repeat(64) }] }),
      promptTemplates: async () => ({ templates: [
        { name: 'review', description: '审查代码', argumentHint: '[path]', body: '审查 $1', scope: 'project', path: '/ws/.pi/prompts/review.md' },
      ] }),
    })
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', 'commands/list', { args: { agentId: session } })).toMatchObject({ ok: true, value: expect.arrayContaining([
        { name: 'review', definitionId: '@mcustudio/dsh-prompt-template', description: '审查代码', input: { hint: '[path]' } },
      ]) })
      expect(await carrier.rpc.call('/api', 'commands/execute', { args: { agentId: session, line: '/review src/a.ts', submittedAttachments: [] } })).toMatchObject({ ok: true, value: { result: { kind: 'success' } } })
      expect(action).toHaveBeenCalledWith({ kind: 'prompt', context: { hostInstanceId: 'host', workspaceId: 'ws-a', sessionId: 'same-session' },
        text: '/review src/a.ts', promptTemplate: { name: 'review', filePath: '/ws/.pi/prompts/review.md', revision: 'a'.repeat(64) } })
    } finally { carrier.dispose() }
  })

  it('保存模板后使已预热的 DSH 命令目录失效，并在执行前刷新 Pi 资源', async () => {
    const events = new EventTarget()
    vi.stubGlobal('window', events)
    const calls: string[] = []
    const carrier = createDshTransport({
      getView: async () => view(coding), onView: () => () => {},
      codingAction: async input => {
        if (input.kind === 'prompt') calls.push(input.text)
        return { sessionId: coding.sessionId }
      },
      codingQuery: async query => {
        if (query.kind === 'skills' && query.refresh) {
          calls.push('refresh')
          return { kind: 'skills', skills: [], version: 'refreshed', diagnostics: [],
            promptTemplates: [{ name: 'saved', filePath: 'c:\\a\\.pi\\prompts\\saved.md', revision: 'a'.repeat(64) }] }
        }
        throw new Error('unexpected query')
      },
      promptTemplates: async () => ({ templates: [{ name: 'saved', scope: 'project', path: 'C:/a/.pi/prompts/saved.md',
        description: 'Review saved message', body: 'Review $1.', argumentHint: '[path]' }] }),
    })
    const stop = new AbortController()
    try {
      const stream = carrier.rpc.open('/api', '$events', {}, stop.signal)
      expect((await stream.next()).value).toMatchObject({ type: 'ready' })
      const pending = stream.next()
      events.dispatchEvent(new Event('mcu:prompt-templates-changed'))
      expect(await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve('missing command invalidation'), 200))]))
        .toMatchObject({ value: { type: 'emit', event: 'commands/change', args: [] } })
      expect(await carrier.rpc.call('/api', 'commands/execute', { args: { agentId: session, line: '/saved src/a.c', submittedAttachments: [] } }))
        .toMatchObject({ ok: true })
      expect(calls).toEqual(['refresh', '/saved src/a.c'])
    } finally { stop.abort(); carrier.dispose(); vi.unstubAllGlobals() }
  })

  it('模板失效、Pi 装载了不同路径或刷新时切换项目都不会发送原始斜杠命令', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let resolving: ((result: Awaited<ReturnType<NonNullable<Parameters<typeof createDshTransport>[0]['codingQuery']>>>) => void) | undefined
    const refreshes: (() => void)[] = []
    const action = vi.fn(async () => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({
      getView: async () => view(coding), onView: listener => { push = listener; return () => {} }, codingAction: action,
      codingQuery: async () => new Promise(resolve => { resolving = resolve; refreshes.shift()?.() }),
      promptTemplates: async () => ({ templates: [{ name: 'saved', scope: 'project', path: 'C:/a/.pi/prompts/saved.md' }] }),
    })
    const result = (promptTemplates: readonly { name: string; filePath: string }[]) =>
      ({ kind: 'skills', version: 'refreshed', diagnostics: [], skills: [],
        promptTemplates: promptTemplates.map(prompt => ({ ...prompt, revision: 'a'.repeat(64) })) }) as const
    const execute = async () => {
      const started = new Promise<void>(resolve => { refreshes.push(resolve) })
      const sent = carrier.rpc.call('/api', 'commands/execute', { args: { agentId: session, line: '/saved src/a.c', submittedAttachments: [] } })
      await started
      return { sent }
    }
    try {
      await carrier.ready
      const missing = await execute()
      resolving?.(result([]))
      expect(await missing.sent).toMatchObject({ ok: false })
      const shadowed = await execute()
      resolving?.(result([{ name: 'saved', filePath: 'C:/agent/prompts/saved.md' }]))
      expect(await shadowed.sent).toMatchObject({ ok: false })
      const switched = await execute()
      push?.(view({ ...coding, workspaceId: 'ws-b', workspaceRoot: 'C:/b' }, 2))
      resolving?.(result([{ name: 'saved', filePath: 'C:/a/.pi/prompts/saved.md' }]))
      expect(await switched.sent).toMatchObject({ ok: false })
      expect(action).not.toHaveBeenCalled()
    } finally { carrier.dispose() }
  })

  it('切换工程后重新获取命令目录，只显示当前项目和全局模板', async () => {
    let changeView: ((next: DesktopView) => void) | undefined
    const list = vi.fn(async ({ workspaceId }: { workspaceId: string }) => ({ templates: [
      { name: 'personal', description: 'global' }, { name: workspaceId === 'ws-a' ? 'project-a' : 'project-b', description: 'project' },
    ] }))
    const carrier = createDshTransport({
      getView: async () => view(coding), onView: listener => { changeView = listener; return () => {} },
      codingAction: async () => ({ sessionId: coding.sessionId }),
      promptTemplates: request => list(request as { workspaceId: string }),
    })
    const stop = new AbortController()
    const names = async (agentId: string) => {
      const result = await carrier.rpc.call('/api', 'commands/list', { args: { agentId } })
      return result.ok ? (result.value as { name: string }[]).map(command => command.name) : []
    }
    try {
      const stream = carrier.rpc.open('/api', '$events', {}, stop.signal)
      expect((await stream.next()).value).toMatchObject({ type: 'ready' })
      expect(await names(session)).toEqual(expect.arrayContaining(['personal', 'project-a']))
      const pending = stream.next()
      changeView?.(view({ ...coding, workspaceId: 'ws-b', workspaceRoot: 'C:/b' }, 2))
      expect((await pending).value).toMatchObject({ type: 'emit', event: 'commands/change', args: [] })
      expect(await names(session)).toEqual([])
      const next = await names('ws-b:same-session')
      expect(next).toEqual(expect.arrayContaining(['personal', 'project-b']))
      expect(next).not.toContain('project-a')
      expect(list).toHaveBeenLastCalledWith({ op: 'list-commands', workspaceId: 'ws-b' })
    } finally { stop.abort(); carrier.dispose() }
  })

  it('原版目标栏读取与编辑校验当前会话和 revision，不能覆盖旧目标', async () => {
    const goal = { id: 'goal-one', revision: 2, objective: '修复登录', phase: 'paused', activation: 'disarmed',
      roundsStarted: 0, maxGoalRounds: 50, createdAt: 1, updatedAt: 2 } as const
    let push: ((next: DesktopView) => void) | undefined
    const action = vi.fn(async (_input: CodingAction) => {
      push?.(view({ ...coding, goal: { ...goal, revision: 3, objective: '补充测试' } }, 3))
      return { sessionId: coding.sessionId, viewRevision: 3 }
    })
    const carrier = createDshTransport({ getView: async () => view({ ...coding, goal }), onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', 'goals/get', { args: { agentId: session } })).toEqual({ ok: true, value: goal })
      expect(await carrier.rpc.call('/api', 'goals/edit', { args: { agentId: session, ref: { id: goal.id, revision: 1 }, request: { objective: '过期写入' } } })).toMatchObject({ ok: false })
      expect(action).not.toHaveBeenCalled()
      expect(await carrier.rpc.call('/api', 'goals/edit', { args: { agentId: session, ref: { id: goal.id, revision: 2 }, request: { objective: '补充测试' } } })).toMatchObject({ ok: true, value: { revision: 3, objective: '补充测试' } })
      expect(await carrier.rpc.call('/api', 'goals/get', { args: { agentId: 'other' } })).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })
  it('动作结果等待主进程确认的视图版本，不能以旧标题提前完成', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId, viewRevision: 7 }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      await carrier.ready
      let settled = false
      const renaming = carrier.rpc.call('/api', 'session/rename', { args: { sessionId: session, title: 'new title' } }).then(value => { settled = true; return value })
      await vi.waitFor(() => expect(action).toHaveBeenCalledOnce())
      await new Promise(resolve => setTimeout(resolve, 5))
      expect(settled).toBe(false)
      push?.(view({ ...coding, sessions: [{ id: coding.sessionId, name: 'new title' }] }, 7))
      expect(await renaming).toMatchObject({ ok: true, value: { title: 'new title', seq: 7 } })
    } finally { carrier.dispose() }
  })

  it('同工作区切换会话后允许新会话复用 requestId', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const action = vi.fn(async (input: CodingAction) => ({ sessionId: input.context.sessionId }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} }, codingAction: action })
    const prompt = (sessionId: string) => carrier.rpc.call('/api', 'session/prompt', { args: { sessionId, requestId: 'reused', mode: 'queue', content: [{ type: 'text', text: 'hello' }] } })
    try {
      await carrier.ready
      expect(await prompt(session)).toMatchObject({ ok: true })
      push?.(view({ ...coding, sessionId: 'another-session' }, 2))
      expect(await prompt('ws-a:another-session')).toMatchObject({ ok: true })
    } finally { carrier.dispose() }
  })
  it.each(['queue', 'steer'] as const)('回复期间允许 %s 消息进入本地会话', async (mode) => {
    let push: ((next: DesktopView) => void) | undefined
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      await carrier.ready
      push?.(view({ ...coding, activeTurnId: 'turn-1' }, 2))
      expect(await carrier.rpc.call('/api', 'session/prompt', { args: { sessionId: session, requestId: 'queued', mode, content: [{ type: 'text', text: 'follow-up' }] } })).toMatchObject({ ok: true })
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'prompt', text: 'follow-up', delivery: mode }))
    } finally { carrier.dispose() }
  })
  it('排队和引导消息入历史后携带各自请求 ID，结束原版输入回显', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const running = { ...coding, activeTurnId: 'turn-1' }
    const carrier = createDshTransport({ getView: async () => view(running), onView: listener => { push = listener; return () => {} },
      codingAction: async () => ({ sessionId: coding.sessionId }) })
    try {
      await carrier.ready
      for (const mode of ['queue', 'steer'] as const) {
        expect(await carrier.rpc.call('/api', 'session/prompt', { args: { sessionId: session, requestId: mode, mode,
          content: [{ type: 'text', text: 'same text' }] } })).toMatchObject({ ok: true })
      }
      const messages = ['steer-user', 'queue-user'].map(id => ({ id, turnId: id, timestamp: 1, role: 'user' as const,
        state: 'complete' as const, blocks: [{ id: id + '-text', type: 'text' as const, text: 'same text' }] }))
      push?.(view({ ...coding, messages }, 2))
      const result = await carrier.rpc.call('/api', 'session/events', { args: { address: { kind: 'session', sessionId: session } } }) as {
        value: { records: { event: { type: string; data: { source?: { rpcId?: string } } } }[] }
      }
      expect(result.value.records.filter(row => row.event.type === 'user/message').map(row => row.event.data.source?.rpcId)).toEqual(['steer', 'queue'])
    } finally { carrier.dispose() }
  })
  it('运行中提交的消息经 inbox 投影暴露给队列条，并可用 updateQueue 编辑/删除/插话', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const running: CodingView = { ...coding, activeTurnId: 'turn-1', permissionMode: 'read-only' }
    const carrier = createDshTransport({ getView: async () => view(running), onView: listener => { push = listener; return () => {} }, codingAction: action })
    const stop = new AbortController()
    try {
      await carrier.ready
      // 运行中提交两条排队消息，各自带 requestId。
      expect(await carrier.rpc.call('/api', 'session/prompt', { args: { sessionId: session, requestId: 'req-a', mode: 'queue', content: [{ type: 'text', text: '排队一' }] } })).toMatchObject({ ok: true })
      expect(await carrier.rpc.call('/api', 'session/prompt', { args: { sessionId: session, requestId: 'req-b', mode: 'queue', content: [{ type: 'text', text: '排队二' }] } })).toMatchObject({ ok: true })
      // Host 快照携带队列镜像；session/projections 应把 inbox.next-turn 的 rpcId 对齐到 requestId。
      push?.(view({ ...running, queue: { items: [{ id: 'q-a', text: '排队一', lane: 'follow-up' }, { id: 'q-b', text: '排队二', lane: 'follow-up' }] } }, 2))
      const projections = await carrier.rpc.call('/api', 'session/projections', { args: { sessionId: session } }) as {
        ok: true; value: { values: { inbox?: { 'next-turn': readonly { id: string; source: { rpcId?: string } }[] } } }
      }
      expect(projections.value.values.inbox?.['next-turn'].map(row => ({ id: row.id, rpcId: row.source.rpcId }))).toEqual([
        { id: 'q-a', rpcId: 'req-a' }, { id: 'q-b', rpcId: 'req-b' },
      ])
      // 编辑：DSH 的 content 文本块 → Host 的 { type:'edit', text }。
      expect(await carrier.rpc.call('/api', 'session/updateQueue', { args: { sessionId: session, itemId: 'q-a', action: { kind: 'edit', content: [{ type: 'text', text: '排队一改' }] } } })).toMatchObject({ ok: true })
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'updateQueue', itemId: 'q-a', action: { type: 'edit', text: '排队一改' } }))
      // 删除 / 插话。
      await carrier.rpc.call('/api', 'session/updateQueue', { args: { sessionId: session, itemId: 'q-b', action: { kind: 'remove' } } })
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'updateQueue', itemId: 'q-b', action: { type: 'remove' } }))
      await carrier.rpc.call('/api', 'session/updateQueue', { args: { sessionId: session, itemId: 'q-a', action: { kind: 'steer' } } })
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'updateQueue', itemId: 'q-a', action: { type: 'steer' } }))
      stop.abort()
    } finally { stop.abort(); carrier.dispose() }
  })
  it('updateQueue 的错误码映射为失败结果，且空编辑被拒绝', async () => {
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId, queueError: 'session/steer-unavailable' as const }))
    const carrier = createDshTransport({ getView: async () => view({ ...coding, activeTurnId: 'turn-1' }), onView: () => () => {}, codingAction: action })
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', 'session/updateQueue', { args: { sessionId: session, itemId: 'q', action: { kind: 'steer' } } })).toMatchObject({ ok: false })
      action.mockClear()
      // 空文本编辑被 transport 拒绝，不会触发 Host 调用。
      expect(await carrier.rpc.call('/api', 'session/updateQueue', { args: { sessionId: session, itemId: 'q', action: { kind: 'edit', content: [{ type: 'text', text: '   ' }] } } })).toMatchObject({ ok: false })
      expect(action).not.toHaveBeenCalled()
    } finally { carrier.dispose() }
  })
  it.each(['session/steer-unavailable', 'session/queue-item-not-found'] as const)('preserves the queue race code %s for DSH', async queueError => {
    const action = vi.fn(async () => ({ sessionId: coding.sessionId, queueError }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action })
    try {
      await carrier.ready
      await expect(carrier.rpc.call('/api', 'session/updateQueue', { args: {
        sessionId: session, itemId: 'stale-row', action: { kind: 'steer' },
      } })).resolves.toMatchObject({ ok: false, error: { code: queueError, details: { itemId: 'stale-row' } } })
      expect(action).toHaveBeenCalledOnce()
    } finally { carrier.dispose() }
  })

  it('队列重建失败提示查看恢复记录，不把失败解释为已开始发送', async () => {
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {},
      codingAction: async () => ({ sessionId: coding.sessionId, queueError: 'session/update-queue-failed' as const }) })
    try {
      await carrier.ready
      const response = await carrier.rpc.call('/api', 'session/updateQueue', { args: { sessionId: session, itemId: 'q', action: { kind: 'remove' } } })
      expect(JSON.stringify(response)).toContain('恢复记录')
      expect(JSON.stringify(response)).not.toContain('已经开始发送')
    } finally { carrier.dispose() }
  })
  it('lists Agent presets and maps select failures to DSH error codes', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let current = view(coding)
    const action = vi.fn(async (input: CodingAction) => {
      if (input.kind === 'selectAgentPreset') {
        current = view({ ...coding, agentPreset: input.agentPreset }, 2)
        push?.(current)
      }
      return { sessionId: coding.sessionId }
    })
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      expect(await carrier.rpc.call('/api', 'agentPresets/list', {})).toMatchObject({ ok: true,
        value: { presets: [{ id: 'standard', isDefault: false }, { id: 'mcu', isDefault: true }, { id: 'knowledge', isDefault: false }] } })
      const selected = await carrier.rpc.call('/api', 'agentPresets/select', { args: { agentId: session, agentPreset: 'standard' } })
      expect(selected).toMatchObject({ ok: true, value: 'standard' })
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'selectAgentPreset', agentPreset: 'standard' }))
    } finally { carrier.dispose() }

    const locked = vi.fn(async () => ({ sessionId: coding.sessionId,
      agentPresetError: { code: 'agent-preset/locked' as const, message: '首轮已开始。' } }))
    const refusing = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: locked })
    try {
      expect(await refusing.rpc.call('/api', 'agentPresets/select', { args: { agentId: session, agentPreset: 'standard' } }))
        .toMatchObject({ ok: false, error: { code: 'agent-preset/locked' } })
    } finally { refusing.dispose() }
  })

  it('空白会话可沿用当前预设；切换预设走新会话动作，未知预设在本地拒绝', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let revision = 1
    let current = view(coding)
    const action = vi.fn(async (input: CodingAction) => {
      if (input.kind === 'switchSession' && input.agentPreset !== undefined) {
        revision += 1
        current = view({ ...coding, agentPreset: input.agentPreset }, revision)
        push?.(current)
      }
      return { sessionId: coding.sessionId }
    })
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      const create = (agentPreset: string) => carrier.rpc.call('/api', 'session/create', { args: { workspaceId: coding.workspaceId, sessionId: session, agentPreset } })
      expect(await create('mcu')).toMatchObject({ ok: true, value: { sessionId: session } })
      expect(await create('standard')).toMatchObject({ ok: true, value: { sessionId: session } })
      expect(await create('cordis')).toMatchObject({ ok: false })
      expect(action).toHaveBeenCalledTimes(1)
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'switchSession', agentPreset: 'standard', targetSessionId: 'same-session' }))
    } finally { carrier.dispose() }
  })
  it('waits for a pending preset selection before sending and keeps the draft when it fails', async () => {
    let release!: () => void
    const promptAction = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const action = vi.fn((input: CodingAction) => {
      if (input.kind === 'selectAgentPreset') {
        return new Promise<{ sessionId: string; agentPresetError: { code: 'agent-preset/unavailable'; message: string } }>((resolve) => {
          release = () => resolve({ sessionId: coding.sessionId,
            agentPresetError: { code: 'agent-preset/unavailable', message: '预设不可用。' } })
        })
      }
      return promptAction(input)
    })
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action })
    try {
      const selecting = carrier.rpc.call('/api', 'agentPresets/select', { args: { agentId: session, agentPreset: 'standard' } })
      await vi.waitFor(() => expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'selectAgentPreset' })))
      const prompting = carrier.rpc.call('/api', 'session/prompt', { args: { sessionId: session, requestId: 'pending-preset',
        mode: 'queue', content: [{ type: 'text', text: 'send after selection' }] } })
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(promptAction).not.toHaveBeenCalled()
      release()
      expect(await selecting).toMatchObject({ ok: false, error: { code: 'agent-preset/unavailable' } })
      expect(await prompting).toMatchObject({ ok: false })
      expect(promptAction).not.toHaveBeenCalled()
      const retry = await carrier.rpc.call('/api', 'session/prompt', { args: { sessionId: session, requestId: 'after-failed-preset',
        mode: 'queue', content: [{ type: 'text', text: 'manual retry under committed preset' }] } })
      expect(retry).toMatchObject({ ok: true })
      expect(promptAction).toHaveBeenCalledOnce()
    } finally { carrier.dispose() }
  })

  it('does not send until the selected preset is visible in a committed snapshot', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let current = view(coding)
    const promptAction = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const action = vi.fn((input: CodingAction) => input.kind === 'selectAgentPreset'
      ? Promise.resolve({ sessionId: coding.sessionId })
      : promptAction(input))
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      const selecting = carrier.rpc.call('/api', 'agentPresets/select', { args: { agentId: session, agentPreset: 'standard' } })
      await vi.waitFor(() => expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'selectAgentPreset' })))
      const prompting = carrier.rpc.call('/api', 'session/prompt', { args: { sessionId: session, requestId: 'committed-preset',
        mode: 'queue', content: [{ type: 'text', text: 'send after commit' }] } })
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(promptAction).not.toHaveBeenCalled()
      current = view({ ...coding, agentPreset: 'standard' }, 2)
      push?.(current)
      expect(await selecting).toMatchObject({ ok: true, value: 'standard' })
      expect(await prompting).toMatchObject({ ok: true })
      expect(promptAction).toHaveBeenCalledOnce()
    } finally { carrier.dispose() }
  })

  it('waits for a later view revision after creation has already switched sessions', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let current = view(coding)
    const created: CodingView = { ...coding, sessionId: 'created-session', agentPresetReusable: false }
    const action = vi.fn(async (input: CodingAction) => {
      if (input.kind !== 'createSession') return { sessionId: current.snapshot?.coding?.sessionId ?? coding.sessionId }
      current = view(created, 2)
      push?.(current)
      // The Host emits the switched view first and a second notification after
      // the action result, whose revision is already newer than the first view.
      setTimeout(() => { current = view(created, 3); push?.(current) }, 0)
      return { sessionId: 'created-session', viewRevision: 3 }
    })
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      expect(await carrier.rpc.call('/api', 'session/create', { args: { workspaceId: coding.workspaceId, agentPreset: 'mcu' } }))
        .toMatchObject({ ok: true, value: { sessionId: 'ws-a:created-session' } })
    } finally { carrier.dispose() }
  })

  it('asks the Host for the one-shot startup blank on every no-target create', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let revision = 1
    let current = view(coding)
    let creates = 0
    const action = vi.fn(async (input: CodingAction) => {
      if (input.kind !== 'createSession') return { sessionId: coding.sessionId }
      creates += 1
      if (creates === 1) return { sessionId: coding.sessionId }
      revision += 1
      current = view({ ...coding, sessionId: 'next-session', agentPresetReusable: false }, revision)
      push?.(current)
      return { sessionId: 'next-session' }
    })
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      const create = () => carrier.rpc.call('/api', 'session/create', { args: { workspaceId: coding.workspaceId, agentPreset: 'mcu' } })
      expect(await create()).toMatchObject({ ok: true, value: { sessionId: 'ws-a:same-session' } })
      expect(await create()).toMatchObject({ ok: true, value: { sessionId: 'ws-a:next-session' } })
      expect(action).toHaveBeenCalledTimes(2)
      for (const call of action.mock.calls) expect(call[0]).toMatchObject({ kind: 'createSession', reuseInitial: true })
    } finally { carrier.dispose() }
  })

  it('opens a vendor session after the Host commits its preset with no model configured', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const offline = (state: CodingView, revision: number): DesktopView => {
      const ready = view(state, revision)
      return { ...ready, snapshot: { ...ready.snapshot!, session: { mode: 'coding', status: 'idle', reason: 'model-not-configured' } } }
    }
    let current = offline({ ...coding, agentPresetReusable: false }, 1)
    const action = vi.fn(async (_input: CodingAction) => {
      current = offline({ ...coding, agentPreset: 'knowledge', agentPresetReusable: false }, 2)
      push?.(current)
      return { sessionId: coding.sessionId, viewRevision: 2 }
    })
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      const create = () => carrier.rpc.call('/api', 'session/create', { args: { workspaceId: coding.workspaceId, agentPreset: 'knowledge' } })
      expect(await create()).toMatchObject({ ok: true, value: { sessionId: session } })
      expect(await create()).toMatchObject({ ok: true, value: { sessionId: session } })
      expect(action).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'createSession', agentPreset: 'knowledge', reuseInitial: true }))
    } finally { carrier.dispose() }
  })

  it('opens a healthy member when the active preset is unavailable', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let revision = 1
    const broken = { ...coding, agentPreset: 'broken', agentPresetBroken: 'Saved Agent preset broken is unavailable.',
      sessions: [
        { id: 'same-session', name: 'Broken', agentPreset: 'broken', agentPresetBroken: 'Saved Agent preset broken is unavailable.' },
        { id: 'healthy-session', name: 'Healthy', agentPreset: 'mcu', blank: true },
      ] }
    const failed = { ...view(broken), snapshot: { ...view(broken).snapshot!, session: { mode: 'coding' as const,
      status: 'failed' as const, reason: 'agent-preset-unavailable' } } }
    let current: DesktopView = failed
    const action = vi.fn(async (input: CodingAction) => {
      if (input.kind === 'switchSession') {
        revision += 1
        current = view({ ...broken, sessionId: 'healthy-session', agentPreset: 'mcu' }, revision)
        push?.(current)
      }
      return { sessionId: input.kind === 'switchSession' ? input.targetSessionId : coding.sessionId }
    })
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      expect(await carrier.rpc.call('/api', 'session/create', { args: { workspaceId: coding.workspaceId,
        sessionId: 'ws-a:healthy-session', agentPreset: 'mcu' } }))
        .toMatchObject({ ok: true, value: { sessionId: 'ws-a:healthy-session' } })
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'switchSession', targetSessionId: 'healthy-session' }))
    } finally { carrier.dispose() }
  })

  it('does not confirm a preset selection through a replacement Host', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let release!: () => void
    let current = view(coding)
    const action = vi.fn((input: CodingAction) => input.kind === 'selectAgentPreset'
      ? new Promise<{ sessionId: string }>((resolve) => { release = () => resolve({ sessionId: coding.sessionId }) })
      : Promise.resolve({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      const selecting = carrier.rpc.call('/api', 'agentPresets/select', { args: { agentId: session, agentPreset: 'standard' } })
      await vi.waitFor(() => expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'selectAgentPreset' })))
      current = { ...view({ ...coding, agentPreset: 'standard' }, 2), hostInstanceId: 'host-2' }
      push?.(current)
      release()
      expect(await selecting).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('creates a new mcu session from a standard startup blank and never reuses a locked blank by preset', async () => {    let push: ((next: DesktopView) => void) | undefined
    let revision = 1
    let current = view({ ...coding, agentPreset: 'standard' })
    const action = vi.fn(async (input: CodingAction) => {
      if (input.kind !== 'createSession') return { sessionId: coding.sessionId }
      revision += 1
      current = view({ ...coding, sessionId: 'created-standard', agentPreset: input.agentPreset ?? 'mcu', agentPresetReusable: false }, revision)
      push?.(current)
      return { sessionId: 'created-standard' }
    })
    const first = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      expect(await first.rpc.call('/api', 'session/create', { args: { workspaceId: coding.workspaceId } }))
        .toMatchObject({ ok: true, value: { sessionId: 'ws-a:created-standard' } })
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'createSession', agentPreset: 'mcu' }))
    } finally { first.dispose() }

    action.mockClear()
    revision = 1
    current = view({ ...coding, agentPreset: 'mcu', agentPresetLocked: true, agentPresetReusable: false,
      messages: [{ id: 'used', turnId: 'used', role: 'user', state: 'complete', timestamp: 1, blocks: [{ id: 'used:0', type: 'text', text: 'used' }] }] })
    const second = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      expect(await second.rpc.call('/api', 'session/create', { args: { workspaceId: coding.workspaceId, agentPreset: 'mcu' } }))
        .toMatchObject({ ok: true, value: { sessionId: 'ws-a:created-standard' } })
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'createSession', agentPreset: 'mcu' }))
    } finally { second.dispose() }
  })

  it('reports an unavailable saved preset on a target instead of retrying without it', async () => {
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => view({ ...coding, agentPreset: 'broken',
      agentPresetBroken: 'Saved Agent preset broken is unavailable.' }), onView: () => () => {}, codingAction: action })
    try {
      expect(await carrier.rpc.call('/api', 'session/create', { args: { workspaceId: coding.workspaceId, sessionId: session } }))
        .toMatchObject({ ok: false, error: { code: 'agent-preset/unavailable' } })
      expect(await carrier.rpc.call('/api', 'session/create', { args: { workspaceId: coding.workspaceId, sessionId: session, agentPreset: 'broken' } }))
        .toMatchObject({ ok: false, error: { code: 'agent-preset/unavailable' } })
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
  it('模型目录将推理等级显示为首字母大写，只允许 Host 提供的模型和等级', async () => {
    const model = { configured: true, providerId: 'command-go', modelId: 'deepseek/deepseek-v4.1-flash', reasoningEfforts: ['off', 'low', 'high', 'max'] }
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => view({ ...coding, model }), onView: () => () => {}, codingAction: action })
    try {
      expect(await carrier.rpc.call('/api', 'session/modelCatalog', {})).toMatchObject({ ok: true, value: { groups: [{ models: [{ reasoning: { efforts: [
        { id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' },
      ] } }] }] } })
      expect(await carrier.rpc.call('/api', 'session/selectModel', { args: { sessionId: session, provider: model.providerId, model: model.modelId } })).toMatchObject({ ok: true })
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'selectModel', providerId: model.providerId, modelId: model.modelId }))
      expect(await carrier.rpc.call('/api', 'session/selectModel', { args: { sessionId: session, provider: model.providerId, model: model.modelId, reasoningEffort: 'invented' } })).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })
  it('模型可见性偏好会从选择器目录中隐藏模型，但当前模型始终保留', async () => {
    const model = { configured: true, providerId: 'keep', modelId: 'current-model', reasoningEfforts: [] }
    const carrier = createDshTransport({ getView: async () => view({ ...coding, model }), onView: () => () => {},
      getPreferences: async () => ({ developerToolsEnabled: true, uiModels: { hidden: [
        { providerId: 'hide', modelId: 'hidden-model' },
        { providerId: 'keep', modelId: 'current-model' },
      ] } }),
      providers: async () => ({ models: [
        { providerId: 'hide', providerName: 'Hide', modelId: 'hidden-model', modelName: 'Hidden', reasoningEfforts: [] },
        { providerId: 'keep', providerName: 'Keep', modelId: 'current-model', modelName: 'Current', reasoningEfforts: [] },
      ] }),
      codingAction: async () => ({ sessionId: coding.sessionId }) })
    try {
      const catalog = await carrier.rpc.call('/api', 'session/modelCatalog', {}) as { ok: boolean; value: { groups: { id: string; models: { id: string }[] }[] } }
      expect(catalog.ok).toBe(true)
      expect(catalog.value.groups.flatMap(group => group.models.map(entry => entry.id))).toEqual(['current-model'])
    } finally { carrier.dispose() }
  })

  it('当前模型菜单使用刚保存的目录档位而非上一份会话快照', async () => {
    const model = { configured: true, providerId: 'commandcode', modelId: 'deepseek/deepseek-v4.1-flash', reasoningEfforts: ['low', 'high'] }
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const args = { sessionId: session, provider: model.providerId, model: model.modelId }
    const carrier = createDshTransport({ getView: async () => view({ ...coding, model }), onView: () => () => {},
      getPreferences: async () => ({ developerToolsEnabled: true, uiModels: { hidden: [{ providerId: model.providerId, modelId: model.modelId }] } }),
      providers: async () => ({ models: [{ providerId: model.providerId, providerName: 'Command Go', modelId: model.modelId,
        modelName: 'Flash', reasoningEfforts: ['high', 'xhigh', 'max'] }] }), codingAction: action })
    try {
      expect(await carrier.rpc.call('/api', 'session/modelCatalog', {})).toMatchObject({ ok: true, value: { groups: [{ models: [{
        reasoning: { efforts: [{ id: 'high', name: 'High' }, { id: 'xhigh', name: 'Extra High' }, { id: 'max', name: 'Max' }] },
      }] }] } })
      expect(await carrier.rpc.call('/api', 'session/selectModel', { args: { ...args, reasoningEffort: 'xhigh' } })).toMatchObject({ ok: true })
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'selectModel', reasoningEffort: 'xhigh' }))
      expect(await carrier.rpc.call('/api', 'session/selectModel', { args: { ...args, reasoningEffort: 'max' } })).toMatchObject({ ok: true })
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'selectModel', reasoningEffort: 'max' }))
      expect(await carrier.rpc.call('/api', 'session/selectModel', { args: { ...args, reasoningEffort: 'low' } })).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('提供方目录未登记当前临时模型时仍保留当前模型和推理入口', async () => {
    const model = { configured: true, providerId: 'temporary', modelId: 'live-model', reasoningEfforts: ['low'] }
    const carrier = createDshTransport({ getView: async () => view({ ...coding, model }), onView: () => () => {},
      providers: async () => ({ models: [{ providerId: 'other', providerName: 'Other', modelId: 'another', modelName: 'Another', reasoningEfforts: [] }] }),
      codingAction: async () => ({ sessionId: coding.sessionId }) })
    try {
      expect(await carrier.rpc.call('/api', 'session/modelCatalog', {})).toMatchObject({ ok: true, value: {
        groups: expect.arrayContaining([expect.objectContaining({ id: 'temporary', models: [expect.objectContaining({ id: 'live-model' })] })]),
      } })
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
    let current: DesktopView
    const updatedAt = Date.UTC(2026, 10, 12, 9)
    const summaries = [{ id: 'desktop-session', name: 'A history', blank: false, createdAt: updatedAt - 1000, updatedAt }]
    const first = { ...coding, sessionId: 'desktop-session', sessions: summaries }
    const second = { ...first, workspaceId: 'ws-b', workspaceRoot: 'C:/b', sessions: [{ ...summaries[0]!, name: 'B history' }] }
    current = view(first)
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: second.sessionId }))
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} },
      codingAction: action, listWorkspaces: async () => [
        { workspaceId: first.workspaceId, path: first.workspaceRoot, title: 'a', sessions: first.sessions },
        { workspaceId: second.workspaceId, path: second.workspaceRoot, title: 'b', sessions: second.sessions },
      ], openWorkspace: async () => {
        current = { ...view(second, 2), hostInstanceId: 'host-b' }
        push?.(current)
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

  it('publishes a newly registered project on the existing workspace stream and can open its first session', async () => {
    const nextProject = { ...coding, workspaceId: 'ws-b', workspaceRoot: 'D:/Project/B', sessionId: 'desktop-session' }
    const first = { workspaceId: coding.workspaceId, path: coding.workspaceRoot, title: 'a' }
    const workspaces = [first]
    let current = view(coding)
    let push: ((next: DesktopView) => void) | undefined
    const carrier = createDshTransport({ getView: async () => current,
      onView: listener => { push = listener; return () => {} }, listWorkspaces: async () => workspaces,
      codingAction: async (input: CodingAction) => input.kind === 'createSession'
        ? { sessionId: 'desktop-session' } : { sessionId: coding.sessionId },
    })
    const stop = new AbortController()
    try {
      const stream = carrier.rpc.open('/api', 'workspace/follow', {}, AbortSignal.any([stop.signal, AbortSignal.timeout(2_000)]))
      expect((await stream.next()).value).toMatchObject({ type: 'baseline', value: { items: [first] } })

      // The platform opens the directory through Main. This does not call the DSH workspace/create endpoint.
      const second = { workspaceId: 'ws-b', path: 'D:/Project/B', title: 'B' }
      workspaces.push(second)
      current = { ...view(nextProject, 2), hostInstanceId: 'host-b' }
      push?.(current)

      expect((await stream.next()).value).toMatchObject({ type: 'replace', value: { items: [first,
        { ...second, sessionIds: ['ws-b:desktop-session'] },
      ] } })
      const create = await carrier.rpc.call('/api', 'session/create', { args: { workspaceId: 'ws-b' } })
      expect(create).toMatchObject({ ok: true, value: { sessionId: 'ws-b:desktop-session' } })
      const follow = carrier.rpc.open('/api', 'session/follow', {
        args: { address: { kind: 'session', sessionId: 'ws-b:desktop-session' }, activate: true },
      }, stop.signal)
      expect((await follow.next()).value).toMatchObject({ type: 'snapshot', header: { cwd: 'D:/Project/B' } })
    } finally { stop.abort(); carrier.dispose() }
  })

  it('keeps the registered title on membership updates before and after a rename', async () => {
    const workspace = { workspaceId: coding.workspaceId, path: coding.workspaceRoot, title: 'Custom project' }
    let push: ((next: DesktopView) => void) | undefined
    const listWorkspaces = vi.fn(async () => [{ ...workspace }])
    const carrier = createDshTransport({ getView: async () => view(coding),
      onView: listener => { push = listener; return () => {} }, listWorkspaces,
      renameWorkspace: async (_workspaceId, title) => ({ ...workspace, title: workspace.title = title.trim() }),
      codingAction: async () => ({ sessionId: coding.sessionId }) })
    const stop = new AbortController()
    try {
      const stream = carrier.rpc.open('/api', 'workspace/follow', {}, AbortSignal.any([stop.signal, AbortSignal.timeout(2_000)]))
      expect((await stream.next()).value).toMatchObject({ type: 'baseline', value: { items: [workspace] } })
      const sessions = [{ id: coding.sessionId, name: 'First' }, { id: 'second', name: 'Second' }]
      push?.(view({ ...coding, sessions }, 2))
      expect((await stream.next()).value).toMatchObject({ type: 'upsert', workspace: {
        ...workspace, sessionIds: [session, 'ws-a:second'],
      } })
      expect(listWorkspaces).toHaveBeenCalledOnce()
      expect(await carrier.rpc.call('/api', 'workspace/rename', { args: { workspaceId: coding.workspaceId, title: ' Renamed project ' } }))
        .toMatchObject({ ok: true, value: { workspace: { title: 'Renamed project' } } })
      const reads = listWorkspaces.mock.calls.length
      push?.(view({ ...coding, sessions: [...sessions, { id: 'third', name: 'Third' }] }, 3))
      expect((await stream.next()).value).toMatchObject({ type: 'upsert', workspace: {
        ...workspace, title: 'Renamed project', sessionIds: [session, 'ws-a:second', 'ws-a:third'],
      } })
      expect(listWorkspaces).toHaveBeenCalledTimes(reads)
    } finally { stop.abort(); carrier.dispose() }
  })

  it('shares the catalog across streams and uses the live Host membership without rereading it', async () => {
    const workspace = { workspaceId: coding.workspaceId, path: coding.workspaceRoot, title: 'A',
      sessions: [{ id: coding.sessionId, name: 'Current' }] }
    const listWorkspaces = vi.fn(async () => [workspace, { workspaceId: 'ws-b', path: 'C:/b', title: 'B',
      sessions: [{ id: 'saved', name: 'Saved' }] }])
    let push: ((next: DesktopView) => void) | undefined
    const carrier = createDshTransport({ getView: async () => view(coding),
      onView: listener => { push = listener; return () => {} }, listWorkspaces,
      getSessionStates: async () => ({ pinnedSessionIds: [], archivedSessionIds: [] }),
      setSessionState: async () => ({ pinnedSessionIds: [], archivedSessionIds: [] }),
      codingAction: async () => ({ sessionId: coding.sessionId }) })
    const stop = new AbortController()
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(2_000)])
    try {
      const access = carrier.rpc.open('/api', 'remoteAccess/follow', {}, signal)
      const workspaces = carrier.rpc.open('/api', 'workspace/follow', {}, signal)
      const control = carrier.rpc.open('/api', 'session/control', {}, signal)
      const [accessBaseline] = await Promise.all([access.next(), workspaces.next(), control.next()])
      expect(accessBaseline.value).toMatchObject({ type: 'baseline', grants: expect.arrayContaining([
        { resource: { kind: 'session', id: 'ws-b:saved' }, actions: expect.arrayContaining(['workspace/pinSession']) },
      ]) })
      expect.soft(listWorkspaces).toHaveBeenCalledOnce()
      const update = access.next()
      void update.catch(() => {})
      for (let revision = 2; revision < 7; revision += 1) {
        push?.(view(coding, revision))
        await new Promise<void>(resolve => setImmediate(resolve))
      }
      expect.soft(listWorkspaces).toHaveBeenCalledOnce()
      push?.(view({ ...coding, sessions: [...workspace.sessions, { id: 'new', name: 'New' }] }, 7))
      expect((await update).value).toMatchObject({ type: 'upsert', grant: {
        resource: { kind: 'session', id: 'ws-a:new' }, actions: expect.arrayContaining(['workspace/pinSession']),
      } })
      expect((await workspaces.next()).value).toMatchObject({ type: 'upsert', workspace: { sessionIds: [session, 'ws-a:new'] } })
      expect(listWorkspaces).toHaveBeenCalledOnce()
    } finally { stop.abort(); carrier.dispose() }
  })

  it('refreshes both catalog streams on registration change without requiring a new Host view', async () => {
    const first = { workspaceId: coding.workspaceId, path: coding.workspaceRoot, title: 'A' }
    const second = { workspaceId: 'ws-b', path: 'C:/b', title: 'B' }
    const entries = [first, second]
    let changed: (() => void) | undefined
    const off = vi.fn()
    const listWorkspaces = vi.fn(async () => [...entries])
    const bridge = { getView: async () => view(coding), onView: () => () => {}, listWorkspaces,
      onWorkspaceCatalogChanged: (listener: () => void) => { changed = listener; return off },
      codingAction: async () => ({ sessionId: coding.sessionId }) }
    const carrier = createDshTransport(bridge)
    const stop = new AbortController()
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(2_000)])
    try {
      const access = carrier.rpc.open('/api', 'remoteAccess/follow', {}, signal)
      const workspaces = carrier.rpc.open('/api', 'workspace/follow', {}, signal)
      const [accessBaseline] = await Promise.all([access.next(), workspaces.next()])
      expect(accessBaseline.value).toMatchObject({ type: 'baseline', grants: expect.arrayContaining([
        { resource: { kind: 'workspace', id: second.workspaceId }, actions: ['session/create'] },
      ]) })
      entries.pop()
      changed?.()
      const [accessUpdate, workspaceUpdate] = await Promise.all([access.next(), workspaces.next()])
      expect(accessUpdate.value).toEqual({ type: 'remove', resource: { kind: 'workspace', id: second.workspaceId } })
      expect(workspaceUpdate.value).toMatchObject({ type: 'replace', value: { items: [first] } })
      expect(listWorkspaces).toHaveBeenCalledTimes(2)
    } finally { stop.abort(); carrier.dispose() }
    expect(off).toHaveBeenCalledOnce()
  })

  it('discards a catalog response invalidated while its disk read was pending', async () => {
    const first = { workspaceId: coding.workspaceId, path: coding.workspaceRoot, title: 'Current' }
    const removed = { workspaceId: 'ws-removed', path: 'C:/removed', title: 'Removed' }
    let changed: (() => void) | undefined
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const listWorkspaces = vi.fn(async () => [first]).mockImplementationOnce(async () => {
      await pending
      return [first, removed]
    })
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, listWorkspaces,
      onWorkspaceCatalogChanged: listener => { changed = listener; return () => {} },
      codingAction: async () => ({ sessionId: coding.sessionId }) })
    const stop = new AbortController()
    try {
      const workspaces = carrier.rpc.open('/api', 'workspace/follow', {}, stop.signal)
      const baseline = workspaces.next()
      await vi.waitFor(() => expect(listWorkspaces).toHaveBeenCalledOnce())
      changed?.()
      release()
      expect((await baseline).value).toMatchObject({ type: 'baseline', value: { items: [first] } })
      expect(listWorkspaces).toHaveBeenCalledTimes(2)
    } finally { release(); stop.abort(); carrier.dispose() }
  })

  it('publishes workspace rename and delete actions for every registered workspace', async () => {
    type WorkspaceRow = { workspaceId: string; path: string; title: string; sessions?: { id: string; name: string }[]; detached?: boolean }
    const workspaces: WorkspaceRow[] = [
      { workspaceId: coding.workspaceId, path: coding.workspaceRoot, title: 'a' },
      { workspaceId: 'ws-b', path: 'C:/b', title: 'b', sessions: [] },
    ]
    const renameWorkspace = vi.fn(async (workspaceId: string, title: string) => {
      const index = workspaces.findIndex(item => item.workspaceId === workspaceId)
      if (index < 0) throw new Error('Workspace is unavailable')
      workspaces[index] = { ...workspaces[index]!, title }
      return workspaces[index]!
    })
    const deleteWorkspace = vi.fn(async (workspaceId: string) => {
      const index = workspaces.findIndex(item => item.workspaceId === workspaceId)
      if (index < 0) return false
      workspaces[index] = { ...workspaces[index]!, detached: true }
      return true
    })
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {},
      listWorkspaces: async () => workspaces, renameWorkspace, deleteWorkspace,
      codingAction: async () => ({ sessionId: coding.sessionId }) })
    const stop = new AbortController()
    try {
      const access = carrier.rpc.open('/api', 'remoteAccess/follow', {}, stop.signal)
      const baseline = await access.next()
      expect(baseline.value).toMatchObject({ type: 'baseline', grants: expect.arrayContaining([
        { resource: { kind: 'workspace', id: 'ws-a' }, actions: expect.arrayContaining(['workspace/rename', 'workspace/delete']) },
        { resource: { kind: 'workspace', id: 'ws-b' }, actions: expect.arrayContaining(['workspace/rename', 'workspace/delete']) },
      ]) })
      expect(await carrier.rpc.call('/api', 'workspace/rename', { args: { workspaceId: 'ws-b', title: 'B renamed' } }))
        .toMatchObject({ ok: true, value: { workspace: { workspaceId: 'ws-b', title: 'B renamed' } } })
      expect(renameWorkspace).toHaveBeenCalledExactlyOnceWith('ws-b', 'B renamed')
      expect(await carrier.rpc.call('/api', 'workspace/rename', { args: { workspaceId: 'ws-unknown', title: 'bad' } })).toMatchObject({ ok: false })
      expect(renameWorkspace).toHaveBeenCalledOnce()
      expect(await carrier.rpc.call('/api', 'workspace/delete', { args: { workspaceId: 'ws-a' } }))
        .toMatchObject({ ok: true, value: { deleted: true } })
      expect(await carrier.rpc.call('/api', 'workspace/delete', { args: { workspaceId: 'ws-b' } }))
        .toMatchObject({ ok: true, value: { deleted: true } })
      expect(deleteWorkspace).toHaveBeenNthCalledWith(1, 'ws-a')
      expect(deleteWorkspace).toHaveBeenNthCalledWith(2, 'ws-b')
      expect(await carrier.rpc.call('/api', 'workspace/delete', { args: { workspaceId: 'ws-b' } })).toMatchObject({ ok: false })
      const updated = carrier.rpc.open('/api', 'workspace/follow', {}, stop.signal)
      expect((await updated.next()).value).toMatchObject({ type: 'baseline', value: { items: [] } })
      await updated.return(undefined)
    } finally { stop.abort(); carrier.dispose() }
  })

  it('hides unavailable workspace registrations from the DSH workspace list', async () => {
    const entries = [
      { workspaceId: 'ws-missing', path: 'C:/missing', title: 'Missing', unavailable: true },
      { workspaceId: 'ws-b', path: 'C:/b', title: 'B', sessions: [] },
    ]
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {},
      listWorkspaces: async () => entries, codingAction: async () => ({ sessionId: coding.sessionId }) })
    const stop = new AbortController()
    try {
      const stream = carrier.rpc.open('/api', 'workspace/follow', {}, stop.signal)
      const frame = (await stream.next()).value as { type: string; value: { items: { workspaceId: string }[] } }
      expect(frame.type).toBe('baseline')
      expect(frame.value.items.map(item => item.workspaceId)).toEqual(['ws-b', 'ws-a'])
      await stream.return(undefined)
    } finally { stop.abort(); carrier.dispose() }
  })

  it('deletes a session only after the Host accepts the active workspace request', async () => {
    const deleteSession = vi.fn(async () => true)
    const workspaces = [{ workspaceId: 'ws-a', path: 'C:/a', title: 'A',
      sessions: [{ id: 'same-session', name: 'Current' }, { id: 'removed-session', name: 'Removed' }] }]
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {},
      listWorkspaces: async () => workspaces, deleteSession, codingAction: async () => ({ sessionId: coding.sessionId }) })
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', 'session/delete', { args: { sessionId: 'ws-a:removed-session' } }))
        .toMatchObject({ ok: true, value: { deleted: true } })
      expect(deleteSession).toHaveBeenCalledExactlyOnceWith('ws-a:removed-session')
      deleteSession.mockResolvedValueOnce(false)
      expect(await carrier.rpc.call('/api', 'session/delete', { args: { sessionId: 'ws-a:removed-session' } }))
        .toMatchObject({ ok: false, error: { message: expect.stringContaining('无法删除该会话') } })
    } finally { carrier.dispose() }
  })

  it('does not retire cached sessions when switching to another workspace', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const first = { ...coding, sessions: [{ id: 'same-session', name: 'A current' }] }
    const second = { ...coding, workspaceId: 'ws-b', workspaceRoot: 'C:/b', sessions: [{ id: 'b-session', name: 'B current' }] }
    const carrier = createDshTransport({
      getView: async () => view(first),
      onView: listener => { push = listener; return () => {} },
      codingAction: async () => ({ sessionId: first.sessionId }),
    })
    const stop = new AbortController()
    try {
      const events = carrier.rpc.open('/api', '$events', {}, stop.signal)
      expect((await events.next()).value).toMatchObject({ type: 'ready' })
      push?.(view(second, 2))
      const names: string[] = []
      for (let attempt = 0; attempt < 20 && names.length === 0; attempt += 1) {
        const frame = (await events.next()).value as { event?: string; args?: unknown[] }
        if (frame.event === 'api-session/removed' && frame.args?.[0] === 'ws-a:same-session') names.push('removed-a')
        if (frame.event === 'api-session/added' && (frame.args?.[0] as { sessionId?: string } | undefined)?.sessionId === 'ws-b:b-session') names.push('added-b')
      }
      expect(names).toEqual(['added-b'])
    } finally { stop.abort(); carrier.dispose() }
  })

  it('retires session rows that disappear from the active workspace', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const sessions = [{ id: 'same-session', name: 'Current' }, { id: 'removed-session', name: 'Removed' }]
    const carrier = createDshTransport({
      getView: async () => view({ ...coding, sessions }),
      onView: listener => { push = listener; return () => {} },
      codingAction: async () => ({ sessionId: coding.sessionId }),
    })
    const stop = new AbortController()
    try {
      const events = carrier.rpc.open('/api', '$events', {}, stop.signal)
      expect((await events.next()).value).toMatchObject({ type: 'ready' })
      push?.(view({ ...coding, sessions: [sessions[0]!] }, 2))
      let removed: unknown
      for (let attempt = 0; attempt < 20 && removed === undefined; attempt += 1) {
        const frame = (await events.next()).value as { event?: string; args?: unknown }
        if (frame.event === 'api-session/removed') removed = frame
      }
      expect(removed).toMatchObject({ args: ['ws-a:removed-session'] })
    } finally { stop.abort(); carrier.dispose() }
  })

  it('separates the default session of two workspaces and rejects requests from the previous one', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let current: DesktopView
    const first = { ...coding, sessionId: 'desktop-session' }
    const second = { ...first, workspaceId: 'ws-b', workspaceRoot: 'C:/b' }
    current = view(first)
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: second.sessionId }))
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} },
      codingAction: action, openWorkspace: async () => {
        current = { ...view(second, 2), hostInstanceId: 'host-b' }
        push?.(current)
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

  it('切换工作区时忽略旧工程的空白复用 ID，并在目标工程创建会话', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let current = view(coding)
    const second = { ...coding, workspaceId: 'ws-b', workspaceRoot: 'C:/b', sessions: [{ id: 'desktop-session', name: 'B current' }],
      messages: [{ id: 'b-user', turnId: 'b-user', role: 'user' as const, state: 'complete' as const, timestamp: 1, blocks: [{ id: 'b-user:0', type: 'text' as const, text: 'existing' }] }] }
    const action = vi.fn(async (input: CodingAction) => {
      push?.({ ...view({ ...second, sessionId: 'created-session' }, 3), hostInstanceId: 'host-b' })
      return { sessionId: input.kind === 'createSession' ? 'created-session' : second.sessionId, viewRevision: 3 }
    })
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} }, codingAction: action,
      openWorkspace: async () => {
        current = { ...view(second, 2), hostInstanceId: 'host-b' }
        return { workspaceId: second.workspaceId }
      } })
    try {
      const result = await carrier.rpc.call('/api', 'session/create', { args: { workspaceId: second.workspaceId, sessionId: session } })
      expect(result).toMatchObject({ ok: true, value: { sessionId: 'ws-b:created-session' } })
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'createSession', context: expect.objectContaining({ workspaceId: 'ws-b' }) }))
    } finally { carrier.dispose() }
  })

  it('activates another registered workspace before following one of its saved sessions', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let current = view(coding)
    const second = { ...coding, workspaceId: 'ws-b', workspaceRoot: 'C:/b', sessionId: 'desktop-session',
      sessions: [{ id: 'desktop-session', name: 'B current' }, { id: 'saved', name: 'B saved' }] }
    const open = vi.fn(async ({ targetSessionId }: { targetSessionId?: string }) => {
      current = view({ ...second, sessionId: targetSessionId ?? second.sessionId }, 2, 'host-b')
      push?.(current)
      return { workspaceId: second.workspaceId }
    })
    const action = vi.fn()
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} },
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
      expect(open).toHaveBeenCalledExactlyOnceWith({ context: { hostInstanceId: 'host', workspaceId: coding.workspaceId, sessionId: coding.sessionId },
        workspaceId: second.workspaceId, targetSessionId: 'saved' })
      expect(action).not.toHaveBeenCalled()
    } finally { stop.abort(); carrier.dispose() }
  })

  it('stops the originating follow when Main opens the target in another window', async () => {
    const getView = vi.fn(async () => view(coding))
    const openWorkspace = vi.fn(async () => ({ workspaceId: 'ws-b', openedInOtherWindow: true as const }))
    const codingAction = vi.fn()
    const carrier = createDshTransport({ getView, onView: () => () => {}, codingAction, openWorkspace,
      listWorkspaces: async () => [{ workspaceId: 'ws-b', title: 'Other project', path: 'C:/b', sessions: [{ id: 'saved', name: 'Saved' }] }],
    })
    const stop = new AbortController()
    try {
      const stream = carrier.rpc.open('/api', 'session/follow', { args: {
        address: { kind: 'session', sessionId: 'ws-b:saved' }, activate: true,
      } }, stop.signal)
      await expect(stream.next()).rejects.toMatchObject({ dshRemoteStreamFailure: { code: 'workspace/opened-in-other-window' } })
      expect(openWorkspace).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspaceId: 'ws-b', targetSessionId: 'saved' }))
      expect(getView).toHaveBeenCalledTimes(2)
      expect(codingAction).not.toHaveBeenCalled()
    } finally { stop.abort(); carrier.dispose() }
  })

  it('does not switch the active session for a passive follow of a saved session', async () => {
    const current = { ...coding, sessions: [
      { id: coding.sessionId, name: 'Current' },
      { id: 'saved-session', name: 'Saved' },
    ] }
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const disk = projectJournalMessages(longHistory().messages)
    const throughSeq = disk.length - 1
    let releasePage!: () => void
    const pendingPage = new Promise<void>(resolve => { releasePage = resolve })
    const query = vi.fn(async (input: CodingQuery) => {
      if (input.kind !== 'history' || input.workspaceId !== 'ws-a' || input.sessionId !== 'saved-session') throw new Error('wrong scope')
      if (input.beforeSeq !== undefined) await pendingPage
      const before = input.beforeSeq ?? disk.length
      const first = Math.max(0, before - 100)
      return { kind: 'history' as const, records: disk.slice(first, before), throughSeq,
        cursor: 'disk-cursor', generation: 'disk-generation', hasMore: first > 0 }
    })
    const openWorkspace = vi.fn(async () => ({ workspaceId: 'ws-a' }))
    const carrier = createDshTransport({ getView: async () => view(current), onView: () => () => {}, codingAction: action,
      codingQuery: query, openWorkspace })
    const stop = new AbortController()
    const other = new AbortController()
    const address = { kind: 'session', sessionId: 'ws-a:saved-session' }
    const open = (signal: AbortSignal) => carrier.rpc.open('/api', 'session/follow', { args: { address, activate: false } }, signal)
    try {
      const first = open(stop.signal)
      const second = open(other.signal)
      expect((await first.next()).value).toMatchObject({ type: 'snapshot', header: { id: address.sessionId }, cursor: throughSeq, records: disk.slice(-100) })
      expect((await second.next()).value).toMatchObject({ type: 'snapshot', cursor: throughSeq })
      const older = carrier.rpc.call('/api', 'session/page', { args: {
        address, beforeSeq: disk.length - 100, throughSeq, generation: 'disk-generation',
      } })
      await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(3))
      await second.return?.(undefined)
      releasePage()
      expect(await older).toMatchObject({ ok: true, value: { records: disk.slice(-200, -100), generation: 'disk-generation' } })
      expect(query).toHaveBeenLastCalledWith(expect.objectContaining({ generation: 'disk-generation', throughSeq, beforeSeq: disk.length - 100 }))
      expect(await carrier.rpc.call('/api', 'session/prompt', { args: {
        sessionId: address.sessionId, mode: 'queue', requestId: 'readonly', content: [{ type: 'text', text: 'no' }],
      } })).toMatchObject({ ok: false })
      expect(action).not.toHaveBeenCalled()
      expect(openWorkspace).not.toHaveBeenCalled()
    } finally { releasePage(); stop.abort(); other.abort(); carrier.dispose() }
  })

  it('opens and pages another workspace from the DSH read-only history command', async () => {
    const source = (path: string) => './vendor/dsh-frontend/source/' + path
    const bundle = await build({ stdin: { contents: `
      export { ClientSessions } from '${source('packages/api/session-controller/src/client/sessions/service.ts')}';
      export { RemoteStream } from '${source('packages/api/gateway/src/client/remote-stream.ts')}';
      export { Context } from '@deepseek-ai/cordis';
    `, resolveDir: process.cwd() }, bundle: true, write: false, platform: 'node', format: 'esm', alias: {
      ...Object.fromEntries(Object.entries(dshManifest.aliases).map(([name, path]) => [name, source(path)])),
      '@deepseek-ai/dsh-api-gateway/client': source('packages/api/gateway/src/client/index.ts'),
    } })
    const { ClientSessions, RemoteStream, Context } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0]!.text).toString('base64'))
    const disk = projectJournalMessages(longHistory().messages)
    const throughSeq = disk.length - 1
    const saved = 'ws-b:saved'
    const action = vi.fn(async () => ({ sessionId: coding.sessionId }))
    const switchWorkspace = vi.fn(async () => ({ workspaceId: 'ws-b' }))
    const query = vi.fn(async (input: CodingQuery) => {
      if (input.kind !== 'history' || input.workspaceId !== 'ws-b' || input.sessionId !== 'saved') throw new Error('wrong scope')
      const before = input.beforeSeq ?? disk.length
      return { kind: 'history' as const, records: disk.slice(Math.max(0, before - 100), before), throughSeq,
        cursor: 'saved', generation: 'saved-generation', hasMore: before > 100 }
    })
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action,
      codingQuery: query, openWorkspace: switchWorkspace,
      listWorkspaces: async () => [{ workspaceId: 'ws-b', path: 'C:/b', title: 'B', sessions: [{ id: 'saved', name: 'Saved' }] }] })
    const ctx = new Context()
    const follow = vi.fn((args: unknown, signal: AbortSignal) => carrier.rpc.open('/api', 'session/follow', { args }, signal))
    const page = vi.fn((args: unknown, signal: AbortSignal) => carrier.rpc.call('/api', 'session/page', { args }, signal))
    const client = new ClientSessions(ctx, {
      $stream: (options: object) => new RemoteStream({ generation: { getSnapshot: () => ({}) } }, options),
      session: { follow, page },
    })
    const publish = vi.fn()
    const failed = vi.fn()
    const history = client.previewHistory(saved, { publish, failed })
    try {
      await history.open({ maxMessages: 100 })
      expect(follow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ activate: false }), expect.any(AbortSignal))
      expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'replace', entries: disk.slice(-100), hasMore: true }))
      await history.prepend({ maxMessages: 100, beforeSeq: disk.length - 100 })
      expect(page).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ throughSeq, generation: 'saved-generation' }), expect.any(AbortSignal))
      expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'prepend', entries: disk.slice(-200, -100) }))
      expect(switchWorkspace).not.toHaveBeenCalled()
      expect(action).not.toHaveBeenCalled()
      expect(failed).not.toHaveBeenCalled()
    } finally { await history.dispose(); await ctx.fiber.dispose(); carrier.dispose() }
  })

  it('renames catalogued inactive sessions without following them or changing workspace', async () => {
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const renameSavedSession = vi.fn(async () => true)
    const openWorkspace = vi.fn(async () => ({ workspaceId: 'ws-b' }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action,
      renameSavedSession, openWorkspace, getSessionStates: async () => ({ pinnedSessionIds: [], archivedSessionIds: ['ws-b:archived'] }),
      listWorkspaces: async () => [{ workspaceId: 'ws-a', path: 'C:/a', title: 'A', sessions: [
        { id: coding.sessionId, name: 'Active' }, { id: 'saved', name: 'Saved A' },
      ] }, { workspaceId: 'ws-b', path: 'C:/b', title: 'B', sessions: [
        { id: coding.sessionId, name: 'Saved B' }, { id: 'archived', name: 'Archived' },
      ] }] })
    const stop = new AbortController()
    const rename = (id: string, title: string) => carrier.rpc.call('/api', 'session/rename', { args: { sessionId: id, title } })
    try {
      const access = carrier.rpc.open('/api', 'remoteAccess/follow', {}, stop.signal)
      expect((await access.next()).value).toMatchObject({ grants: expect.arrayContaining([
        { resource: { kind: 'session', id: 'ws-a:saved' }, actions: ['session/rename'] },
        { resource: { kind: 'session', id: `ws-b:${coding.sessionId}` }, actions: ['session/rename'] },
        { resource: { kind: 'session', id: 'ws-b:archived' }, actions: [] },
      ]) })
      expect(await rename('ws-a:saved', '  New\nA  ')).toMatchObject({ ok: true, value: { title: 'New A' } })
      expect(action).toHaveBeenCalledExactlyOnceWith({ kind: 'renameSession', context: {
        hostInstanceId: 'host', workspaceId: 'ws-a', sessionId: coding.sessionId,
      }, targetSessionId: 'saved', name: 'New A' })
      expect(await rename(`ws-b:${coding.sessionId}`, ' New B ')).toMatchObject({ ok: true, value: { title: 'New B' } })
      expect(renameSavedSession).toHaveBeenCalledExactlyOnceWith({ context: {
        hostInstanceId: 'host', workspaceId: 'ws-a', sessionId: coding.sessionId,
      }, workspaceId: 'ws-b', sessionId: coding.sessionId, name: 'New B' })
      expect(await rename('ws-b:missing', 'no')).toMatchObject({ ok: false })
      expect(await rename('ws-b:archived', 'no')).toMatchObject({ ok: false })
      expect(openWorkspace).not.toHaveBeenCalled()
    } finally { stop.abort(); carrier.dispose() }
  })

  it('updates archive visibility and rename grants when another window changes session state', async () => {
    const saved = 'ws-a:saved'
    let accept: ((state: SessionStateSnapshot) => void) | undefined
    const current = { ...coding, sessions: [{ id: coding.sessionId, name: 'Active' }, { id: 'saved', name: 'Saved' }] }
    const mutate = vi.fn(async () => ({ code: 'workspace/session-archived' as const }))
    const carrier = createDshTransport({ getView: async () => view(current), onView: () => () => {},
      codingAction: async () => ({ sessionId: coding.sessionId }),
      getSessionStates: async () => ({ archivedSessionIds: [], pinnedSessionIds: [] }),
      onSessionStateChanged: listener => { accept = listener; return () => { accept = undefined } },
      setSessionState: mutate })
    const stop = new AbortController()
    try {
      const workspace = carrier.rpc.open('/api', 'workspace/follow', {}, stop.signal)
      const access = carrier.rpc.open('/api', 'remoteAccess/follow', {}, stop.signal)
      expect((await workspace.next()).value).toMatchObject({ type: 'baseline', value: { archivedSessionIds: [] } })
      expect((await access.next()).value).toMatchObject({ grants: expect.arrayContaining([
        expect.objectContaining({ resource: { kind: 'session', id: saved }, actions: expect.arrayContaining(['session/rename']) }),
      ]) })
      const pin = () => carrier.rpc.call('/api', 'workspace/pinSession', { args: { sessionId: saved } })
      expect(await pin()).toMatchObject({ ok: false })
      accept?.({ archivedSessionIds: [saved], pinnedSessionIds: [] })
      expect((await workspace.next()).value).toEqual({ type: 'archived', archivedSessionIds: [saved] })
      expect((await access.next()).value).toMatchObject({ type: 'upsert', grant: {
        resource: { kind: 'session', id: saved }, actions: expect.not.arrayContaining(['session/rename']),
      } })
      expect(await pin()).toMatchObject({ ok: false })
      expect(mutate).toHaveBeenCalledOnce()
    } finally { stop.abort(); carrier.dispose() }
  })

  it('shows and pages saved history before the target Host is ready, then follows its live journal', async () => {
    const second = { ...longHistory(), workspaceId: 'ws-b', workspaceRoot: 'C:/b', sessionId: 'saved',
      sessions: [{ id: 'saved', name: 'Saved', createdAt: 1 }] }
    const disk = projectJournalMessages(second.messages)
    // Recovery may produce a different tail and even a lower cursor at activation.
    const ready = boundedView(second, disk.slice(0, -1))
    let current = view(coding)
    let push: ((next: DesktopView) => void) | undefined
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const open = vi.fn(async () => {
      await pending
      current = view(ready, 2, 'host-b')
      return { workspaceId: second.workspaceId }
    })
    const mutate = vi.fn(async () => ({ sessionId: 'saved' }))
    const query = vi.fn(async (input: CodingQuery) => {
      if (input.kind !== 'history' || input.workspaceId !== 'ws-b' || input.sessionId !== 'saved') throw new Error('wrong history scope')
      const throughSeq = disk.length - 1
      const before = input.beforeSeq ?? disk.length
      const first = Math.max(0, before - 100)
      return { kind: 'history' as const, records: disk.slice(first, before), throughSeq,
        cursor: 'disk-cursor', generation: 'disk-generation', hasMore: first > 0 }
    })
    const listWorkspaces = vi.fn(async () => [{ workspaceId: 'ws-b', path: second.workspaceRoot, title: 'b', sessions: second.sessions }])
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} },
      codingAction: mutate, codingQuery: query, openWorkspace: open,
      listWorkspaces })
    const stop = new AbortController()
    const address = { kind: 'session', sessionId: 'ws-b:saved' }
    const follow = carrier.rpc.open('/api', 'session/follow', { args: { address, activate: true } }, stop.signal)
    try {
      const catalog = carrier.rpc.open('/api', 'workspace/follow', {}, stop.signal)
      expect((await catalog.next()).value).toMatchObject({ type: 'baseline' })
      let first: unknown
      const opening = follow.next().then(frame => { first = frame.value }, (error: unknown) => { first = error })
      await vi.waitFor(() => expect(first).toBeDefined(), { timeout: 500 })
      await opening
      expect(listWorkspaces).toHaveBeenCalledOnce()
      expect(first).toMatchObject({
        type: 'snapshot', localHistoryPreview: true, header: { id: address.sessionId, cwd: second.workspaceRoot },
        cursor: disk.length - 1, records: disk.slice(-100), hasMore: true,
      })
      await vi.waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith({
        context: { hostInstanceId: 'host', workspaceId: 'ws-a', sessionId: coding.sessionId },
        workspaceId: 'ws-b', targetSessionId: 'saved',
      }))
      const beforeSeq = disk.length - 100
      expect(await carrier.rpc.call('/api', 'session/page', { args: { address, beforeSeq, throughSeq: disk.length - 1, maxMessages: 500 } }))
        .toMatchObject({ ok: true, value: { records: disk.slice(beforeSeq - 100, beforeSeq), cursor: disk.length - 1 } })
      expect(query).toHaveBeenLastCalledWith(expect.objectContaining({ generation: 'disk-generation', throughSeq: disk.length - 1, beforeSeq }))
      expect(await carrier.rpc.call('/api', 'session/prompt', { args: {
        sessionId: address.sessionId, requestId: 'draft', mode: 'queue', content: [{ type: 'text', text: '保留草稿' }],
      } })).toMatchObject({ ok: false })
      expect(mutate).not.toHaveBeenCalled()
      release()
      expect((await follow.next()).value).toMatchObject({
        type: 'snapshot', cursor: disk.length - 2, records: ready.journal!.records,
      })
      expect(await carrier.rpc.call('/api', 'session/page', { args: {
        address, beforeSeq, throughSeq: disk.length - 1, generation: 'disk-generation',
      } })).toMatchObject({ ok: true, value: { records: disk.slice(beforeSeq - 100, beforeSeq) } })
      current = view(boundedView(second, disk), 3, 'host-b')
      push?.(current)
      expect((await follow.next()).value).toEqual(disk.at(-1))
    } finally { release(); stop.abort(); carrier.dispose() }
  })

  it.each(['workspace/busy', 'session/inactive'] as const)('refreshes the Host context after %s before switching the selected session', async code => {
    const sessions = [{ id: coding.sessionId, name: 'Open' }, { id: 'saved', name: 'Saved' }]
    let current = view({ ...coding, sessions })
    let push: ((next: DesktopView) => void) | undefined
    const action = vi.fn(async (input: CodingAction) => {
      if (input.kind !== 'switchSession') throw new Error('Unexpected action')
      if (input.context.hostInstanceId === 'host') {
        // Main finishes replacing the Host before desktop:view arrives.
        current = view({ ...coding, sessions }, 2, 'replacement')
        return { error: { code, message: '工作区切换中。' } }
      }
      current = view({ ...coding, sessions, sessionId: input.targetSessionId }, 3, 'replacement')
      push?.(current)
      return { sessionId: input.targetSessionId }
    })
    const carrier = createDshTransport({ getView: async () => current,
      onView: listener => { push = listener; return () => {} }, codingAction: action,
    })
    const stop = new AbortController()
    try {
      const follow = carrier.rpc.open('/api', 'session/follow', {
        args: { address: { kind: 'session', sessionId: 'ws-a:saved' }, activate: true },
      }, AbortSignal.any([stop.signal, AbortSignal.timeout(1_000)]))
      expect((await follow.next()).value).toMatchObject({ type: 'snapshot', header: { id: 'ws-a:saved' } })
      expect(action).toHaveBeenCalledTimes(2)
      expect(action).toHaveBeenLastCalledWith({
        kind: 'switchSession', targetSessionId: 'saved',
        context: { hostInstanceId: 'replacement', workspaceId: 'ws-a', sessionId: coding.sessionId },
      })
    } finally { stop.abort(); carrier.dispose() }
  })

  it('does not retry a cancelled selection after Main reports a workspace switch in progress', async () => {
    const current = view({ ...coding, sessions: [{ id: 'old-selection', name: 'Old selection' }] })
    const stop = new AbortController()
    const action = vi.fn(async () => {
      stop.abort()
      return { error: { code: 'workspace/busy' as const, message: '工作区切换中。' } }
    })
    const carrier = createDshTransport({ getView: async () => current, onView: () => () => {}, codingAction: action })
    try {
      const follow = carrier.rpc.open('/api', 'session/follow', {
        args: { address: { kind: 'session', sessionId: 'ws-a:old-selection' }, activate: true },
      }, stop.signal)
      await expect(follow.next()).rejects.toMatchObject({ name: 'AbortError' })
      expect(action).toHaveBeenCalledOnce()
    } finally { carrier.dispose() }
  })

  it('does not retry sending a prompt after Main rejects it during a workspace switch', async () => {
    const action = vi.fn(async () => ({ error: { code: 'workspace/busy' as const, message: '工作区切换中。' } }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action })
    try {
      await vi.waitFor(async () => {
        expect(await carrier.rpc.call('/api', 'session/projections', { args: { sessionId: session } })).toMatchObject({ ok: true })
      })
      expect(await carrier.rpc.call('/api', 'session/prompt', { args: {
        sessionId: session, requestId: 'busy-prompt', mode: 'queue', content: [{ type: 'text', text: 'keep this draft' }],
      } })).toMatchObject({ ok: false, error: { code: 'workspace/busy' } })
      expect(action).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'prompt', requestId: 'busy-prompt' }))
    } finally { carrier.dispose() }
  })

  it('retains the preview and releases activation after a single preset rejection', async () => {
    const sessions = [{ id: coding.sessionId, name: 'Open' }, { id: 'broken', name: 'Broken' }, { id: 'healthy', name: 'Healthy' }]
    let current = view({ ...coding, sessions })
    let push: ((next: DesktopView) => void) | undefined
    const agentPresetError = { code: 'agent-preset/unavailable' as const, message: 'Saved preset is unavailable.' }
    const action = vi.fn(async (input: CodingAction) => {
      if (input.kind !== 'switchSession') throw new Error('Unexpected action')
      if (input.targetSessionId === 'broken') return { sessionId: coding.sessionId, agentPresetError }
      current = view({ ...coding, sessions, sessionId: input.targetSessionId }, 2)
      push?.(current)
      return { sessionId: input.targetSessionId }
    })
    const carrier = createDshTransport({ getView: async () => current,
      onView: listener => { push = listener; return () => {} }, codingAction: action,
      codingQuery: async () => ({ kind: 'history', records: [], hasMore: false, throughSeq: -1, cursor: 'disk', generation: 'disk' }),
    })
    const stop = new AbortController()
    const follow = (id: string) => carrier.rpc.open('/api', 'session/follow', {
      args: { address: { kind: 'session', sessionId: `ws-a:${id}` }, activate: true },
    }, AbortSignal.any([stop.signal, AbortSignal.timeout(1_000)]))
    try {
      const broken = follow('broken')
      expect((await broken.next()).value).toMatchObject({ type: 'snapshot', localHistoryPreview: true })
      await expect(broken.next()).rejects.toMatchObject({
        message: agentPresetError.message, dshRemoteStreamFailure: { kind: 'remote', code: agentPresetError.code },
      })
      expect(action).toHaveBeenCalledOnce()
      const healthy = follow('healthy')
      expect((await healthy.next()).value).toMatchObject({ type: 'snapshot' })
      expect((await healthy.next()).value).toMatchObject({ type: 'snapshot', header: { id: 'ws-a:healthy' } })
      expect(action).toHaveBeenCalledTimes(2)
    } finally { stop.abort(); carrier.dispose() }
  })

  it('keeps a cross-workspace history preview when the target Host rejects its saved preset', async () => {
    const target = { workspaceId: 'ws-b', path: 'C:/b', title: 'B', sessions: [{ id: 'saved', name: 'Saved' }] }
    const error = { code: 'agent-preset/unavailable' as const, message: 'Target preset is unavailable.' }
    const openWorkspace = vi.fn(async () => ({ error }))
    const action = vi.fn(async () => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action,
      openWorkspace, listWorkspaces: async () => [target],
      codingQuery: async () => ({ kind: 'history', records: [], hasMore: false, throughSeq: -1, cursor: 'disk', generation: 'disk' }),
    })
    const stop = new AbortController()
    try {
      const follow = carrier.rpc.open('/api', 'session/follow', {
        args: { address: { kind: 'session', sessionId: 'ws-b:saved' }, activate: true },
      }, AbortSignal.any([stop.signal, AbortSignal.timeout(1_000)]))
      expect((await follow.next()).value).toMatchObject({ type: 'snapshot', localHistoryPreview: true })
      await expect(follow.next()).rejects.toMatchObject({ message: error.message, dshRemoteStreamFailure: { code: error.code } })
      expect(openWorkspace).toHaveBeenCalledOnce()
      expect(action).not.toHaveBeenCalled()
    } finally { stop.abort(); carrier.dispose() }
  })

  it('opens the latest history while an earlier history read is still pending', async () => {
    const options = ['ws-b', 'ws-c'].map(workspaceId => ({
      ...coding, workspaceId, workspaceRoot: `C:/${workspaceId}`, sessions: [{ id: coding.sessionId, name: workspaceId }],
    }))
    let current = view(coding)
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const query = vi.fn(async (input: CodingQuery) => {
      if (input.kind !== 'history') throw new Error('unexpected query')
      if (input.workspaceId === 'ws-b') await pending
      return { kind: 'history' as const, records: [], throughSeq: -1,
        cursor: 'empty', generation: 'empty', hasMore: false }
    })
    const open = vi.fn(async ({ workspaceId }: { workspaceId?: string }) => {
      current = view(options.find(item => item.workspaceId === workspaceId)!, current.viewRevision + 1, `host-${workspaceId}`)
      return { workspaceId: workspaceId! }
    })
    const carrier = createDshTransport({ getView: async () => current, onView: () => () => {},
      openWorkspace: open, codingAction: async () => { throw new Error('unexpected mutation') }, codingQuery: query,
      listWorkspaces: async () => options.map(item => ({ ...item, path: item.workspaceRoot, title: item.workspaceId })) })
    const firstStop = new AbortController()
    const lastStop = new AbortController()
    const follow = (workspaceId: string, signal: AbortSignal) => carrier.rpc.open('/api', 'session/follow', {
      args: { address: { kind: 'session', sessionId: `${workspaceId}:${coding.sessionId}` }, activate: true },
    }, signal)
    try {
      const first = follow('ws-b', firstStop.signal).next().catch((error: unknown) => error)
      await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(1))
      const last = follow('ws-c', lastStop.signal)
      expect((await last.next()).value).toMatchObject({ type: 'snapshot', localHistoryPreview: true, header: { id: 'ws-c:same-session' } })
      firstStop.abort()
      expect((await last.next()).value).toMatchObject({ type: 'snapshot', header: { id: 'ws-c:same-session' } })
      release()
      expect(await first).toMatchObject({ name: 'AbortError' })
      expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspaceId: 'ws-c', targetSessionId: coding.sessionId }))
    } finally { release(); firstStop.abort(); lastStop.abort(); carrier.dispose() }
  })

  it('restores saved selections without treating an empty selection as archived', async () => {
    const source = (path: string) => './vendor/dsh-frontend/source/' + path
    const bundle = await build({ stdin: { contents: `export { UiWorkspaceService } from '${source('packages/client/ui-workspace/src/client/navigation.ts')}';`,
      resolveDir: process.cwd() }, bundle: true, write: false, platform: 'node', format: 'esm',
      alias: Object.fromEntries(Object.entries(dshManifest.aliases).map(([name, path]) => [name, source(path)])),
    })
    const { UiWorkspaceService } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0]!.text).toString('base64'))
    const sessions = { ids: ['archived', 'latest', 'blank'], byId: {
      archived: { id: 'archived', updatedAt: 3, blank: false, cwd: 'C:/a' },
      latest: { id: 'latest', updatedAt: 2, blank: false, cwd: 'C:/a' },
      blank: { id: 'blank', updatedAt: 1, blank: true, cwd: 'C:/a' },
    } }
    const workspaces = { items: [{ workspaceId: 'ws-a', path: 'C:/a', sessionIds: sessions.ids }], archivedSessionIds: ['archived'] }
    const restore = async (saved: { sessionId?: string; subagentAddress?: { parentSessionId: string } }) => {
      const service = Object.assign(Object.create(UiWorkspaceService.prototype), {
        selection: { getSnapshot: () => saved }, lifetime: new AbortController(),
        ctx: { layout: { beginNavigation: () => new AbortController().signal } },
        replaceMain: vi.fn(), connectWorkspace: vi.fn(async () => 'new-blank'), restoreBlank: vi.fn(),
      })
      await service.restoreSelection(workspaces, sessions)
      return service
    }
    const fresh = await restore({})
    expect(fresh.connectWorkspace).toHaveBeenCalledExactlyOnceWith('ws-a')
    expect(fresh.replaceMain).toHaveBeenCalledExactlyOnceWith('new-blank', expect.any(AbortSignal), 'preserve')
    for (const saved of [{ sessionId: 'archived' }, { subagentAddress: { parentSessionId: 'archived' } }, { sessionId: 'blank' }]) {
      const service = await restore(saved)
      expect(service.connectWorkspace).not.toHaveBeenCalled()
      expect(service.replaceMain).toHaveBeenCalledExactlyOnceWith('latest', expect.any(AbortSignal), 'preserve')
    }
  })

  it.each(['saved preview handoff', 'live gap repair'])('ignores a late prepend after %s replaces the journal window', async (cause) => {
    const root = './vendor/dsh-frontend/'
    const source = (path: string) => root + 'source/' + path
    const bundle = await build({ stdin: { contents: `
      export { SessionEventStream } from '${source('packages/api/session-controller/src/client/transport.ts')}';
      export { RemoteStream } from '${source('packages/api/gateway/src/client/remote-stream.ts')}';
    `, resolveDir: process.cwd() }, bundle: true, write: false, platform: 'node', format: 'esm', alias: {
      ...Object.fromEntries(Object.entries(dshManifest.aliases).map(([name, path]) => [name, source(path)])),
      '@deepseek-ai/dsh-api-gateway/client': source('packages/api/gateway/src/client/index.ts'),
    } })
    const { SessionEventStream, RemoteStream } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0]!.text).toString('base64'))
    const disk = projectJournalMessages(longHistory().messages)
    const address = { kind: 'session', sessionId: session }
    const frame = (records: readonly CodingJournalRecord[]) => ({ type: 'snapshot', header: { id: session },
      records, cursor: records.at(-1)!.event.seq, hasMore: records[0]!.event.seq > 0, assistantStream: { revision: 0 } })
    let activate!: () => void
    let finishPage!: () => void
    let duplicate!: () => void
    const activation = new Promise<void>(resolve => { activate = resolve })
    const pendingPage = new Promise<void>(resolve => { finishPage = resolve })
    const duplicateFrame = new Promise<void>(resolve => { duplicate = resolve })
    const failed = vi.fn()
    const publish = vi.fn()
    const live = frame(disk.slice(5, 98))
    const savedPreview = cause === 'saved preview handoff'
    const remote = {
      $stream: (options: object) => new RemoteStream({ generation: { getSnapshot: () => ({}) } }, options),
      session: {
        async *follow() {
          yield savedPreview ? { ...frame(disk.slice(5, 100)), localHistoryPreview: true, localHistoryGeneration: 'saved-generation' }
            : frame(disk.slice(5, 10))
          await activation
          if (savedPreview) {
            yield live
            yield disk[98]
          } else {
            yield disk[11]
          }
          await duplicateFrame
          yield live
        },
        page: vi.fn(async (request: { beforeSeq?: number }) => {
          if (request.beforeSeq === undefined) {
            return { ok: true, value: { records: disk.slice(7, 12), cursor: 11, hasMore: true } }
          }
          await pendingPage
          return { ok: true, value: { records: disk.slice(0, 5), hasMore: false } }
        }),
      },
    }
    const stream = new SessionEventStream(remote, address, { failed, publish })
    try {
      await stream.open({ maxMessages: 500 })
      expect(publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'replace', hasMore: true }))
      const prepend = stream.prepend({ beforeSeq: 5, maxMessages: 500 })
      expect(remote.session.page).toHaveBeenCalledWith(expect.objectContaining(savedPreview
        ? { beforeSeq: 5, throughSeq: 99, generation: 'saved-generation' } : { beforeSeq: 5, throughSeq: 9 }), expect.any(AbortSignal))
      activate()
      const changes = savedPreview ? ['replace', 'replace', 'append'] : ['replace', 'replace']
      await vi.waitFor(() => expect(publish.mock.calls.map(([change]) => change.type)).toEqual(changes))
      finishPage()
      await prepend
      expect(publish).toHaveBeenCalledTimes(changes.length)
      expect(failed).not.toHaveBeenCalled()
      if (savedPreview) {
        duplicate()
        await vi.waitFor(() => expect(failed).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('more than one opening cursor') })))
      }
    } finally { activate(); finishPage(); duplicate(); await stream.dispose() }
  })

  it.each([
    { workspaceId: 'ws-a', cancelFirst: false },
    { workspaceId: 'ws-c', cancelFirst: false },
    { workspaceId: 'ws-c', cancelFirst: true },
  ])('follows rapid selections to $workspaceId (first selection cancelled: $cancelFirst)', async ({ workspaceId, cancelFirst }) => {
    const initial = { ...coding, sessions: [{ id: coding.sessionId, name: 'A current' }] }
    const second = { ...initial, workspaceId: 'ws-b', workspaceRoot: 'C:/b' }
    const third = { ...initial, workspaceId: 'ws-c', workspaceRoot: 'C:/c' }
    const workspaces = [initial, second, third]
    let current = view(initial)
    let releaseFirst!: () => void
    const firstSwitch = new Promise<void>(resolve => { releaseFirst = resolve })
    const open = vi.fn(async ({ context, workspaceId: target }: { context: CodingAction['context']; workspaceId?: string }) => {
      if (current.viewRevision === 1 && target !== 'ws-b') throw new Error('Workspace is unavailable')
      if (context.hostInstanceId !== current.hostInstanceId) throw new Error('Inactive workspace context')
      if (target === 'ws-b') await firstSwitch
      const next = workspaces.find(item => item.workspaceId === target)!
      current = view(next, current.viewRevision + 1, `host-${current.viewRevision + 1}`)
      // The invoke response can arrive before the renderer sees desktop:view.
      return { workspaceId: next.workspaceId }
    })
    const carrier = createDshTransport({ getView: async () => current, onView: () => () => {}, openWorkspace: open,
      codingAction: async () => { throw new Error('the target is already active after opening each workspace') },
      listWorkspaces: async () => workspaces.map(item => ({ ...item, path: item.workspaceRoot, title: item.workspaceId })) })
    const stop = new AbortController()
    const firstStop = new AbortController()
    const follow = (id: string, signal = stop.signal) => carrier.rpc.open('/api', 'session/follow', {
      args: { address: { kind: 'session', sessionId: `${id}:${coding.sessionId}` }, activate: true },
    }, signal).next()
    try {
      const first = follow('ws-b', firstStop.signal)
      await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1))
      const cancelled = new AbortController()
      const results = Promise.allSettled([first, follow('ws-c', cancelled.signal), follow(workspaceId)])
      // Let both followers reach the workspace lookup while Main still owns its first switch.
      await new Promise<void>(resolve => setImmediate(resolve))
      cancelled.abort()
      expect(open).toHaveBeenCalledTimes(1)
      if (cancelFirst) firstStop.abort()
      releaseFirst()
      expect(await results).toMatchObject([
        cancelFirst ? { status: 'rejected', reason: { name: 'AbortError' } }
          : { status: 'fulfilled', value: { value: { type: 'snapshot', header: { id: `ws-b:${coding.sessionId}` } } } },
        { status: 'rejected' },
        { status: 'fulfilled', value: { value: { type: 'snapshot', header: { id: `${workspaceId}:${coding.sessionId}` } } } },
      ])
      expect(open).toHaveBeenCalledTimes(2)
      expect(open).toHaveBeenLastCalledWith({ workspaceId, targetSessionId: coding.sessionId,
        context: { hostInstanceId: 'host-2', workspaceId: 'ws-b', sessionId: coding.sessionId } })
    } finally { releaseFirst(); firstStop.abort(); stop.abort(); carrier.dispose() }
  })

  it('waits through a Host replacement before opening the saved session stream', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const sessions = [
      { id: 'current-session', name: 'Current' },
      { id: 'saved-session', name: 'Saved' },
    ]
    let current = view({ ...coding, sessionId: 'current-session', sessions })
    const action = vi.fn(async (input: CodingAction) => {
      if (input.kind !== 'switchSession') throw new Error('unexpected action')
      current = { ...view({ ...coding, sessionId: input.targetSessionId, sessions }, 2), hostInstanceId: 'host-2' }
      push?.(current)
      return { sessionId: input.targetSessionId }
    })
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} }, codingAction: action })
    const stop = new AbortController()
    try {
      const frame = (await carrier.rpc.open('/api', 'session/follow', {
        args: { address: { kind: 'session', sessionId: 'ws-a:saved-session' }, activate: true },
      }, stop.signal).next()).value
      expect(frame).toMatchObject({ type: 'snapshot', header: { id: 'ws-a:saved-session' } })
    } finally { stop.abort(); carrier.dispose() }
  })

  it('lists deleted workspace sessions under ungrouped and opens them without re-registering', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let current = view({ ...coding, sessions: [{ id: coding.sessionId, name: 'A current' }] })
    const detachedSessions = [{ id: 'desktop-session', name: 'B current', createdAt: 1, updatedAt: 2 },
      { id: 'older', name: 'B history', createdAt: 1, updatedAt: 2 }]
    const open = vi.fn(async ({ targetSessionId }: { targetSessionId?: string }) => {
      current = view({ ...coding, workspaceId: 'ws-b', workspaceRoot: 'C:/b', sessionId: targetSessionId ?? 'desktop-session', sessions: detachedSessions }, 2)
      push?.(current)
      return { workspaceId: 'ws-b' }
    })
    const action = vi.fn()
    const workspaces = [
      { workspaceId: 'ws-a', path: 'C:/a', title: 'a', sessions: [{ id: coding.sessionId, name: 'A current' }] },
      { workspaceId: 'ws-b', path: 'C:/b', title: 'b', detached: true, sessions: detachedSessions },
    ]
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} },
      codingAction: action, openWorkspace: open, listWorkspaces: async () => workspaces })
    const stop = new AbortController()
    try {
      await carrier.ready
      const list = await carrier.rpc.call('/api', 'session/list', {}) as { ok: true; value: { items: { sessionId: string }[] } }
      expect(list.value.items.map(row => row.sessionId)).toEqual(['ws-a:same-session', 'ws-b:desktop-session', 'ws-b:older'])
      const workspaceStream = carrier.rpc.open('/api', 'workspace/follow', {}, stop.signal)
      expect((await workspaceStream.next()).value).toMatchObject({ type: 'baseline',
        value: { items: [{ workspaceId: 'ws-a' }] } })
      expect(await carrier.rpc.call('/api', 'workspace/rename', { args: { workspaceId: 'ws-b', title: 'bad' } })).toMatchObject({ ok: false })
      expect(await carrier.rpc.call('/api', 'workspace/delete', { args: { workspaceId: 'ws-b' } })).toMatchObject({ ok: false })
      const follow = carrier.rpc.open('/api', 'session/follow', { args: { address: { kind: 'session', sessionId: 'ws-b:older' }, activate: true } }, stop.signal)
      expect((await follow.next()).value).toMatchObject({ type: 'snapshot', header: { id: 'ws-b:older', cwd: 'C:/b' } })
      expect(open).toHaveBeenCalledExactlyOnceWith({ context: { hostInstanceId: 'host', workspaceId: 'ws-a', sessionId: 'same-session' },
        workspaceId: 'ws-b', targetSessionId: 'older' })
      expect(action).not.toHaveBeenCalled()
      await workspaceStream.return(undefined)
    } finally { stop.abort(); carrier.dispose() }
  })

  it('serves the original reference lookup and drops results from an inactive workspace', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let complete!: (result: WorkspaceFileResult) => void
    const read = vi.fn(() => new Promise<WorkspaceFileResult>(resolve => { complete = resolve }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} },
      codingAction: async () => ({ sessionId: coding.sessionId }), workspaceFile: read })
    try {
      await carrier.ready
      const list = (agentId: string) => carrier.rpc.call('/api', 'fileReferences/list', { args: { agentId, query: 'src/' } })
      expect(await list('inactive')).toMatchObject({ ok: false })
      expect(read).not.toHaveBeenCalled()
      const items = [{ path: 'src/test.ts', kind: 'file' }] as const
      const first = list(session)
      await vi.waitFor(() => expect(read).toHaveBeenCalledWith({ kind: 'references', path: 'src/', scope: { workspaceId: 'ws-a', sessionId: coding.sessionId } }))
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
    let nextAction: DshCodingActionResult = { sessionId: coding.sessionId, compact: 'compacted' }
    const action = vi.fn(async (_action: CodingAction) => nextAction)
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', 'commands/list', { args: { agentId: session } })).toMatchObject({ ok: true, value: expect.arrayContaining([{ name: 'compact', definitionId: '@deepseek-ai/dsh-command-compact', description: expect.any(String) }, { name: 'permission', definitionId: '@deepseek-ai/dsh-permission-presets', description: expect.any(String) }]) })
      const execute = (sessionId: string, attachments: readonly unknown[] = []) => carrier.rpc.call('/api', 'commands/execute', { args: { agentId: sessionId, line: '/compact', submittedAttachments: attachments } })
      expect(await execute('inactive')).toMatchObject({ ok: false })
      expect(await execute(session, [{}])).toMatchObject({ ok: false })
      push?.(view({ ...coding, compacting: true }, 2))
      expect(await execute(session)).toMatchObject({ ok: false, error: { message: '正在压缩上下文，请稍候。' } })
      push?.(view({ ...coding, activeTurnId: 'active' }, 3))
      expect(await execute(session)).toMatchObject({ ok: false, error: { message: expect.stringContaining('停止当前轮次') } })
      expect(action).not.toHaveBeenCalled()
      push?.(view(coding, 4))
      expect(await execute(session)).toMatchObject({ ok: true, value: { result: { kind: 'success', text: '已压缩上下文，原始会话历史保留。' } } })
      nextAction = { sessionId: coding.sessionId, compact: 'already-compacted' }
      expect(await execute(session)).toMatchObject({ ok: true, value: { result: { kind: 'success', text: '上下文已经是压缩状态，无需再次压缩。' } } })
      nextAction = { sessionId: coding.sessionId, compact: 'session-too-small' }
      expect(await execute(session)).toMatchObject({ ok: true, value: { result: { kind: 'success', text: '会话历史太短，无需压缩。' } } })
      expect(action).toHaveBeenNthCalledWith(1, { kind: 'compact', context: { hostInstanceId: 'host', workspaceId: coding.workspaceId, sessionId: coding.sessionId } })
      expect(action).toHaveBeenCalledTimes(3)
    } finally { carrier.dispose() }
  })

  it('rechecks the current busy state after the template lookup wait', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let lookupStarted!: () => void
    const started = new Promise<void>(resolve => { lookupStarted = resolve })
    let release!: (value: unknown) => void
    const action = vi.fn(async (_action: CodingAction): Promise<DshCodingActionResult> => ({ sessionId: coding.sessionId, compact: 'compacted' }))
    const carrier = createDshTransport({
      getView: async () => view(coding),
      onView: listener => { push = listener; return () => {} },
      codingAction: action,
      promptTemplates: () => { lookupStarted(); return new Promise(resolve => { release = resolve }) },
    })
    try {
      await carrier.ready
      const pending = carrier.rpc.call('/api', 'commands/execute', { args: { agentId: session, line: '/compact', submittedAttachments: [] } })
      await started
      push?.(view({ ...coding, compacting: true }, 2))
      release({ templates: [] })
      expect(await pending).toMatchObject({ ok: false, error: { message: '正在压缩上下文，请稍候。' } })
      expect(action).not.toHaveBeenCalled()
    } finally { carrier.dispose() }
  })

  it('coalesces duplicate compact commands until the first action settles', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let finish!: (result: DshCodingActionResult) => void
    const action = vi.fn(() => new Promise<DshCodingActionResult>(resolve => { finish = resolve }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      await carrier.ready
      const execute = () => carrier.rpc.call('/api', 'commands/execute', { args: { agentId: session, line: '/compact', submittedAttachments: [] } })
      const first = execute()
      await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(1))
      expect(await execute()).toMatchObject({ ok: false, error: { message: '正在压缩上下文，请稍候。' } })
      expect(action).toHaveBeenCalledTimes(1)
      finish({ sessionId: coding.sessionId, compact: 'compacted' })
      expect(await first).toMatchObject({ ok: true, value: { result: { kind: 'success' } } })
      push?.(view(coding, 2))
      const third = execute()
      await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(2))
      finish({ sessionId: coding.sessionId, compact: 'compacted' })
      expect(await third).toMatchObject({ ok: true, value: { result: { kind: 'success' } } })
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

  it('retains failed approval replies for retry and prevents concurrent duplicate submission', async () => {
    const base = view({ ...coding, permissionMode: 'workspace-write', activeTurnId: 'turn-1' })
    const initial: DesktopView = { ...base, snapshot: { ...base.snapshot!, pending: [approval] } }
    let complete!: () => void
    const action = vi.fn().mockRejectedValueOnce(new Error('channel unavailable'))
      .mockImplementationOnce(() => new Promise(resolve => { complete = () => resolve({ sessionId: coding.sessionId }) }))
    const carrier = createDshTransport({ getView: async () => initial, onView: () => () => {}, codingAction: action })
    const cancel = new AbortController()
    try {
      await carrier.ready
      const events = carrier.rpc.open('/api', '$events', {}, cancel.signal)
      const ready = (await events.next()).value as { clientId: string }
      const request = (await events.next()).value as { eventId: string }
      const answer = () => carrier.rpc.call('/api', '$events/result', { args: { clientId: ready.clientId, eventId: request.eventId, outcome: { kind: 'result', value: 'allowed-once' } } })
      expect(await answer()).toMatchObject({ ok: false })
      const retry = answer()
      await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(2))
      expect(await answer()).toMatchObject({ ok: false })
      expect(action).toHaveBeenCalledTimes(2)
      complete()
      expect(await retry).toMatchObject({ ok: true })
      expect(await answer()).toMatchObject({ ok: false })
    } finally { cancel.abort(); carrier.dispose() }
  })

  it('shows background approval with the actual 24-hour limit instead of the foreground timeout', async () => {
    const backgroundApproval = { ...approval, background: true, timeoutMs: 86_400_000 }
    const base = view({ ...coding, permissionMode: 'workspace-write', activeTurnId: 'turn-1' })
    const carrier = createDshTransport({ getView: async () => ({ ...base, snapshot: { ...base.snapshot!, pending: [backgroundApproval] } }), onView: () => () => {}, codingAction: async () => ({ sessionId: coding.sessionId }) })
    const cancel = new AbortController()
    try {
      await carrier.ready
      const events = carrier.rpc.open('/api', '$events', {}, cancel.signal)
      await events.next()
      const request = (await events.next()).value as { request: { reason: string } }
      expect(request.request.reason).toContain('后台任务：命令返回后继续运行')
      expect(request.request.reason).toContain('实际执行时限 24 小时')
      expect(request.request.reason).not.toContain('86400 秒')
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
      expect(await carrier.rpc.call('/api', '$events/result', { args: {
        clientId: ready.clientId, eventId: request.eventId, outcome: { kind: 'result', value: 'allowed-build' },
      } })).toMatchObject({ ok: false })
      expect(action).not.toHaveBeenCalled()
      const answer = () => carrier.rpc.call('/api', '$events/result', { args: { clientId: ready.clientId, eventId: request.eventId, outcome: { kind: 'result', value: 'allowed-once' } } })
      expect(await answer()).toMatchObject({ ok: true })
      expect(action).toHaveBeenCalledExactlyOnceWith({ kind: 'decide', context: { hostInstanceId: 'host', workspaceId: 'ws-a', sessionId: coding.sessionId }, turnId: 'turn-1', runId: 'run-1', approvalId: pending.id, decision: 'approved' })
      expect(await answer()).toMatchObject({ ok: false })
      push?.(view({ ...writable, activeTurnId: 'turn-2' }, 2))
      expect(await answer()).toMatchObject({ ok: false })
      expect(action).toHaveBeenCalledOnce()
    } finally { cancel.abort(); carrier.dispose() }
  })

  it('forwards a session build decision only when the Host enabled it', async () => {
    const base = view({ ...coding, permissionMode: 'workspace-write', activeTurnId: 'turn-1' })
    const pending = { ...approval, sandboxMode: 'danger-full-access' as const, canRememberBuild: true }
    const initial: DesktopView = { ...base, snapshot: { ...base.snapshot!, pending: [pending] } }
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => initial, onView: () => () => {}, codingAction: action })
    const cancel = new AbortController()
    try {
      await carrier.ready
      const events = carrier.rpc.open('/api', '$events', {}, cancel.signal)
      const ready = (await events.next()).value as { clientId: string }
      const request = (await events.next()).value as { eventId: string; request: unknown }
      expect(request.request).toMatchObject({
        canRememberBuild: true, reason: expect.stringContaining('后续匹配的构建可执行工程中的构建脚本'),
      })
      expect(await carrier.rpc.call('/api', '$events/result', { args: {
        clientId: ready.clientId, eventId: request.eventId, outcome: { kind: 'result', value: 'allowed-build' },
      } })).toMatchObject({ ok: true })
      expect(action).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'decide', approvalId: pending.id, decision: 'approved-build' }))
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
  it('keeps file requests scoped across a Host switch and discards a cancelled response', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let complete!: (result: { kind: 'stat'; absolutePath: string; version: string }) => void
    const read = vi.fn(() => new Promise<{ kind: 'stat'; absolutePath: string; version: string }>(resolve => { complete = resolve }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} },
      codingAction: async () => ({ sessionId: coding.sessionId }), workspaceFile: read })
    try {
      await carrier.ready
      const first = carrier.rpc.call('/api', 'workspaceFiles/stat', { args: { workspaceFileScopeId: session, path: 'file.txt' } })
      await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
      push?.(view({ ...coding, workspaceId: 'ws-b' }, 2, 'host-b'))
      complete({ kind: 'stat', absolutePath: 'C:/a/file.txt', version: 'old' })
      expect(await first).toMatchObject({ ok: true, value: { absolutePath: 'C:/a/file.txt' } })
      expect(read).toHaveBeenCalledExactlyOnceWith({ kind: 'stat', path: 'file.txt', scope: { workspaceId: 'ws-a', sessionId: coding.sessionId } })
      const cancel = new AbortController()
      const second = carrier.rpc.call('/api', 'workspaceFiles/stat', { args: { workspaceFileScopeId: 'ws-b:same-session', path: 'file.txt' } }, cancel.signal)
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
      cancel.abort()
      complete({ kind: 'stat', absolutePath: 'C:/b/file.txt', version: 'new' })
      expect(await second).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('reads a restored directory and Markdown before activating its Coding Host', async () => {
    const scope = { workspaceId: 'ws-b', sessionId: coding.sessionId }
    const workspaceFile = vi.fn(async ({ kind, path }: { kind: string; path: string }): Promise<WorkspaceFileResult> => {
      if (kind === 'stat') return { kind, absolutePath: 'C:/b', version: 'v1' }
      if (kind === 'list') return { kind, path, entries: [{ name: '需求功能清单.md', type: 'file' }], truncated: false }
      if (kind === 'readBytes') return { kind, absolutePath: 'C:/b/需求功能清单.md', version: 'v1', offset: 0, base64: 'YWJj', eof: true }
      return { kind: 'read', absolutePath: 'C:/b/需求功能清单.md', version: 'v1', offset: 1, text: '# 需求', lines: 1, eof: true }
    })
    const openWorkspace = vi.fn()
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {},
      openWorkspace, codingAction: async () => { throw new Error('must not activate Coding') },
      workspaceFile })
    const stop = new AbortController()
    try {
      await carrier.ready
      const workspaceFileScopeId = `${scope.workspaceId}:${scope.sessionId}`
      const root = { args: { workspaceFileScopeId, path: '' } }
      const watch = carrier.rpc.open('/api', 'workspaceFiles/changes', root, stop.signal)
      const ready = watch.next().catch((error: unknown) => error)
      const reading = carrier.rpc.call('/api', 'workspaceFiles/read', { args: { workspaceFileScopeId, path: '需求功能清单.md' } }, stop.signal)
      await vi.waitFor(() => expect(workspaceFile).toHaveBeenCalledTimes(2), { timeout: 500 })
      expect(await ready).toMatchObject({ value: { kind: 'ready' } })
      expect(await reading).toMatchObject({ ok: true, value: { text: '# 需求' } })
      expect(await carrier.rpc.call('/api', 'workspaceFiles/list', root, stop.signal)).toMatchObject({
        ok: true, value: { entries: [{ name: '需求功能清单.md', type: 'file' }] },
      })
      expect(await carrier.rpc.call('/api', 'workspaceFiles/readBytes', {
        args: { workspaceFileScopeId, path: '需求功能清单.md' },
      }, stop.signal)).toMatchObject({ ok: true, value: { data: Uint8Array.of(97, 98, 99) } })
      expect(workspaceFile.mock.calls.flat()).toEqual(expect.arrayContaining([
        { kind: 'stat', path: '', scope },
        { kind: 'list', path: '', scope },
        { kind: 'read', path: '需求功能清单.md', offset: 1, limit: 1000, scope },
      ]))
      expect(openWorkspace).not.toHaveBeenCalled()
    } finally { stop.abort(); carrier.dispose() }
  })

  it.each([false, true])('reads previewed project files before Host startup when routed to this window (other window: %s)', async openedInOtherWindow => {
    const target = { ...coding, workspaceId: 'ws-b', workspaceRoot: 'C:/b', sessionId: 'saved',
      sessions: [{ id: 'saved', name: 'Saved' }] }
    let current = view(coding)
    let readableWorkspace: string | undefined
    let notifyFileTransition: ((workspaceId: string | undefined) => void) | undefined
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const openWorkspace = vi.fn(async () => {
      await pending
      if (openedInOtherWindow) return { workspaceId: target.workspaceId, openedInOtherWindow: true as const }
      current = view(target, 2, 'host-b')
      readableWorkspace = undefined
      notifyFileTransition?.(undefined)
      return { workspaceId: target.workspaceId }
    })
    const workspaceFile = vi.fn(async ({ scope, kind, path }: { scope: { workspaceId: string }; kind: string; path: string }): Promise<WorkspaceFileResult | undefined> => {
      if (scope.workspaceId !== current.snapshot?.coding?.workspaceId && scope.workspaceId !== readableWorkspace) return undefined
      if (kind === 'stat') return { kind, absolutePath: 'C:/b', version: 'v1' }
      if (kind === 'list') return { kind, path, entries: [{ name: 'notes.md', type: 'file' }], truncated: false }
      return { kind: 'read', absolutePath: 'C:/b/notes.md', version: 'v1', offset: 1, text: 'restored', lines: 1, eof: true }
    })
    const carrier = createDshTransport({ getView: async () => current, onView: () => () => {},
      listWorkspaces: async () => [{ workspaceId: target.workspaceId, path: target.workspaceRoot, title: 'b', sessions: target.sessions }],
      codingQuery: async () => ({ kind: 'history', records: [], throughSeq: -1, generation: 'g', cursor: 'c', hasMore: false }),
      codingAction: vi.fn(), openWorkspace, workspaceFile,
      onWorkspaceFileTransition: (listener: (workspaceId: string | undefined) => void) => {
        notifyFileTransition = listener
        return () => { notifyFileTransition = undefined }
      } })
    const stop = new AbortController()
    try {
      const targetId = 'ws-b:saved'
      const follow = carrier.rpc.open('/api', 'session/follow', {
        args: { address: { kind: 'session', sessionId: targetId }, activate: true },
      }, stop.signal)
      expect((await follow.next()).value).toMatchObject({ type: 'snapshot', localHistoryPreview: true })
      const root = { args: { workspaceFileScopeId: targetId, path: '' } }
      const watch = carrier.rpc.open('/api', 'workspaceFiles/changes', root, stop.signal)
      const first = watch.next().catch((error: unknown) => error)
      const list = carrier.rpc.call('/api', 'workspaceFiles/list', root, stop.signal)
      const read = carrier.rpc.call('/api', 'workspaceFiles/read', {
        args: { workspaceFileScopeId: 'ws-b:previous-tab', path: 'notes.md' },
      }, stop.signal)
      const handedOff = follow.next().catch((error: unknown) => error)
      await vi.waitFor(() => {
        expect(workspaceFile).toHaveBeenCalledTimes(3)
        expect(openWorkspace).toHaveBeenCalledOnce()
      })
      if (openedInOtherWindow) {
        release()
        expect(await handedOff).toMatchObject({ message: '已在所属工程窗口打开。' })
        expect(await first).toBeInstanceOf(Error)
        expect(await list).toMatchObject({ ok: false })
        expect(await read).toMatchObject({ ok: false })
        expect(workspaceFile).toHaveBeenCalledTimes(3)
      } else {
        readableWorkspace = target.workspaceId
        notifyFileTransition?.(readableWorkspace)
        await vi.waitFor(() => expect(workspaceFile).toHaveBeenCalledTimes(6))
        expect(await first).toMatchObject({ value: { kind: 'ready' } })
        expect(await list).toMatchObject({ ok: true, value: { entries: [{ name: 'notes.md' }] } })
        expect(await read).toMatchObject({ ok: true, value: { text: 'restored' } })
        expect(current.snapshot?.coding?.workspaceId).toBe(coding.workspaceId)
        release()
        expect(await handedOff).toMatchObject({ value: { type: 'snapshot' } })
      }
    } finally { release(); stop.abort(); carrier.dispose() }
  })

  it('reports a watched path disappearing and reappearing when the same workspace replaces its Host', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const absolutePath = 'C:/a/dir'
    const stat = { kind: 'stat' as const, absolutePath }
    const workspaceFiles = vi.fn<() => Promise<WorkspaceFileResult | undefined>>()
      .mockResolvedValueOnce({ ...stat, version: 'v1' })
      .mockResolvedValueOnce({ ...stat, absent: true })
      .mockResolvedValueOnce({ ...stat, version: 'v2' })
      .mockResolvedValueOnce(undefined)
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} },
      codingAction: async () => ({ sessionId: coding.sessionId }), workspaceFile: workspaceFiles })
    const stop = new AbortController()
    try {
      await carrier.ready
      const stream = carrier.rpc.open('/api', 'workspaceFiles/changes', { args: { workspaceFileScopeId: session, path: absolutePath } }, stop.signal)
      expect((await stream.next()).value).toMatchObject({ kind: 'ready' })
      push?.(view(coding, 2, 'host-reopened'))
      expect((await stream.next()).value).toEqual({ kind: 'change', change: { absolutePath, absent: true } })
      expect((await stream.next()).value).toEqual({ kind: 'change', change: { absolutePath, version: 'v2' } })
      expect((await stream.next()).done).toBe(true)
      expect(workspaceFiles).toHaveBeenLastCalledWith({ kind: 'stat', path: absolutePath, scope: { workspaceId: coding.workspaceId, sessionId: coding.sessionId } })
    } finally { stop.abort(); carrier.dispose() }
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

  it('stages extracted PDF and Excel text under the original filenames', async () => {
    const extract = vi.fn(async (format: string): Promise<string> => format === 'pdf' ? 'Page 1\nMCU schematic' : 'Sheet: BOM\nU18\tPY32F072')
    vi.stubGlobal('__MCU_DOCUMENT_ATTACHMENT_TEXT__', extract)
    const stage = vi.fn(async (): Promise<CodingAttachmentResult> => ({
      kind: 'file', receiptId: 'document', attachment: { attachmentId: 'file-id', bytes: 10, name: 'document' },
    }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {},
      codingAction: async () => ({ sessionId: coding.sessionId }), codingAttachment: stage })
    const body = new Blob([new Uint8Array(79_894)])
    try {
      await carrier.ready
      for (const name of ['schematic.PDF', 'BOM.xlsx']) {
        const response = await carrier.uploadFetch('api/session/uploadFileBinary?sessionId=' + session + '&name=' + name, { method: 'POST', body })
        expect(await response.json()).toMatchObject({ ok: true, value: { receiptId: 'document' } })
      }
      expect(extract.mock.calls.map(([format]) => format)).toEqual(['pdf', 'xlsx'])
      expect(stage.mock.calls).toEqual([
        [expect.objectContaining({ upload: { name: 'schematic.PDF', data: Buffer.from('Page 1\nMCU schematic').toString('base64') } })],
        [expect.objectContaining({ upload: { name: 'BOM.xlsx', data: Buffer.from('Sheet: BOM\nU18\tPY32F072').toString('base64') } })],
      ])
      extract.mockResolvedValueOnce('')
      const empty = await carrier.uploadFetch('api/session/uploadFileBinary?sessionId=' + session + '&name=scan.pdf', { method: 'POST', body })
      expect(await empty.json()).toMatchObject({ ok: false, error: { details: { reason: 'DOCUMENT_NO_TEXT' } } })
      expect(stage).toHaveBeenCalledTimes(2)
    } finally { carrier.dispose(); vi.unstubAllGlobals() }
  })

  it('identifies when an upload scope must be renewed after returning to the same session', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} },
      codingAction: async () => ({ sessionId: coding.sessionId }) })
    try {
      await carrier.ready
      const first = carrier.attachmentDraftScope(session)
      expect(first).toBeDefined()
      push?.(view({ ...coding, workspaceId: 'ws-b', workspaceRoot: 'C:/b' }, 2, 'host-b'))
      expect(carrier.attachmentDraftScope(session)).toBeUndefined()
      expect(carrier.attachmentDraftScope(`ws-b:${coding.sessionId}`)).not.toBe(first)
      push?.(view(coding, 3, 'host-a-reopened'))
      const reopened = carrier.attachmentDraftScope(session)
      expect(reopened).toBeDefined()
      expect(reopened).not.toBe(first)
      push?.(view({ ...coding, sessionId: 'other' }, 4, 'host-a-reopened'))
      push?.(view(coding, 5, 'host-a-reopened'))
      expect(carrier.attachmentDraftScope(session)).not.toBe(reopened)
    } finally { carrier.dispose() }
  })

  it('restores the DSH composer files and renews their receipts before opening one submission', async () => {
    const source = (path: string) => './vendor/dsh-frontend/source/' + path
    const bundle = await build({ stdin: { contents: `
      export { ConversationController } from '${source('packages/client/ui-conversation/src/client/service.ts')}';
      export { Context } from '@deepseek-ai/cordis';
    `, resolveDir: process.cwd() }, bundle: true, write: false, platform: 'node', format: 'esm',
    alias: Object.fromEntries(Object.entries(dshManifest.aliases).map(([name, path]) => [name, source(path)])) })
    const { ConversationController, Context } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0]!.text).toString('base64'))
    let scope: number | undefined = 1
    const otherSession = `ws-b:${coding.sessionId}`
    const fileTransport = { draftScope: (id: string) => id === session ? scope : id === otherSession && scope === undefined ? 2 : undefined }
    vi.stubGlobal('__DSH_FILE_UPLOAD__', fileTransport)
    const ctx = new Context()
    let sequence = 0
    const upload = vi.fn(async () => ({ ok: true, value: { receiptId: `file-${++sequence}`, file: { attachmentId: 'id', bytes: 4, name: 'file.txt' } } }))
    const uploadImage = vi.fn(async () => ({ ok: true, value: { receiptId: `image-${++sequence}` } }))
    Object.defineProperty(ctx, 'fileUpload', { value: { upload, uploadImage } })
    const service = new ConversationController(ctx, { input: {}, blocks: {}, maxConcurrentFileUploads: 1 })
    const prompt = vi.fn(async () => ({ ok: true }))
    const beginSubmission = vi.fn(() => ({ requestId: 'once', abandon: vi.fn() }))
    try {
      const file = new File(['test'], 'file.txt')
      const image = new File(['test image payload'], 'image.png', { type: 'image/png' })
      const attachments = service.createDrafts(session, [file, image], true)
      const ids = attachments.map((attachment: { id: string }) => attachment.id)
      await vi.waitFor(() => expect(ids.map((id: string) => service.fileUploads.getSnapshot()[id]?.status)).toEqual(['ready', 'ready']))
      const sessionFace = { sessionId: session, getSnapshot: () => ({ subagent: null }), prompt, beginSubmission }
      scope = undefined
      expect(service.parkDraftAttachments(session, ids)).toBe(true)
      expect(service.restoreDraftAttachments(otherSession)).toEqual({ ids: [], discarded: false })
      await expect(service.sendSession({ ...sessionFace, sessionId: otherSession }, 'hello', ids, 'queue')).rejects.toThrow('附件不属于当前会话')
      await expect(service.sendSession(sessionFace, 'hello', ids, 'queue')).rejects.toThrow('会话尚未就绪')
      expect(beginSubmission).not.toHaveBeenCalled()
      scope = 3
      expect(service.restoreDraftAttachments(session)).toEqual({ ids, discarded: false })
      expect(service.resolveDraftAttachments(ids).map((item: { file: File }) => item.file)).toEqual([file, image])
      expect(await service.sendSession(sessionFace, 'hello', ids, 'queue')).toEqual({ kind: 'success' })
      expect(upload).toHaveBeenCalledTimes(2)
      expect(uploadImage).toHaveBeenCalledTimes(2)
      expect(beginSubmission).toHaveBeenCalledOnce()
      expect(prompt).toHaveBeenCalledExactlyOnceWith([
        { type: 'file', receiptId: 'file-3' }, { type: 'file', receiptId: 'image-4' }, { type: 'text', text: 'hello' },
      ], 'queue', undefined, 'once')
      scope = 5
      upload.mockImplementationOnce(async () => {
        scope = 6
        return { ok: true, value: { receiptId: 'late', file: { attachmentId: 'id', bytes: 4, name: 'file.txt' } } }
      })
      await expect(service.sendSession(sessionFace, 'hello', ids, 'queue')).rejects.toThrow('会话尚未就绪')
      expect(beginSubmission).toHaveBeenCalledOnce()
      expect(prompt).toHaveBeenCalledOnce()
      expect(service.parkDraftAttachments(session, ids)).toBe(true)
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 15 * 60_000 + 1)
      expect(service.restoreDraftAttachments(session)).toEqual({ ids: [], discarded: true })
      expect(service.restoreDraftAttachments(session)).toEqual({ ids: [], discarded: false })
      expect(service.resolveDraftAttachments(ids)).toEqual([])

      const [transferred] = service.createDrafts(session, [image], false)
      vi.stubGlobal('__DSH_FILE_UPLOAD__', undefined)
      const [unowned] = service.createDrafts(session, [image], false)
      vi.stubGlobal('__DSH_FILE_UPLOAD__', fileTransport)
      service.rebindDraftFiles(otherSession, [transferred.id], false)
      expect(service.parkDraftAttachments(session, [transferred.id, unowned.id])).toBe(true)
      expect(service.restoreDraftAttachments(session)).toEqual({ ids: [], discarded: false })
      expect(service.resolveDraftAttachments([transferred.id, unowned.id])).toEqual([transferred])
      expect(service.parkDraftAttachments(otherSession, [transferred.id])).toBe(true)
      expect(service.restoreDraftAttachments(otherSession)).toEqual({ ids: [transferred.id], discarded: false })
    } finally { vi.restoreAllMocks(); vi.unstubAllGlobals(); await ctx.fiber.dispose() }
  })

  it('drops an in-flight reply after a workspace change, even with the same session ID', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let complete!: (result: { sessionId: string }) => void
    const action = vi.fn((_action: CodingAction) => new Promise<{ sessionId: string }>(resolve => { complete = resolve }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: listener => { push = listener; return () => {} }, codingAction: action })
    try {
      await carrier.ready
      const pending = carrier.rpc.call('/api', 'session/prompt', { args: [{ sessionId: session, requestId: 'p', mode: 'queue', content: [{ type: 'text', text: 'hello' }] }] })
      await vi.waitFor(() => expect(action).toHaveBeenCalledExactlyOnceWith({ kind: 'prompt', context: { hostInstanceId: 'host', workspaceId: 'ws-a', sessionId: coding.sessionId }, text: 'hello', requestId: 'p', delivery: 'queue' }))
      push?.(view({ ...coding, workspaceId: 'ws-b', workspaceRoot: 'C:/b' }, 2))
      complete({ sessionId: coding.sessionId })
      expect(await pending).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('retains the same request ID when a lost prompt reply is retried', async () => {
    const action = vi.fn<(input: CodingAction) => Promise<{ sessionId: string; duplicate?: true }>>()
      .mockRejectedValueOnce(new Error('Host reply lost'))
      .mockResolvedValueOnce({ sessionId: coding.sessionId, duplicate: true })
    const carrier = createDshTransport({ getView: async () => view({ ...coding, submissionReceipts: true }), onView: () => () => {}, codingAction: action })
    const send = () => carrier.rpc.call('/api', 'session/prompt', { args: { sessionId: session, requestId: 'original', mode: 'queue', content: [{ type: 'text', text: 'same' }] } })
    try {
      await carrier.ready
      expect(await send()).toMatchObject({ ok: false })
      expect(await send()).toMatchObject({ ok: true })
      expect(action.mock.calls.map(([input]) => input.kind === 'prompt' && input.requestId)).toEqual(['original', 'original'])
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

  it.each(['session/create', 'session/prompt'])('reports the missing project on %s', async endpoint => {
    const initial = view(coding)
    const action = vi.fn(async () => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({
      getView: async () => ({ ...initial, snapshot: { ...initial.snapshot!,
        session: { mode: 'coding', status: 'failed', reason: 'workspace-unavailable' },
      } }),
      onView: () => () => {}, codingAction: action,
    })
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', endpoint, {
        args: { workspaceId: coding.workspaceId, sessionId: session, requestId: 'first', mode: 'queue',
          content: [{ type: 'text', text: 'hello' }] },
      })).toMatchObject({ ok: false, error: { code: 'workspace/unavailable', message: expect.stringContaining(coding.workspaceRoot) } })
      expect(action).not.toHaveBeenCalled()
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

  it('通用设置 describe 暴露 ui-settings 命名空间并反映持久化值', async () => {
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({
      getView: async () => view(coding), onView: () => () => {}, codingAction: action,
      getPreferences: async () => ({ developerToolsEnabled: false }),
    })
    try {
      await carrier.ready
      const described = await carrier.rpc.call('/api', 'settings/describe', {}) as { ok: boolean; value: { namespaces: { ns: string; value?: { enabled?: boolean }; revision?: number }[] } }
      expect(described.ok).toBe(true)
      const uiSettings = described.value.namespaces.find(row => row.ns === 'ui-settings')
      expect(uiSettings?.value).toMatchObject({ enabled: false })
      expect(uiSettings?.revision).toBe(0)
    } finally { carrier.dispose() }
  })

  it('通用设置 mutate 写入持久化并回填命名空间视图', async () => {
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const setDeveloperToolsEnabled = vi.fn(async (_enabled: boolean) => true)
    const carrier = createDshTransport({
      getView: async () => view(coding), onView: () => () => {}, codingAction: action,
      getPreferences: async () => ({ developerToolsEnabled: true }), setDeveloperToolsEnabled,
    })
    try {
      await carrier.ready
      const written = await carrier.rpc.call('/api', 'settings/mutate', {
        args: { ns: 'ui-settings', ops: [{ op: 'set', path: ['enabled'], value: true }], expectedRevision: 0 },
      }) as { ok: boolean; value?: { ns: string; value?: { enabled?: boolean } } }
      expect(written.ok).toBe(true)
      expect(written.value?.ns).toBe('ui-settings')
      expect(written.value?.value).toMatchObject({ enabled: true })
      expect(setDeveloperToolsEnabled).toHaveBeenCalledWith(true)
    } finally { carrier.dispose() }
  })

  it('通用设置 mutate 拒绝未接入命名空间与无写入能力的桥', async () => {
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action })
    try {
      await carrier.ready
      // 桥未提供 setDeveloperToolsEnabled：写入被拒绝，不能假装保存成功。
      expect(await carrier.rpc.call('/api', 'settings/mutate', { args: { ns: 'ui-settings', ops: [{ op: 'set', path: ['enabled'], value: true }] } })).toMatchObject({ ok: false })
      // 其他命名空间未接入。
      expect(await carrier.rpc.call('/api', 'settings/mutate', { args: { ns: 'llm-pi-ai', ops: [] } })).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('Agent 预设设置页读取名册、组合说明并保存新会话默认', async () => {
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    let preferences: { developerToolsEnabled: boolean; defaultAgentPreset?: 'standard' | 'mcu' | 'knowledge' } = { developerToolsEnabled: true }
    const setPreferences = vi.fn(async (patch: typeof preferences) => {
      preferences = { ...preferences, ...patch }
      return true
    })
    const carrier = createDshTransport({
      getView: async () => view(coding), onView: () => () => {}, codingAction: action,
      getPreferences: async () => preferences, setPreferences,
    })
    try {
      await carrier.ready
      const described = await carrier.rpc.call('/api', 'settings/describe', {}) as { value: { writable: boolean;
        namespaces: { ns: string; value?: Record<string, unknown> }[] } }
      expect(described.value.writable).toBe(true)
      expect(described.value.namespaces.find(row => row.ns === 'agent-preset-registry')?.value)
        .toEqual({ selectedDefault: 'mcu' })
      const written = await carrier.rpc.call('/api', 'settings/mutate', { args: { ns: 'agent-preset-registry',
        ops: [{ op: 'set', path: ['selectedDefault'], value: 'standard' }] } })
      expect(written).toMatchObject({ ok: true, value: { ns: 'agent-preset-registry', value: { selectedDefault: 'standard' } } })
      expect(setPreferences).toHaveBeenCalledWith({ defaultAgentPreset: 'standard' })
      const listed = await carrier.rpc.call('/api', 'agentPresets/list', {}) as { value: { presets: { id: string; isDefault: boolean }[] } }
      expect(listed.value.presets.map(row => ({ id: row.id, isDefault: row.isDefault })))
        .toEqual([{ id: 'standard', isDefault: true }, { id: 'mcu', isDefault: false }, { id: 'knowledge', isDefault: false }])
      expect(await carrier.rpc.call('/api', 'agentPresets/read', { args: 'standard' })).toMatchObject({
        ok: true, value: { agentPreset: 'standard', content: expect.stringContaining('id: standard') },
      })
      expect(await carrier.rpc.call('/api', 'settings/update', { args: ['agent-preset-registry',
        { selectedDefault: 'mcu' }, 0] })).toMatchObject({ ok: true, value: { ns: 'agent-preset-registry',
        value: { selectedDefault: 'mcu' } } })
      expect(setPreferences).toHaveBeenLastCalledWith({ defaultAgentPreset: 'mcu' })
      const afterUpdate = await carrier.rpc.call('/api', 'agentPresets/list', {}) as { value: { presets: { id: string; isDefault: boolean }[] } }
      expect(afterUpdate.value.presets.map(row => ({ id: row.id, isDefault: row.isDefault })))
        .toEqual([{ id: 'standard', isDefault: false }, { id: 'mcu', isDefault: true }, { id: 'knowledge', isDefault: false }])
      expect(await carrier.rpc.call('/api', 'settings/mutate', { args: { ns: 'agent-preset-registry',
        ops: [{ op: 'set', path: ['selectedDefault'], value: 'template' }] } })).toMatchObject({ ok: false })
      expect(setPreferences).toHaveBeenCalledTimes(2)
    } finally { carrier.dispose() }
  })

  it('权限设置 describe 暴露新会话默认权限，mutate 写入并回填', async () => {
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const setDefaultPermissionMode = vi.fn(async (_mode: 'read-only' | 'workspace-write' | 'danger-full-access') => true)
    const selectable = { ...coding, permissionMode: 'read-only' as const,
      permissionOptions: ['read-only', 'workspace-write', 'danger-full-access'] as const }
    const carrier = createDshTransport({
      getView: async () => view(selectable), onView: () => () => {}, codingAction: action,
      getPreferences: async () => ({ developerToolsEnabled: true, defaultPermissionMode: 'read-only' }), setDefaultPermissionMode,
    })
    try {
      await carrier.ready
      const described = await carrier.rpc.call('/api', 'settings/describe', {}) as { ok: boolean; value: { writable: boolean; namespaces: { ns: string; value?: Record<string, unknown> }[] } }
      expect(described.value.writable).toBe(true)
      expect(described.value.namespaces.find(row => row.ns === 'permission')?.value).toEqual({ defaultPreset: 'read-only' })

      const written = await carrier.rpc.call('/api', 'settings/mutate', {
        args: { ns: 'permission', ops: [{ op: 'set', path: ['defaultPreset'], value: 'workspace-write' }], expectedRevision: 0 },
      }) as { ok: boolean; value?: { ns: string; value?: Record<string, unknown> } }
      expect(written.ok).toBe(true)
      expect(written.value?.ns).toBe('permission')
      expect(written.value?.value).toEqual({ defaultPreset: 'workspace-write' })
      expect(setDefaultPermissionMode).toHaveBeenCalledWith('workspace-write')
    } finally { carrier.dispose() }
  })

  it('权限设置拒绝未接入的桥与当前环境不可用的档位', async () => {
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const bare = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action })
    try {
      await bare.ready
      expect(await bare.rpc.call('/api', 'settings/mutate', {
        args: { ns: 'permission', ops: [{ op: 'set', path: ['defaultPreset'], value: 'workspace-write' }] },
      })).toMatchObject({ ok: false })
    } finally { bare.dispose() }

    // 只读启动上限下可选档位只剩 read-only：即便已存默认是完全权限，也不能写回其它档位。
    const limited = createDshTransport({
      getView: async () => view({ ...coding, permissionMode: 'read-only', permissionOptions: ['read-only'] }),
      onView: () => () => {}, codingAction: action,
      getPreferences: async () => ({ developerToolsEnabled: true, defaultPermissionMode: 'danger-full-access' }),
      setDefaultPermissionMode: async () => true,
    })
    try {
      await limited.ready
      const described = await limited.rpc.call('/api', 'settings/describe', {}) as { value: { namespaces: { ns: string; value?: Record<string, unknown> }[] } }
      expect(described.value.namespaces.find(row => row.ns === 'permission')?.value).toEqual({ defaultPreset: 'read-only' })
      expect(await limited.rpc.call('/api', 'settings/mutate', {
        args: { ns: 'permission', ops: [{ op: 'set', path: ['defaultPreset'], value: 'workspace-write' }] },
      })).toMatchObject({ ok: false })
    } finally { limited.dispose() }
  })

  it('权限目录带上默认档位与可选默认集合', async () => {
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({
      getView: async () => view({ ...coding, permissionMode: 'workspace-write',
        permissionOptions: ['read-only', 'workspace-write', 'danger-full-access'] }),
      onView: () => () => {}, codingAction: action,
      getPreferences: async () => ({ developerToolsEnabled: true, defaultPermissionMode: 'read-only' }),
    })
    try {
      await carrier.ready
      const catalog = await carrier.rpc.call('/api', 'permissionPresets/catalog', {}) as { ok: boolean; value: { options: unknown[]; defaultOptions: unknown[]; defaultPreset: string } }
      expect(catalog.ok).toBe(true)
      expect(catalog.value.defaultPreset).toBe('read-only')
      expect(catalog.value.defaultOptions).toEqual(catalog.value.options)
    } finally { carrier.dispose() }
  })

  it('偏好设置 describe 暴露 locale、ui-theme 与 ui-conversation 默认值', async () => {
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({
      getView: async () => view(coding), onView: () => () => {}, codingAction: action,
      getPreferences: async () => ({ developerToolsEnabled: true }),
    })
    try {
      await carrier.ready
      const described = await carrier.rpc.call('/api', 'settings/describe', {}) as { ok: boolean; value: { writable: boolean;
        namespaces: { ns: string; value?: Record<string, unknown>; base?: Record<string, unknown>; applies?: string; revision?: number }[] } }
      expect(described.ok).toBe(true)
      const byNamespace = (ns: string) => described.value.namespaces.find(row => row.ns === ns)
      expect(byNamespace('locale')?.value).toEqual({})
      expect(byNamespace('ui-theme')?.value).toEqual({
        preference: 'system', fontSize: 14, codeFontSize: 11, terminalFontSize: 13,
        textFontFamily: '', codeFontFamily: '', terminalFontFamily: '',
      })
      expect(byNamespace('ui-theme')?.base).toEqual(byNamespace('ui-theme')?.value)
      expect(byNamespace('ui-theme')?.applies).toBe('live')
      expect(byNamespace('ui-theme')?.revision).toBe(0)
      expect(byNamespace('ui-conversation')?.value).toEqual({ busyEnter: 'queue' })
      expect(described.value.writable).toBe(false)
    } finally { carrier.dispose() }
  })

  it('主题设置 mutate 调用 setPreferences 并回填完整命名空间值', async () => {
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const setPreferences = vi.fn(async (_patch: unknown) => true)
    const carrier = createDshTransport({
      getView: async () => view(coding), onView: () => () => {}, codingAction: action,
      getPreferences: async () => ({ developerToolsEnabled: true, uiTheme: { preference: 'dark' } }), setPreferences,
    })
    try {
      await carrier.ready
      const described = await carrier.rpc.call('/api', 'settings/describe', {}) as { value: { writable: boolean } }
      expect(described.value.writable).toBe(true)
      const written = await carrier.rpc.call('/api', 'settings/mutate', {
        args: { ns: 'ui-theme', ops: [
          { op: 'set', path: ['fontSize'], value: 16 },
          { op: 'set', path: ['codeFontSize'], value: 12 },
        ], expectedRevision: 0 },
      }) as { ok: boolean; value?: { ns: string; value?: Record<string, unknown> } }
      expect(written.ok).toBe(true)
      expect(setPreferences).toHaveBeenCalledWith({ uiTheme: { fontSize: 16, codeFontSize: 12 } })
      expect(written.value?.ns).toBe('ui-theme')
      expect(written.value?.value).toEqual({
        preference: 'dark', fontSize: 16, codeFontSize: 12, terminalFontSize: 13,
        textFontFamily: '', codeFontFamily: '', terminalFontFamily: '',
      })
      // 非法字段在桥接层被拒绝，不能假装保存。
      expect(await carrier.rpc.call('/api', 'settings/mutate', {
        args: { ns: 'ui-theme', ops: [{ op: 'set', path: ['fontSize'], value: 30 }] },
      })).toMatchObject({ ok: false })
      expect(setPreferences).toHaveBeenCalledTimes(1)
    } finally { carrier.dispose() }
  })

  it('locale 设置 mutate 支持 set 与 unset 清除回跟随系统', async () => {
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const setPreferences = vi.fn(async (_patch: unknown) => true)
    const carrier = createDshTransport({
      getView: async () => view(coding), onView: () => () => {}, codingAction: action,
      getPreferences: async () => ({ developerToolsEnabled: true, locale: { preference: 'en' } }), setPreferences,
    })
    try {
      await carrier.ready
      const set = await carrier.rpc.call('/api', 'settings/mutate', {
        args: { ns: 'locale', ops: [{ op: 'set', path: ['preference'], value: 'zh-CN' }] },
      }) as { ok: boolean; value?: { ns: string; value?: Record<string, unknown> } }
      expect(set.ok).toBe(true)
      expect(setPreferences).toHaveBeenCalledWith({ locale: { preference: 'zh-CN' } })
      expect(set.value?.value).toEqual({ preference: 'zh-CN' })

      const unset = await carrier.rpc.call('/api', 'settings/mutate', {
        args: { ns: 'locale', ops: [{ op: 'unset', path: ['preference'] }] },
      }) as { ok: boolean; value?: { value?: Record<string, unknown> } }
      expect(unset.ok).toBe(true)
      expect(setPreferences).toHaveBeenLastCalledWith({ locale: { preference: null } })
      expect(unset.value?.value).toEqual({})

      expect(await carrier.rpc.call('/api', 'settings/mutate', {
        args: { ns: 'locale', ops: [{ op: 'set', path: ['preference'], value: 'zh_CN!' }] },
      })).toMatchObject({ ok: false })
      expect(setPreferences).toHaveBeenCalledTimes(2)
    } finally { carrier.dispose() }
  })

  it('ui-conversation mutate 写入 busyEnter 并回填', async () => {
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const setPreferences = vi.fn(async (_patch: unknown) => true)
    const carrier = createDshTransport({
      getView: async () => view(coding), onView: () => () => {}, codingAction: action,
      getPreferences: async () => ({ developerToolsEnabled: true }), setPreferences,
    })
    try {
      await carrier.ready
      const written = await carrier.rpc.call('/api', 'settings/mutate', {
        args: { ns: 'ui-conversation', ops: [{ op: 'set', path: ['busyEnter'], value: 'steer' }] },
      }) as { ok: boolean; value?: { ns: string; value?: Record<string, unknown> } }
      expect(written.ok).toBe(true)
      expect(setPreferences).toHaveBeenCalledWith({ uiConversation: { busyEnter: 'steer' } })
      expect(written.value?.ns).toBe('ui-conversation')
      expect(written.value?.value).toEqual({ busyEnter: 'steer' })
    } finally { carrier.dispose() }
  })

  it('偏好命名空间在没有 setPreferences 桥时明确失败', async () => {
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({
      getView: async () => view(coding), onView: () => () => {}, codingAction: action,
      getPreferences: async () => ({ developerToolsEnabled: true }),
    })
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', 'settings/mutate', {
        args: { ns: 'ui-theme', ops: [{ op: 'set', path: ['fontSize'], value: 16 }] },
      })).toMatchObject({ ok: false })
      expect(await carrier.rpc.call('/api', 'settings/mutate', {
        args: { ns: 'locale', ops: [{ op: 'set', path: ['preference'], value: 'zh-CN' }] },
      })).toMatchObject({ ok: false })
      expect(await carrier.rpc.call('/api', 'settings/mutate', {
        args: { ns: 'ui-conversation', ops: [{ op: 'set', path: ['busyEnter'], value: 'steer' }] },
      })).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('workspace/follow 基线带出置顶/归档集合，置顶与取消置顶返回完整集合', async () => {
    const getSessionStates = vi.fn(async () => ({ pinnedSessionIds: ['ws-a:other'], archivedSessionIds: ['ws-a:archived'] }))
    const setSessionState = vi.fn(async (input: { sessionId: string; action: string }) => ({
      pinnedSessionIds: [input.sessionId], archivedSessionIds: ['ws-a:archived'],
    }))
    const carrier = createDshTransport({
      getView: async () => view(coding), onView: () => () => {}, codingAction: async () => ({ sessionId: coding.sessionId }),
      getSessionStates, setSessionState,
      listWorkspaces: async () => [{ workspaceId: 'ws-a', path: 'C:/a', title: 'a', sessions: [
        { id: 'same-session', name: '当前会话', createdAt: 1, updatedAt: 1 },
        { id: 'other', name: '另一个会话', createdAt: 2, updatedAt: 2 },
        { id: 'archived', name: '已归档会话', createdAt: 3, updatedAt: 3 },
      ] }],
    })
    const stop = new AbortController()
    try {
      await carrier.ready
      const stream = carrier.rpc.open('/api', 'workspace/follow', {}, stop.signal)
      expect((await stream.next()).value).toMatchObject({ type: 'baseline', value: {
        archivedSessionIds: ['ws-a:archived'], pinnedSessionIds: ['ws-a:other'],
      } })
      expect(await carrier.rpc.call('/api', 'workspace/pinSession', { args: [{ sessionId: 'ws-a:other' }] })).toEqual({
        ok: true, value: { pinnedSessionIds: ['ws-a:other'] },
      })
      expect(setSessionState).toHaveBeenCalledWith({ sessionId: 'ws-a:other', action: 'pin' })
      expect(await carrier.rpc.call('/api', 'workspace/pinSession', { args: [{ sessionId: 'ws-a:archived' }] })).toMatchObject({ ok: false })
      expect(await carrier.rpc.call('/api', 'workspace/pinSession', { args: [{ sessionId: 'ws-a:missing' }] })).toMatchObject({ ok: false })
      expect(setSessionState).toHaveBeenCalledTimes(1)
    } finally { stop.abort(); carrier.dispose() }
  })

  it('归档运行中的当前会话先拒绝，stopActivity 时停止后再归档', async () => {
    let push: ((next: DesktopView) => void) | undefined
    let current = { ...coding, activeTurnId: 'turn-1' } as CodingView
    const action = vi.fn(async (input: CodingAction) => {
      if (input.kind === 'abort') {
        current = { ...coding }
        push?.(view(current, 2))
      }
      return { sessionId: coding.sessionId }
    })
    const setSessionState = vi.fn(async (input: { sessionId: string; action: string }) => ({
      pinnedSessionIds: [], archivedSessionIds: [input.sessionId],
    }))
    const carrier = createDshTransport({
      getView: async () => view(current), onView: listener => { push = listener; return () => {} }, codingAction: action,
      getSessionStates: async () => ({ pinnedSessionIds: [], archivedSessionIds: [] }), setSessionState,
      listWorkspaces: async () => [{ workspaceId: 'ws-a', path: 'C:/a', title: 'a', sessions: [
        { id: 'same-session', name: '当前会话', createdAt: 1, updatedAt: 1 },
      ] }],
    })
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', 'workspace/archiveSession', { args: [{ sessionId: session }] })).toMatchObject({
        ok: false, error: { code: 'workspace/session-active', details: { activity: [{ kind: 'turn' }] } },
      })
      expect(setSessionState).not.toHaveBeenCalled()
      expect(await carrier.rpc.call('/api', 'workspace/archiveSession', { args: [{ sessionId: session, stopActivity: true }] })).toEqual({
        ok: true, value: { archivedSessionIds: [session] },
      })
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'abort', turnId: 'turn-1' }))
      expect(setSessionState).toHaveBeenCalledWith({ sessionId: session, action: 'archive' })
    } finally { carrier.dispose() }
  })

  it('在等待归档状态期间开始的轮次也需要停止确认，并处理主进程迟到的活动拒绝', async () => {
    let push: ((next: DesktopView) => void) | undefined
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const setSessionState = vi.fn(async () => ({ code: 'workspace/session-active' as const }))
    const carrier = createDshTransport({
      getView: async () => view(coding), onView: listener => { push = listener; return () => {} }, codingAction: action,
      getSessionStates: async () => {
        push?.(view({ ...coding, activeTurnId: 'new-turn' }, 2))
        return { pinnedSessionIds: [], archivedSessionIds: [] }
      }, setSessionState,
      listWorkspaces: async () => [{ workspaceId: 'ws-a', path: 'C:/a', title: 'a', sessions: [{ id: coding.sessionId, name: 'Current' }] }],
    })
    try {
      const archive = () => carrier.rpc.call('/api', 'workspace/archiveSession', { args: [{ sessionId: session }] })
      const refused = { ok: false, error: { code: 'workspace/session-active', details: { sessionId: session } } }
      expect(await archive()).toMatchObject(refused)
      expect(setSessionState).not.toHaveBeenCalled()
      push?.(view(coding, 3))
      expect(await archive()).toMatchObject(refused)
      expect(setSessionState).toHaveBeenCalledOnce()
      expect(action).not.toHaveBeenCalled()
    } finally { carrier.dispose() }
  })

  it('归档另一工作区的同名会话不会停止当前工作区轮次', async () => {
    const current = { ...coding, activeTurnId: 'turn-a' } as CodingView
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const setSessionState = vi.fn(async (input: { sessionId: string; action: string }) => ({
      pinnedSessionIds: [], archivedSessionIds: [input.sessionId],
    }))
    const carrier = createDshTransport({
      getView: async () => view(current), onView: () => () => {}, codingAction: action,
      getSessionStates: async () => ({ pinnedSessionIds: [], archivedSessionIds: [] }), setSessionState,
      listWorkspaces: async () => [
        { workspaceId: 'ws-a', path: 'C:/a', title: 'a', sessions: [{ id: 'same-session', name: '当前', createdAt: 1, updatedAt: 1 }] },
        { workspaceId: 'ws-b', path: 'C:/b', title: 'b', sessions: [{ id: 'same-session', name: '另一个', createdAt: 2, updatedAt: 2 }] },
      ],
    })
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', 'workspace/archiveSession', { args: [{ sessionId: 'ws-b:same-session', stopActivity: true }] })).toEqual({
        ok: true, value: { archivedSessionIds: ['ws-b:same-session'] },
      })
      expect(action).not.toHaveBeenCalled()
      expect(setSessionState).toHaveBeenCalledWith({ sessionId: 'ws-b:same-session', action: 'archive' })
      expect(current.activeTurnId).toBe('turn-a')
    } finally { carrier.dispose() }
  })

  it('providers/call 透传到桥，桥缺失时明确拒绝', async () => {
    const action = vi.fn(async (_action: CodingAction) => ({ sessionId: coding.sessionId }))
    const providers = vi.fn(async (request: unknown) => ({ op: 'status', status: { providers: [], modelsPath: 'm', authPath: 'a' }, echo: request }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action, providers })
    try {
      await carrier.ready
      const result = await carrier.rpc.call('/api', 'providers/call', { args: { op: 'status' } }) as { ok: boolean; value: { op: string } }
      expect(result.ok).toBe(true)
      expect(result.value.op).toBe('status')
      expect(providers).toHaveBeenCalledWith({ op: 'status' })
    } finally { carrier.dispose() }

    const bare = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action })
    try {
      await bare.ready
      expect(await bare.rpc.call('/api', 'providers/call', { args: { op: 'status' } })).toMatchObject({ ok: false })
    } finally { bare.dispose() }
  })

  it('userQuestions waterfall maps visible option labels to Host option IDs and exposes continued projection', async () => {
    const question: CodingQuestionView = { questionId: 'q-1', turnId: 'turn-1', callId: 'call-1', revision: 1,
      status: 'waiting', questions: [{ id: 'choice', text: 'Choose a target', options: [{ id: 'core', label: 'Core' }] }] }
    let push: ((next: DesktopView) => void) | undefined
    const pending = { ...coding, activeTurnId: 'turn-1', questions: [question] }
    const answerAction = vi.fn(async (input: CodingAction) => {
      if (input.kind === 'answerQuestion') {
        const answered: CodingQuestionView = { ...question, status: 'answered', answers: input.answers }
        const { activeTurnId: _activeTurnId, ...idle } = pending
        push?.(view({ ...idle, questions: [answered] }, 2))
        return { sessionId: coding.sessionId, viewRevision: 2 }
      }
      return { sessionId: coding.sessionId }
    })
    const carrier = createDshTransport({ getView: async () => view(pending), onView: listener => { push = listener; return () => {} }, codingAction: answerAction })
    const stop = new AbortController()
    try {
      await carrier.ready
      const events = carrier.rpc.open('/api', '$events', {}, stop.signal)
      const ready = (await events.next()).value as { clientId: string }
      const request = (await events.next()).value as { type: string; event: string; eventId: string; request: { wait: { callId: string }; questions: { id: string; question: string }[] } }
      expect(request).toMatchObject({ type: 'waterfall', event: 'user-questions/request', request: {
        wait: { callId: 'call-1' }, questions: [{ id: 'choice', question: 'Choose a target' }],
      } })
      // 提问没有时限：请求不携带 timed，卡片就一直等待，不会倒计时。
      expect(request.request.wait).toEqual({ callId: 'call-1' })
      expect(await carrier.rpc.call('/api', '$events/result', { args: { clientId: ready.clientId, eventId: request.eventId,
        outcome: { kind: 'next' } } })).toEqual({ ok: true, value: undefined })
      const { PendingQuestion } = await import(new URL('../../../../vendor/dsh-frontend/source/packages/client/ui-user-questions/src/client/contract/slots.ts', import.meta.url).href)
      const projected = await carrier.rpc.call('/api', 'session/projections', { args: { sessionId: session } }) as { ok: true; value: { values: { userQuestions: { active: { callId: string; state: string; questions: unknown }[] } } } }
      const row = projected.value.values.userQuestions.active[0]!
      const card = new PendingQuestion(session, row.questions, row.callId)
      card.setState(row.state)
      expect(card.getSnapshot()).toMatchObject({ state: 'continued' })
      expect(card.questions).toEqual([{ id: 'choice', question: 'Choose a target', options: [{ label: 'Core' }] }])
      expect(await carrier.rpc.call('/api', 'userQuestions/answer', { args: { agentId: session, callId: 'call-1',
        answer: { answers: [{ id: 'choice', selected: ['Core'] }] } } })).toEqual({ ok: true, value: true })
      expect(answerAction).toHaveBeenCalledWith(expect.objectContaining({ kind: 'answerQuestion', callId: 'call-1', answers: [{ id: 'choice', selected: ['core'] }] }))
    } finally { stop.abort(); carrier.dispose() }
  })

  it('passes a pasted Windows netlist path without granting paths from session references', async () => {
    const boardImportPath = String.raw`D:\Work Space\普冉 START V2.NeT`
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const intakeLine = `Altium 网表：${boardImportPath}`
    const query = vi.fn(async () => ({ kind: 'resolveReferences' as const, text: intakeLine, sources: [] }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action, codingQuery: query })
    try {
      await carrier.ready
      const prompt = (requestId: string, text: string) => carrier.rpc.call('/api', 'session/prompt',
        { args: { sessionId: session, requestId, mode: 'queue', content: [{ type: 'text', text }] } })
      const raw = `请解析网表 “${boardImportPath}”`
      const pasted = await prompt('netlist-one', raw)
      expect(pasted, JSON.stringify(pasted)).toMatchObject({ ok: true })
      expect(action).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'prompt', text: raw, boardImportPath }))
      expect(await prompt('netlist-two', boardImportPath)).toMatchObject({ ok: true })
      expect(action).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'prompt', boardImportPath }))
      const draft = `请帮我确认 MCU 位号。\n\n${intakeLine}`
      expect(await prompt('netlist-file-intake', draft)).toMatchObject({ ok: true })
      expect(action).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'prompt', text: draft, boardImportPath }))
      expect(await prompt('netlist-ambiguous', `${draft}\n${intakeLine}`)).toMatchObject({ ok: true })
      expect(action.mock.lastCall?.[0]).not.toHaveProperty('boardImportPath')
      expect(await prompt('netlist-reference', 'Check @[Prior](dsh-session:ws-b:old).')).toMatchObject({ ok: true })
      expect(action.mock.lastCall?.[0]).not.toHaveProperty('boardImportPath')
      expect(await prompt('netlist-unc', String.raw`\\server\share\board.NET`)).toMatchObject({ ok: true })
      expect(action.mock.lastCall?.[0]).not.toHaveProperty('boardImportPath')
    } finally { carrier.dispose() }
  })

  it('resolves session mentions again at send time and keeps the draft when a source disappeared', async () => {
    const content = [{ type: 'text', text: 'Check @[Prior](dsh-session:ws-b:old).' }]
    const query = vi.fn(async (request: import('@mcustudio/desktop-protocol').CodingQuery) => request.kind === 'resolveReferences'
      ? { kind: 'resolveReferences' as const, text: 'Untrusted read-only session reference JSON: {"session":{"title":"Prior"}}', sources: [] }
      : { kind: 'error' as const, code: 'not-found' as const, message: 'missing' })
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action, codingQuery: query })
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', 'session/prompt', { args: { sessionId: session, requestId: 'reference-1', mode: 'queue', content } })).toMatchObject({ ok: true })
      expect(query).toHaveBeenCalledWith(expect.objectContaining({ kind: 'resolveReferences', references: [{ workspaceId: 'ws-b', sessionId: 'old' }] }))
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'prompt', text: expect.stringContaining('Prior') }))
    } finally { carrier.dispose() }

    const unavailableQuery = vi.fn(async () => ({ kind: 'error' as const, code: 'not-found' as const, message: 'missing' }))
    const rejectedAction = vi.fn(async () => ({ sessionId: coding.sessionId }))
    const unavailable = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: rejectedAction, codingQuery: unavailableQuery })
    try {
      await unavailable.ready
      expect(await unavailable.rpc.call('/api', 'session/prompt', { args: { sessionId: session, requestId: 'reference-2', mode: 'queue', content } })).toMatchObject({ ok: false })
      expect(rejectedAction).not.toHaveBeenCalled()
    } finally { unavailable.dispose() }
  })

  it('waits for a preset selection that starts during reference resolution', async () => {
    let releaseReference!: () => void
    const query = vi.fn((request: import('@mcustudio/desktop-protocol').CodingQuery) => new Promise<{ kind: 'resolveReferences'; text: string; sources: never[] }>((resolve) => {
      if (request.kind !== 'resolveReferences') throw new Error('unexpected query')
      releaseReference = () => resolve({ kind: 'resolveReferences', text: 'resolved reference', sources: [] })
    }))
    const promptAction = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const action = vi.fn(async (input: CodingAction) => input.kind === 'selectAgentPreset'
      ? { sessionId: coding.sessionId, agentPresetError: { code: 'agent-preset/unavailable' as const, message: '预设不可用。' } }
      : promptAction(input))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action, codingQuery: query })
    try {
      await carrier.ready
      const prompting = carrier.rpc.call('/api', 'session/prompt', { args: { sessionId: session, requestId: 'reference-preset',
        mode: 'queue', content: [{ type: 'text', text: 'Check @[Prior](dsh-session:ws-b:old).' }] } })
      await vi.waitFor(() => expect(query).toHaveBeenCalled())
      const selecting = carrier.rpc.call('/api', 'agentPresets/select', { args: { agentId: session, agentPreset: 'standard' } })
      expect(await selecting).toMatchObject({ ok: false })
      releaseReference()
      expect(await prompting).toMatchObject({ ok: false })
      expect(promptAction).not.toHaveBeenCalled()
    } finally { carrier.dispose() }
  })

  it('budgets resolved references against the remaining prompt size', async () => {
    let resolvedChars = 0
    const query = vi.fn(async (request: import('@mcustudio/desktop-protocol').CodingQuery) => {
      if (request.kind !== 'resolveReferences') throw new Error('unexpected query')
      resolvedChars = request.maxChars ?? 0
      return { kind: 'resolveReferences' as const, text: 'x'.repeat(resolvedChars), sources: [] }
    })
    const action = vi.fn(async (_input: CodingAction) => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: action, codingQuery: query })
    const text = 'Please inspect this context. @[Prior](dsh-session:ws-b:old)'
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', 'session/prompt', { args: { sessionId: session, requestId: 'reference-budget', mode: 'queue', content: [{ type: 'text', text }] } })).toMatchObject({ ok: true })
      const submitted = action.mock.calls[0]?.[0]
      expect(submitted?.kind).toBe('prompt')
      if (submitted?.kind === 'prompt') expect(submitted.text.length).toBeLessThanOrEqual(MAX_PROMPT_CHARS)
      expect(resolvedChars).toBeGreaterThan(0)
      expect(resolvedChars).toBeLessThan(MAX_PROMPT_CHARS - text.length)
    } finally { carrier.dispose() }
  })

  it('history page returns and rejects stale generation values', async () => {
    const one = historyPage(coding)
    const carrier = createDshTransport({ getView: async () => view(coding), onView: () => () => {}, codingAction: async () => ({ sessionId: coding.sessionId }),
      codingQuery: async query => {
        if (query.kind !== 'history') throw new Error('unexpected query')
        const page = historyPage(coding, { ...(query.throughSeq === undefined ? {} : { throughSeq: query.throughSeq }),
          ...(query.beforeSeq === undefined ? {} : { beforeSeq: query.beforeSeq }) })
        return query.generation !== undefined && query.generation !== page.generation
          ? { kind: 'error', code: 'cursor-invalid', message: 'stale' }
          : { kind: 'history', generation: page.generation, cursor: 'history-cursor', records: page.records, hasMore: page.hasMore, throughSeq: page.cursor }
      } })
    try {
      await carrier.ready
      expect(await carrier.rpc.call('/api', 'session/page', { args: { address: { kind: 'session', sessionId: session }, throughSeq: one.cursor } })).toMatchObject({ ok: true, value: { generation: one.generation } })
      expect(await carrier.rpc.call('/api', 'session/page', { args: { address: { kind: 'session', sessionId: session }, throughSeq: one.cursor, generation: 'stale' } })).toMatchObject({ ok: false })
    } finally { carrier.dispose() }
  })

  it('forks at an older global event when the bounded local messages reuse that sequence', async () => {
    const full = longHistory()
    const globalRecords = projectJournalMessages(full.messages)
    const tail = boundedView(full, globalRecords)
    let current = view(tail)
    let push: ((next: DesktopView) => void) | undefined
    const action = vi.fn(async () => {
      current = view({ ...tail, sessionId: 'forked-session' }, 2)
      push?.(current)
      return { sessionId: 'forked-session', viewRevision: 2 }
    })
    const query = vi.fn(async (input: CodingQuery) => {
      if (input.kind !== 'history') throw new Error('unexpected query')
      return { kind: 'history' as const, generation: 'branch-generation', cursor: 'cursor', throughSeq: 5, hasMore: false,
        records: [globalRecords[5]!] }
    })
    const carrier = createDshTransport({ getView: async () => current, onView: listener => { push = listener; return () => {} }, codingAction: action, codingQuery: query })
    try {
      await carrier.ready
      expect(projectJournalMessages(tail.messages)[5]?.event.data['localSourceId']).toBe('pi-assistant-10')
      const response = await carrier.rpc.call('/api', 'session/fork', { args: { sessionId: session, atSeq: 5 } })
      expect(response).toEqual({
        ok: true, value: { sessionId: 'ws-a:forked-session' },
      })
      expect(query).toHaveBeenCalledWith({ kind: 'history', context: { hostInstanceId: 'host', workspaceId: 'ws-a', sessionId: 'same-session' }, throughSeq: 5, beforeSeq: 6, limit: 1 })
      expect(action).toHaveBeenCalledWith(expect.objectContaining({ kind: 'forkSession', sourceMessageId: 'pi-assistant-0' }))
    } finally { carrier.dispose() }
  })

  it('toolResults/watch observes retained results without invoking a Host action', async () => {
    const resultCoding: CodingView = { ...coding, messages: [
      { id: 'u', turnId: 'u', role: 'user', state: 'complete', timestamp: 1, blocks: [] },
      { id: 'a', turnId: 'u', role: 'assistant', state: 'complete', timestamp: 2, blocks: [
        { id: 'call', toolCallId: 'real', type: 'tool-call', name: 'read_file', args: '{"path":"a"}', status: 'completed', result: '' },
      ] },
    ] }
    const action = vi.fn(async () => ({ sessionId: coding.sessionId }))
    const carrier = createDshTransport({ getView: async () => view(resultCoding), onView: () => () => {}, codingAction: action })
    const stop = new AbortController()
    try {
      await carrier.ready
      const page = historyPage(resultCoding, { limit: 200 })
      const seq = page.records.find(row => row.event.type === 'tool/result')?.event.seq
      expect(seq).toBeDefined()
      const results = carrier.rpc.open('/api', 'toolResults/watch', { args: { sessionId: session, seq } }, stop.signal)
      expect((await results.next()).value).toMatchObject({ available: true, value: { content: [{ type: 'text', text: '' }], isError: false } })
      expect(action).not.toHaveBeenCalled()
    } finally { stop.abort(); carrier.dispose() }
  })
})
