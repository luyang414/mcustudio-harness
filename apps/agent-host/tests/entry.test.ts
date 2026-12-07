import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseHostResult, PROTOCOL_VERSION, type SnapshotV1 } from '@mcustudio/desktop-protocol'
import { createDemoService, runHostProcess, type HostPort, type HostService, type HostSnapshot } from '../src/index.js'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

interface FakePort extends HostPort {
  readonly sent: unknown[]
  readonly closed: boolean
  send(message: unknown): void
}

function fakePort(): FakePort {
  const sent: unknown[] = []
  let listener: ((message: unknown) => void) | undefined
  let closed = false
  return {
    sent,
    get closed() {
      return closed
    },
    postMessage(message) {
      sent.push(message)
    },
    onMessage(next) {
      listener = next
      return () => {
        listener = undefined
      }
    },
    close() {
      closed = true
    },
    send(message) {
      listener?.(message)
    },
  }
}

function stubService(): { service: HostService; disposed: () => number } {
  const base = createDemoService().snapshot()
  const listeners = new Set<(snapshot: HostSnapshot) => void>()
  let disposed = 0
  const snapshot = (): HostSnapshot => ({
    ...base,
    session: { ...base.session, status: 'ready', runId: 'run-1' },
  })
  const service: HostService = {
    mode: 'workspace',
    async start() {},
    snapshot,
    decide: () => true,
    human: () => true,
    subscribe(listener) {
      listeners.add(listener)
      listener(snapshot())
      return () => listeners.delete(listener)
    },
    async prompt() {
      return true
    },
    async submit(text) {
      return text === 'go' ? { accepted: true, runId: 'run-1' } : { accepted: false }
    },
    async abort() {
      return true
    },
    activeTasks() {
      return []
    },
    buildLog() {
      return undefined
    },
    async dispose() {
      disposed += 1
    },
  }
  return { service, disposed: () => disposed }
}

const HELLO = {
  t: 'hello',
  protocol: PROTOCOL_VERSION,
  hostInstanceId: 'host-1',
  workspaceRoot: 'C:\\work\\mcu-blink',
  mode: 'task',
  sessionId: 'session-1',
}

function call(id: string, method: string, params?: unknown, hostInstanceId = 'host-1') {
  return { t: 'call', hostInstanceId, id, method, params }
}

async function waitForResult(port: FakePort, id: string): Promise<Record<string, unknown>> {
  for (let index = 0; index < 200; index += 1) {
    const found = port.sent.find(
      (frame) =>
        typeof frame === 'object' &&
        frame !== null &&
        (frame as Record<string, unknown>)['t'] === 'result' &&
        (frame as Record<string, unknown>)['id'] === id,
    )
    if (found !== undefined) return found as Record<string, unknown>
    await new Promise((done) => setTimeout(done, 5))
  }
  throw new Error(`timed out waiting for result ${id}`)
}

describe('runHostProcess', () => {
  it('round trips a useful Coding Git failure with empty outputs', async () => {
    const { service: stub } = stubService()
    const snapshot = stub.snapshot()
    const context = { hostInstanceId: 'host-1', workspaceId: 'workspace-1', sessionId: 'session-1' }
    const failure = { state: 'failed' as const, status: '', diff: '', stagedDiff: '', untracked: [], truncated: false, message: 'Unable to read Git status.' }
    const revert = { revision: 'rev', allowed: false, files: [] }
    const service: HostService = {
      ...stub,
      snapshot: () => ({ ...snapshot, coding: {
        workspaceRoot: HELLO.workspaceRoot, workspaceId: context.workspaceId, sessionId: context.sessionId,
        permissionMode: 'read-only', messages: [], toolCalls: [],
      } }),
      async gitStatus() { return failure },
      async previewRevert() { return revert },
    }
    const port = fakePort()
    const host = runHostProcess({ port, createService: () => service })
    try {
      port.send({ ...HELLO, mode: 'coding' })
      await host.ready
      port.send(call('changes', 'codingChanges', context))
      const wire = await waitForResult(port, 'changes')
      expect(wire.ok).toBe(true)
      expect(parseHostResult('codingChanges', wire.value)).toEqual({ ok: true, value: { git: failure, revert } })
    } finally { await host.dispose() }
  })

  it('commits the requested startup preset over RPC before a model is available', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root, undefined, { model: null, createInitialSession: true })
    const port = fakePort()
    const host = runHostProcess({ port, createService: () => service })
    try {
      port.send({ ...HELLO, workspaceRoot: root, mode: 'coding', sessionId: 'test-session' })
      await host.ready
      await vi.waitFor(() => expect(service.snapshot().session).toMatchObject({
        status: 'idle', reason: expect.stringMatching(/^model-(?:not-configured|credential-missing)$/u),
      }))
      expect(service.snapshot().coding?.agentPreset).toBe('mcu')
      const context = { hostInstanceId: HELLO.hostInstanceId, workspaceId: service.snapshot().coding!.workspaceId, sessionId: 'test-session' }
      port.send(call('implicit', 'codingAction', { kind: 'createSession', context, reuseInitial: true }))
      expect(await waitForResult(port, 'implicit')).toMatchObject({ ok: false, error: { code: 'not-ready' } })
      port.send(call('vendor', 'codingAction', { kind: 'createSession', context, reuseInitial: true, agentPreset: 'knowledge' }))
      expect(await waitForResult(port, 'vendor')).toMatchObject({ ok: true, value: { sessionId: 'test-session' } })
      port.send(call('rewrite', 'codingAction', { kind: 'createSession', context, reuseInitial: true, agentPreset: 'mcu' }))
      expect(await waitForResult(port, 'rewrite')).toMatchObject({ ok: false, error: { code: 'busy' } })
      expect(service.snapshot().coding).toMatchObject({ agentPreset: 'knowledge', messages: [] })
    } finally { await host.dispose() }

    const reopened = await fixture.open(root)
    await reopened.start()
    expect(reopened.snapshot().coding).toMatchObject({ agentPreset: 'knowledge', messages: [] })
  })

  it('returns a stable no-op outcome when the context is already compacted', async () => {
    const { service: stub } = stubService()
    const base = stub.snapshot()
    const context = { hostInstanceId: 'host-1', workspaceId: 'workspace-1', sessionId: 'session-1' }
    const service: HostService = {
      ...stub,
      snapshot: () => ({ ...base, session: { mode: 'coding', status: 'ready' }, coding: {
        workspaceRoot: HELLO.workspaceRoot, workspaceId: context.workspaceId, sessionId: context.sessionId,
        permissionMode: 'read-only', messages: [], toolCalls: [],
      } }),
      async compactContextOutcome() { return 'already-compacted' },
    }
    const port = fakePort()
    const host = runHostProcess({ port, createService: () => service })
    try {
      port.send({ ...HELLO, mode: 'coding' })
      await host.ready
      port.send(call('compact', 'codingAction', { kind: 'compact', context }))
      expect(await waitForResult(port, 'compact')).toMatchObject({ ok: true, value: { sessionId: 'session-1', compact: 'already-compacted' } })
    } finally { await host.dispose() }
  })

  it('撤回兼容入口从当前可信预览取 revision 并恢复真实文件', async () => {
    const root = fixture.temp()
    const file = join(root, 'file.txt')
    writeFileSync(file, 'before\n')
    const service = await fixture.open(root, [{ toolCalls: [{ id: 'edit', name: 'edit_file', arguments: { path: 'file.txt', edits: [{ oldText: 'before', newText: 'agent' }] } }] }, { text: 'done' }])
    await service.start()
    await service.prompt('edit file')
    expect(readFileSync(file, 'utf8')).toBe('agent\n')
    const port = fakePort()
    const host = runHostProcess({ port, createService: () => service })
    try {
      port.send({ ...HELLO, workspaceRoot: root, mode: 'coding' })
      await host.ready
      port.send(call('legacy-revert', 'revertChanges'))
      expect(await waitForResult(port, 'legacy-revert')).toMatchObject({ ok: true, value: { reverted: ['file.txt'], conflicts: [] } })
      expect(readFileSync(file, 'utf8')).toBe('before\n')
    } finally { await host.dispose() }
  })

  it.each(['chat', 'task'] as const)('%s 按模式决定是否读取磁盘成功契约', async (mode) => {
    const root = mkdtempSync(join(tmpdir(), 'host-contract-mode-'))
    writeFileSync(join(root, 'harness.contract.json'), 'malformed fixture')
    const port = fakePort()
    const host = runHostProcess({ port, env: {} })
    try {
      port.send({ ...HELLO, workspaceRoot: root, mode })
      await host.ready
      port.send(call('contract-snapshot', 'snapshot'))
      const result = await waitForResult(port, 'contract-snapshot')
      expect(result).toMatchObject({ ok: true, value: { snapshot: { session: mode === 'chat'
        ? { status: 'idle', mode: 'chat', reason: 'model-not-configured' }
        : { status: 'failed', mode: 'task' } } } })
    } finally { await host.dispose(); rmSync(root, { recursive: true, force: true }) }
  })
  it('dispatches a writable Coding decision only for the active run, turn and approval', async () => {
    const port = fakePort()
    const { service } = stubService()
    const base = service.snapshot()
    let decided = 0
    let pending = [{ ...base.pending[0]!, id: 'approval-1', runId: 'run-1' }]
    service.snapshot = () => ({ ...base, session: { mode: 'coding', status: 'ready' }, pending, coding: {
      workspaceRoot: HELLO.workspaceRoot, workspaceId: 'workspace-1', sessionId: 'session-1', activeTurnId: 'turn-1', permissionMode: 'workspace-write', messages: [], toolCalls: [],
    } })
    service.decide = () => { decided++; pending = []; return true }
    const host = runHostProcess({ port, createService: () => service })
    try {
      port.send({ ...HELLO, mode: 'coding' })
      await host.ready
      const context = { hostInstanceId: 'host-1', workspaceId: 'workspace-1', sessionId: 'session-1' }
      const input = { kind: 'decide', context, turnId: 'turn-1', runId: 'run-1', approvalId: 'approval-1', decision: 'approved' }
      for (const field of ['turnId', 'runId', 'approvalId']) {
        port.send(call(field, 'codingAction', { ...input, [field]: 'stale' }))
        expect(await waitForResult(port, field)).toMatchObject({ ok: false })
      }
      for (const field of ['hostInstanceId', 'workspaceId', 'sessionId']) {
        port.send(call(field, 'codingAction', { ...input, context: { ...context, [field]: 'stale' } }))
        expect(await waitForResult(port, field)).toMatchObject({ ok: false })
      }
      expect(decided).toBe(0)
      port.send(call('accept', 'codingAction', input))
      expect(await waitForResult(port, 'accept')).toMatchObject({ ok: true })
      port.send(call('duplicate', 'codingAction', input))
      expect(await waitForResult(port, 'duplicate')).toMatchObject({ ok: false })
      expect(decided).toBe(1)
      port.send(call('write-prompt', 'codingAction', { kind: 'prompt', context, text: 'go' }))
      expect(await waitForResult(port, 'write-prompt')).toMatchObject({ ok: true })
    } finally { await host.dispose() }
  })
  it('checks Host, workspace, session and turn before dispatching a scoped action', async () => {
    const port = fakePort()
    const { service } = stubService()
    const base = service.snapshot()
    let activeSession = 'session-1'
    let stopped = 0
    service.snapshot = () => ({ ...base, session: { status: 'ready', mode: 'coding' }, coding: {
      workspaceRoot: HELLO.workspaceRoot, workspaceId: 'workspace-1', sessionId: activeSession,
      activeTurnId: 'turn-2', permissionMode: 'read-only', toolCalls: [], messages: [],
    } })
    service.switchSession = async (target) => { activeSession = target; return true }
    service.abort = async () => { stopped++; return true }
    const host = runHostProcess({ port, createService: () => service })
    const context = { hostInstanceId: 'host-1', workspaceId: 'workspace-1', sessionId: 'session-1' }
    try {
      port.send({ ...HELLO, mode: 'coding' })
      await host.ready
      const send = (id: string, action: unknown) => {
        port.send(call(id, 'codingAction', action))
        return waitForResult(port, id)
      }
      for (const [key, value] of Object.entries(context)) {
        const result = await send(`bad-${key}`, { kind: 'abort', context: { ...context, [key]: `${value}-stale` }, turnId: 'turn-2' })
        expect(result['ok']).toBe(false)
      }
      expect((await send('old-turn', { kind: 'abort', context, turnId: 'turn-1' }))['ok']).toBe(false)
      expect(stopped).toBe(0)
      expect(await send('switch', { kind: 'switchSession', context, targetSessionId: 'session-2' })).toMatchObject({ ok: true, value: { sessionId: 'session-2' } })
      expect((await send('old-session', { kind: 'prompt', context, text: 'go' }))['ok']).toBe(false)
      expect((await send('stop', { kind: 'abort', context: { ...context, sessionId: 'session-2' }, turnId: 'turn-2' }))['ok']).toBe(true)
      expect(stopped).toBe(1)
    } finally {
      await host.dispose()
    }
  })

  it('returns per-file revert conflicts as an action result instead of an RPC error', async () => {
    const port = fakePort()
    const { service } = stubService()
    const base = service.snapshot()
    service.snapshot = () => ({ ...base, session: { status: 'ready', mode: 'coding' }, coding: {
      workspaceRoot: HELLO.workspaceRoot, workspaceId: 'workspace-1', sessionId: 'session-1',
      permissionMode: 'workspace-write', toolCalls: [], messages: [],
    } })
    service.revertChanges = async () => ({ reverted: ['safe.txt'], conflicts: ['user-edit.txt'] })
    const host = runHostProcess({ port, createService: () => service })
    try {
      port.send({ ...HELLO, mode: 'coding' })
      await host.ready
      port.send(call('revert', 'codingAction', { kind: 'revertChanges', context: {
        hostInstanceId: 'host-1', workspaceId: 'workspace-1', sessionId: 'session-1',
      }, revision: 'revision-1' }))
      expect(await waitForResult(port, 'revert')).toMatchObject({ ok: true, value: {
        sessionId: 'session-1', revertChanges: { reverted: ['safe.txt'], conflicts: ['user-edit.txt'] },
      } })
    } finally { await host.dispose() }
  })

  it('dispatches recovery acknowledgment only to the current Coding context', async () => {
    const port = fakePort()
    const { service } = stubService()
    const base = service.snapshot()
    const acknowledged: { recoveryId: string; revision: number }[] = []
    service.snapshot = () => ({ ...base, session: { status: 'ready', mode: 'coding' }, coding: {
      workspaceRoot: HELLO.workspaceRoot, workspaceId: 'workspace-1', sessionId: 'session-1',
      permissionMode: 'workspace-write', toolCalls: [], messages: [],
    } })
    service.acknowledgeQueueRecovery = async input => { acknowledged.push(input); return input.revision === 2 }
    const host = runHostProcess({ port, createService: () => service })
    try {
      port.send({ ...HELLO, mode: 'coding' })
      await host.ready
      const context = { hostInstanceId: 'host-1', workspaceId: 'workspace-1', sessionId: 'session-1' }
      const send = (id: string, sessionId: string, revision: number) => {
        port.send(call(id, 'codingAction', { kind: 'acknowledgeQueueRecovery', context: { ...context, sessionId }, recoveryId: 'recovery-1', revision }))
        return waitForResult(port, id)
      }
      expect(await send('ack-stale', 'other-session', 2)).toMatchObject({ ok: false })
      expect(await send('ack-current', 'session-1', 2)).toMatchObject({ ok: true, value: { sessionId: 'session-1' } })
      expect(await send('ack-old-revision', 'session-1', 1)).toMatchObject({ ok: false })
      expect(acknowledged).toEqual([{ recoveryId: 'recovery-1', revision: 2 }, { recoveryId: 'recovery-1', revision: 1 }])
    } finally { await host.dispose() }
  })

  it('握手后发 ready，随后推送事件并响应 snapshot', async () => {
    const port = fakePort()
    const host = runHostProcess({ port, createService: () => stubService().service, pid: 4242, hostVersion: '9.9.9' })
    port.send(HELLO)
    await host.ready

    const ready = port.sent[0] as Record<string, unknown>
    expect(ready).toMatchObject({
      t: 'ready',
      protocol: PROTOCOL_VERSION,
      hostInstanceId: 'host-1',
      pid: 4242,
      hostVersion: '9.9.9',
    })

    const event = port.sent.find(
      (frame) => (frame as Record<string, unknown>)['t'] === 'event',
    ) as Record<string, unknown>
    expect(event['seq']).toBeGreaterThan(0)

    port.send(call('c1', 'snapshot'))
    const result = await waitForResult(port, 'c1')
    expect(result['ok']).toBe(true)
    const value = result['value'] as { seq: number; snapshot: SnapshotV1 }
    expect(value.seq).toBe(event['seq'])
    expect(value.snapshot.session.runId).toBe('run-1')

    await host.dispose()
  })

  it('拒绝来自其他实例或非法入参的调用', async () => {
    const port = fakePort()
    const host = runHostProcess({ port, createService: () => stubService().service })
    port.send(HELLO)
    await host.ready

    port.send(call('c2', 'snapshot', undefined, 'host-0'))
    const stale = await waitForResult(port, 'c2')
    expect(stale['ok']).toBe(false)
    expect((stale['error'] as { code: string }).code).toBe('host-exit')

    port.send(call('c3', 'prompt', {}))
    const bad = await waitForResult(port, 'c3')
    expect(bad['ok']).toBe(false)
    expect((bad['error'] as { code: string }).code).toBe('bad-params')

    await host.dispose()
  })

  it('受理 prompt 后立即返回 runId；忙碌时回 busy', async () => {
    const port = fakePort()
    const host = runHostProcess({ port, createService: () => stubService().service })
    port.send(HELLO)
    await host.ready

    port.send(call('c4', 'prompt', { text: 'go' }))
    const accepted = await waitForResult(port, 'c4')
    expect(accepted['ok']).toBe(true)
    expect(accepted['value']).toEqual({ accepted: true, runId: 'run-1' })

    port.send(call('c5', 'prompt', { text: 'again' }))
    const busy = await waitForResult(port, 'c5')
    expect(busy['ok']).toBe(false)
    expect((busy['error'] as { code: string }).code).toBe('busy')

    await host.dispose()
  })

  it('审批决策绑定 Run：不匹配时直接返回 false', async () => {
    const port = fakePort()
    const host = runHostProcess({ port, createService: () => stubService().service })
    port.send(HELLO)
    await host.ready

    // 演示快照里的审批属于 demo-run，不属于 run-1。
    port.send(call('c6', 'decide', { runId: 'run-1', approvalId: 'demo-proposal-1', decision: 'approved' }))
    const result = await waitForResult(port, 'c6')
    expect(result['ok']).toBe(true)
    expect(result['value']).toBe(false)

    await host.dispose()
  })

  it('审批被 Host 收敛后卡片消失，迟到动作无效（S5）', async () => {
    const port = fakePort()
    const host = runHostProcess({ port, createService: () => createDemoService() })
    port.send(HELLO)
    await host.ready

    port.send(call('d0', 'snapshot'))
    const first = await waitForResult(port, 'd0')
    const before = (first['value'] as { snapshot: SnapshotV1 }).snapshot
    const item = before.pending[0]
    expect(item?.id).toBe('demo-proposal-1')

    port.send(call('d1', 'decide', { runId: item?.runId, approvalId: item?.id, decision: 'approved' }))
    expect((await waitForResult(port, 'd1'))['value']).toBe(true)

    const events = port.sent.filter(
      (frame) => typeof frame === 'object' && frame !== null && (frame as Record<string, unknown>)['t'] === 'event',
    ) as { snapshot: SnapshotV1; seq: number }[]
    expect(events.at(-1)?.snapshot.pending).toHaveLength(0)

    // 用完全相同的旧审批再发一次：Host 已经收敛，不允许再派发。
    port.send(call('d2', 'decide', { runId: item?.runId, approvalId: item?.id, decision: 'approved' }))
    expect((await waitForResult(port, 'd2'))['value']).toBe(false)

    port.send(call('d3', 'snapshot'))
    const after = (await waitForResult(port, 'd3'))['value'] as { snapshot: SnapshotV1 }
    expect(after.snapshot.pending).toHaveLength(0)
    expect(after.snapshot.runState).toBe('awaiting_verification')

    await host.dispose()
  })

  it('shutdown 先回执再关端口', async () => {
    const port = fakePort()
    const stub = stubService()
    const host = runHostProcess({ port, createService: () => stub.service })
    port.send(HELLO)
    await host.ready

    port.send(call('c7', 'shutdown'))
    const result = await waitForResult(port, 'c7')
    expect(result['value']).toEqual({ disposed: true })
    await host.done
    expect(port.closed).toBe(true)
    expect(stub.disposed()).toBe(1)
  })

  it('providers 方法按 op 路由到服务并以带 op 的结果回执', async () => {
    const port = fakePort()
    const stub = stubService()
    stub.service.providerStatus = async () => ({
      providers: [{ id: 'anthropic', name: 'Anthropic', configured: true, kind: 'api-key', canApiKey: true }],
      modelsPath: 'C:/agent/models.json',
      authPath: 'C:/agent/auth.json',
    })
    const saveEndpoint = { id: 'mcu-custom-x', name: 'X', baseUrl: 'http://x', models: [], hasKey: false }
    stub.service.saveCustomEndpoint = () => saveEndpoint
    stub.service.listCustomEndpoints = () => [saveEndpoint]
    stub.service.probeCustomEndpoint = async () => [{ id: 'm1' }]
    stub.service.refreshModelCatalog = async () => ({
      models: [{ providerId: 'opencode-go', providerName: 'OpenCode Go', modelId: 'deepseek-v4.1-flash', modelName: 'DeepSeek V4.1 Flash', reasoningEfforts: ['high'] }],
      aborted: false,
      failedProviders: [],
    })
    const host = runHostProcess({ port, createService: () => stub.service })
    try {
      port.send({ ...HELLO, mode: 'coding' })
      await host.ready

      port.send(call('p-status', 'providers', { op: 'status' }))
      expect(await waitForResult(port, 'p-status')).toMatchObject({
        ok: true, value: { op: 'status', status: { providers: [{ id: 'anthropic', configured: true }] } },
      })

      port.send(call('p-save', 'providers', {
        op: 'saveEndpoint',
        endpoint: { name: 'X', baseUrl: 'http://x', models: [] },
      }))
      expect(await waitForResult(port, 'p-save')).toMatchObject({
        ok: true, value: { op: 'saveEndpoint', endpoint: { id: 'mcu-custom-x' }, endpoints: [{ id: 'mcu-custom-x' }] },
      })

      port.send(call('p-probe', 'providers', { op: 'probeEndpoint', baseUrl: 'http://x' }))
      expect(await waitForResult(port, 'p-probe')).toMatchObject({
        ok: true, value: { op: 'probeEndpoint', result: { ok: true, models: [{ id: 'm1' }] } },
      })

      port.send(call('p-refresh', 'providers', { op: 'refreshModelCatalog', providerId: 'opencode-go' }))
      expect(await waitForResult(port, 'p-refresh')).toMatchObject({
        ok: true,
        value: {
          op: 'refreshModelCatalog',
          models: [{ providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash' }],
          aborted: false,
          failedProviders: [],
        },
      })
    } finally {
      await host.dispose()
    }
  })
})
