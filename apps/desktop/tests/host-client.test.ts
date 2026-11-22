import { describe, expect, it, vi } from 'vitest'
import { PROTOCOL_VERSION, type SnapshotV1 } from '@agent-desktop/desktop-protocol'
import { createHostClient, type HostProcessLike, type HostTransport } from '../src/host-client.ts'

const SNAPSHOT: SnapshotV1 = {
  connected: true,
  runState: 'running',
  enforcement: { mode: 'workspace-write', level: 'acl', reasons: [] },
  pending: [],
  changedFiles: [],
  mcp: [],
  session: { status: 'ready', mode: 'task', runId: 'run-1' },
  recovery: { orphanRuns: [], unknownExecutions: [] },
  transcript: [],
}

interface FakeHost {
  transport: HostTransport
  readonly sent: Record<string, unknown>[]
  toClient(message: unknown): void
  exit(code?: number): void
  readonly killed: number
  readonly listeners: number
}

function fakeHost(postError?: Error): FakeHost {
  const sent: Record<string, unknown>[] = []
  const messageListeners = new Set<(message: unknown) => void>()
  const exitListeners = new Set<(code: number) => void>()
  let killed = 0
  const process: HostProcessLike = {
    pid: 100,
    postMessage(message) {
      if (postError !== undefined) throw postError
      sent.push(message as Record<string, unknown>)
    },
    onMessage(listener) {
      messageListeners.add(listener)
      return () => messageListeners.delete(listener)
    },
    onExit(listener) {
      exitListeners.add(listener)
      return () => exitListeners.delete(listener)
    },
    kill() {
      killed += 1
    },
  }
  return {
    transport: { spawn: () => process },
    sent,
    get killed() {
      return killed
    },
    get listeners() { return messageListeners.size + exitListeners.size },
    toClient(message) {
      for (const listener of Array.from(messageListeners)) listener(message)
    },
    exit(code = 1) {
      for (const listener of Array.from(exitListeners)) listener(code)
    },
  }
}

function client(host: FakeHost, overrides: Record<string, unknown> = {}) {
  return createHostClient({
    transport: host.transport,
    workspaceRoot: 'C:\\work\\mcu-blink',
    sessionId: 'session-1',
    mode: 'task',
    readyTimeoutMs: 500,
    callTimeoutMs: 500,
    shutdownTimeoutMs: 500,
    ...overrides,
  })
}

function readyFrame(instanceId: string) {
  return { t: 'ready', protocol: PROTOCOL_VERSION, hostInstanceId: instanceId, pid: 4242, hostVersion: '0.0.0' }
}

function eventFrame(seq: number, instanceId: string, snapshot: SnapshotV1 = SNAPSHOT) {
  return { t: 'event', hostInstanceId: instanceId, seq, snapshot }
}

async function started(host: FakeHost, options?: Record<string, unknown>) {
  const created = client(host, options)
  const pending = created.start()
  const hello = host.sent[0] as { hostInstanceId: string }
  host.toClient(readyFrame(hello.hostInstanceId))
  await pending
  return { created, instanceId: hello.hostInstanceId }
}

describe('createHostClient', () => {
  it('reads build records only for the current Host without accepting caller project selectors', async () => {
    const host = fakeHost()
    const records = [{ operationId: 'op-1', lifecycle: 'ended', outcome: 'succeeded', hexAvailable: true }]
    const readProjectBuilds = vi.fn(async () => records)
    const { created, instanceId } = await started(host, { mode: 'coding', readProjectBuilds })
    const request = { t: 'project-build-request', hostInstanceId: instanceId, id: 'build-read', sessionId: 'origin', scope: 'session' }
    host.toClient({ ...request, hostInstanceId: 'stale' })
    host.toClient({ ...request, projectId: 'supplied-by-caller' })
    host.toClient({ ...request, scope: 'all' })
    host.toClient({ ...request, sessionId: undefined })
    expect(readProjectBuilds).not.toHaveBeenCalled()
    host.toClient(request)
    await vi.waitFor(() => expect(host.sent.at(-1)).toEqual({ t: 'project-build-reply', hostInstanceId: instanceId, id: 'build-read', records }))
    expect(readProjectBuilds).toHaveBeenCalledOnce()
    expect(readProjectBuilds).toHaveBeenCalledWith('origin', 'session')
    host.toClient({ ...request, id: 'project-read', scope: 'project' })
    await vi.waitFor(() => expect(readProjectBuilds).toHaveBeenLastCalledWith('origin', 'project'))
    host.exit()
    await created.dispose()
  })

  it('hello 发送失败也释放握手监听器和计时器', async () => {
    vi.useFakeTimers()
    const host = fakeHost(new Error('closed port'))
    const created = client(host)
    try {
      await expect(created.start()).rejects.toThrow('closed port')
      expect(host.killed).toBe(1)
      expect(host.listeners).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    } finally { await created.dispose(); vi.useRealTimers() }
  })
  it('握手超时清理进程及监听器，迟到 ready 无效且可以重新启动', async () => {
    vi.useFakeTimers()
    const host = fakeHost()
    const created = client(host, { readyTimeoutMs: 100 })
    try {
      const opening = expect(created.start()).rejects.toThrow(/did not become ready/)
      const staleId = host.sent[0]!['hostInstanceId'] as string
      await vi.advanceTimersByTimeAsync(100)
      await opening
      expect(host.killed).toBe(1)
      expect(host.listeners).toBe(0)
      expect(created.pid).toBeUndefined()
      expect(created.instanceId).toBeUndefined()
      host.toClient(readyFrame(staleId))
      expect(created.connected).toBe(false)
      const retry = created.start()
      const id = host.sent.at(-1)!['hostInstanceId'] as string
      host.toClient(readyFrame(staleId))
      expect(created.connected).toBe(false)
      host.toClient(readyFrame(id))
      await retry
      expect(created.connected).toBe(true)
      host.exit()
    } finally { await created.dispose(); vi.useRealTimers() }
  })

  it('停止未就绪的 Host 时立即取消握手并清理，迟到 ready 不复活', async () => {
    const host = fakeHost()
    const created = client(host)
    const opening = expect(created.start()).rejects.toThrow(/disposed/)
    const id = host.sent[0]!['hostInstanceId'] as string
    await created.dispose()
    await opening
    expect(host.listeners).toBe(0)
    expect(host.killed).toBe(1)
    host.toClient(readyFrame(id))
    expect(created.connected).toBe(false)
  })

  it('shutdown 卡住时使用独立短超时清理，不等待普通 RPC 超时', async () => {
    vi.useFakeTimers()
    const host = fakeHost()
    const { created } = await started(host, { callTimeoutMs: 30_000, shutdownTimeoutMs: 100 })
    try {
      const closing = created.dispose()
      await vi.advanceTimersByTimeAsync(100)
      expect(host.killed).toBe(1)
      expect(host.listeners).toBe(0)
      await closing
    } finally { host.exit(); vi.useRealTimers() }
  })

  it('keeps renderer revisions increasing when main replaces the client', async () => {
    let revision = 0
    const options = { nextViewRevision: () => ++revision }
    const firstHost = fakeHost()
    const first = await started(firstHost, options)
    firstHost.toClient(eventFrame(1, first.instanceId))
    firstHost.exit()
    const disconnected = first.created.view()
    await first.created.dispose()

    const secondHost = fakeHost()
    const second = await started(secondHost, options)
    expect(second.created.view().viewRevision).toBeGreaterThan(disconnected.viewRevision)
    secondHost.exit()
    await second.created.dispose()
  })

  it('握手发送 hello 并接受 ready', async () => {
    const host = fakeHost()
    const { created, instanceId } = await started(host)

    expect(host.sent[0]).toMatchObject({
      t: 'hello',
      protocol: PROTOCOL_VERSION,
      workspaceRoot: 'C:\\work\\mcu-blink',
      sessionId: 'session-1',
      mode: 'task',
    })
    expect(created.connected).toBe(true)
    expect(created.pid).toBe(4242)
    expect(created.view()).toMatchObject({
      connection: 'connected',
      hostInstanceId: instanceId,
      host: { pid: 4242 },
    })
    await created.dispose()
  })

  it('按实例与 seq 合并事件，重复或旧实例的帧被丢弃', async () => {
    const host = fakeHost()
    const { created, instanceId } = await started(host)
    const revisions: number[] = []
    const base = created.view().viewRevision

    host.toClient(eventFrame(0, instanceId))
    host.toClient(eventFrame(1, instanceId, { ...SNAPSHOT, runState: 'awaiting_approval' }))
    expect(created.view().viewRevision).toBe(base + 2)
    expect(created.snapshot()?.runState).toBe('awaiting_approval')

    host.toClient(eventFrame(1, instanceId))
    host.toClient(eventFrame(2, 'old-instance'))
    expect(created.view().viewRevision).toBe(base + 2)

    host.toClient(eventFrame(5, instanceId))
    expect(created.gapCount).toBe(1)
    revisions.push(created.view().viewRevision)
    expect(revisions).toEqual([base + 3])
    await created.dispose()
  })

  it('调用按 id 对应结果，非法结果被拒绝', async () => {
    const host = fakeHost()
    const { created, instanceId } = await started(host)

    const call = created.call('snapshot', undefined)
    const frame = host.sent.find((item) => item['t'] === 'call') as Record<string, unknown>
    expect(frame).toMatchObject({ method: 'snapshot', hostInstanceId: instanceId })
    host.toClient({ t: 'result', hostInstanceId: instanceId, id: frame['id'], ok: true, value: { seq: 0, snapshot: SNAPSHOT } })
    await expect(call).resolves.toMatchObject({ seq: 0 })

    const bad = created.call('decide', { runId: 'run-1', approvalId: 'a-1', decision: 'approved' })
    const badFrame = host.sent.filter((item) => item['t'] === 'call').at(-1) as Record<string, unknown>
    host.toClient({ t: 'result', hostInstanceId: instanceId, id: badFrame['id'], ok: true, value: 'yes' })
    await expect(bad).rejects.toThrow(/result/)
    await created.dispose()
  })

  it('Host 退出后断开、清空快照并拒绝在途调用', async () => {
    const host = fakeHost()
    const { created } = await started(host)
    const pending = created.call('activeTasks', undefined)
    const before = created.view().viewRevision

    host.exit(9)
    await expect(pending).rejects.toThrow(/exited/)
    expect(created.connected).toBe(false)
    expect(created.snapshot()).toBeUndefined()
    expect(created.view()).toMatchObject({ connection: 'disconnected' })
    expect(created.view().viewRevision).toBeGreaterThan(before)
    await created.dispose()
  })

  it('dispose 先发 shutdown 再杀进程', async () => {
    const host = fakeHost()
    const { created, instanceId } = await started(host)
    const closing = created.dispose()
    const shutdown = host.sent.filter((item) => item['t'] === 'call').at(-1) as Record<string, unknown>
    expect(shutdown['method']).toBe('shutdown')
    host.toClient({ t: 'result', hostInstanceId: instanceId, id: shutdown['id'], ok: true, value: { disposed: true } })
    await closing
    expect(host.killed).toBeGreaterThan(0)
  })

  it('应用退出等待 Coding Host 确认清理和进程实际退出', async () => {
    const host = fakeHost()
    const { created, instanceId } = await started(host)
    const closing = created.shutdownForExit()
    const shutdown = host.sent.at(-1)!
    const closed = vi.fn()
    void closing.then(closed)
    host.toClient({ t: 'result', hostInstanceId: instanceId, id: shutdown['id'], ok: true, value: { disposed: true } })
    await Promise.resolve()
    expect(host.killed).toBe(1)
    expect(closed).not.toHaveBeenCalled()
    host.exit(0)
    await closing
    expect(closed).toHaveBeenCalledOnce()
  })

  it('Coding Host 仅发 exit 而没有清理回执时，不确认释放', async () => {
    const host = fakeHost()
    const { created } = await started(host)
    const closing = created.shutdownForExit()
    host.exit(1)
    await expect(closing).rejects.toThrow(/exited/)
    await created.dispose()
  })

  it('restart 用新实例重新握手', async () => {
    const host = fakeHost()
    const { created, instanceId } = await started(host)
    const restarting = created.restart()

    // restart 先走 shutdown 回执，再 fork 新实例。
    await new Promise((done) => setTimeout(done, 0))
    const shutdown = host.sent.filter((item) => item['t'] === 'call').at(-1) as Record<string, unknown>
    expect(shutdown['method']).toBe('shutdown')
    host.toClient({
      t: 'result',
      hostInstanceId: instanceId,
      id: shutdown['id'],
      ok: true,
      value: { disposed: true },
    })

    let hello: Record<string, unknown> | undefined
    for (let index = 0; index < 100 && hello === undefined; index += 1) {
      const frames = host.sent.filter((item) => item['t'] === 'hello')
      if (frames.length > 1) hello = frames[1] as Record<string, unknown>
      else await new Promise((done) => setTimeout(done, 5))
    }
    if (hello === undefined) throw new Error('restart did not send hello')
    expect(hello['hostInstanceId']).not.toBe(instanceId)
    host.toClient(readyFrame(hello['hostInstanceId'] as string))
    await restarting
    expect(created.connected).toBe(true)
    expect(created.instanceId).toBe(hello['hostInstanceId'])
    await created.dispose()
  })
})
