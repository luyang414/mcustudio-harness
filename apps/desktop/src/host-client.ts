/**
 * Electron main 侧的 Host 客户端：进程生命周期 + 私有端口帧循环。
 * 不导入 Host 实现，只依赖协议与 `HostProcessLike` 抽象，便于用假进程测。
 */

import { randomUUID } from 'node:crypto'
import {
  beginHostInstance,
  decideHostEvent,
  parseHostFrame,
  parseHostResult,
  PROTOCOL_VERSION,
  type ActiveTaskView,
  type DesktopView,
  type HostCursor,
  type HostMethod,
  type MethodParams,
  type MethodResults,
  type ProjectBuildReplyFrame,
  type ProjectBuildResult,
  type ProjectBuildRequestFrame,
  type SessionMode,
  type SnapshotV1,
} from '@agent-desktop/desktop-protocol'

/** 与 Electron `UtilityProcess` + `MessagePortMain` 合成后的最小接口。 */
export interface HostProcessLike {
  readonly pid: number
  postMessage(message: unknown): void
  onMessage(listener: (message: unknown) => void): () => void
  onExit(listener: (code: number) => void): () => void
  kill(): void
}

export interface HostTransport {
  spawn(): HostProcessLike
}

export interface HostClientOptions {
  transport: HostTransport
  workspaceRoot: string
  sessionId: string
  mode: SessionMode
  hostVersion?: string
  readyTimeoutMs?: number
  callTimeoutMs?: number
  shutdownTimeoutMs?: number
  nextViewRevision?(): number
  onView?(view: DesktopView): void
  readProjectBuilds?(sessionId: string, scope: ProjectBuildRequestFrame['scope'], operationId?: string): Promise<readonly ProjectBuildResult[]>
}

export class HostRpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'HostRpcError'
  }
}

export interface HostClient {
  start(): Promise<void>
  readonly connected: boolean
  readonly instanceId: string | undefined
  readonly pid: number | undefined
  /** 最近一次接受的快照；未连接时为 undefined。 */
  snapshot(): SnapshotV1 | undefined
  view(): DesktopView
  call<M extends HostMethod>(method: M, params: MethodParams[M]): Promise<MethodResults[M]>
  activeTasks(): Promise<readonly ActiveTaskView[]>
  restart(): Promise<void>
  dispose(): Promise<void>
  shutdownForExit(): Promise<void>
  /** 观测用：跳号次数（帧丢失）；不参与合并决策。 */
  readonly gapCount: number
}

interface PendingCall {
  method: HostMethod
  resolve(value: unknown): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

export function createHostClient(options: HostClientOptions): HostClient {
  const callTimeoutMs = options.callTimeoutMs ?? 30_000
  const readyTimeoutMs = options.readyTimeoutMs ?? 15_000
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? 3_000

  let process: HostProcessLike | undefined
  let exited = false
  let shutdownAcknowledged = false
  let offMessage: (() => void) | undefined
  let offExit: (() => void) | undefined
  let instanceId: string | undefined
  let pid: number | undefined
  let connected = false
  let snapshot: SnapshotV1 | undefined
  let revision = options.nextViewRevision?.() ?? 0
  let cursor: HostCursor = beginHostInstance('')
  let gaps = 0
  const pending = new Map<string, PendingCall>()
  let nextCallId = 0
  let starting: Promise<void> | undefined
  let rejectHandshake: ((error: Error) => void) | undefined
  let buildReadProcess: HostProcessLike | undefined

  const view = (): DesktopView => {
    const connection: DesktopView['connection'] = connected
      ? 'connected'
      : instanceId === undefined
        ? 'starting'
        : 'disconnected'
    return {
      viewRevision: revision,
      connection,
      ...(instanceId === undefined ? {} : { hostInstanceId: instanceId }),
      ...(pid === undefined ? {} : { host: { pid } }),
      ...(connected && snapshot !== undefined ? { snapshot } : {}),
    }
  }

  const notify = (): void => {
    revision = options.nextViewRevision?.() ?? revision + 1
    options.onView?.(view())
  }

  const failPending = (error: Error): void => {
    for (const [id, entry] of Array.from(pending)) {
      pending.delete(id)
      clearTimeout(entry.timer)
      entry.reject(error)
    }
  }

  const settle = (frame: { id: string; ok: boolean; value?: unknown; error?: { code: string; message: string } }): void => {
    const entry = pending.get(frame.id)
    if (entry === undefined) return
    pending.delete(frame.id)
    clearTimeout(entry.timer)
    if (!frame.ok) {
      entry.reject(new HostRpcError(frame.error?.code ?? 'bad-params', frame.error?.message ?? 'host error'))
      return
    }
    const parsed = parseHostResult(entry.method, frame.value)
    if (!parsed.ok) {
      entry.reject(new HostRpcError(parsed.error.code, `${parsed.error.path}: ${parsed.error.message}`))
      return
    }
    entry.resolve(parsed.value)
  }

  const onFrame = (raw: unknown): void => {
    const parsed = parseHostFrame(raw)
    if (!parsed.ok) return
    const frame = parsed.value
    if (instanceId !== undefined && frame.hostInstanceId !== instanceId) return
    if (frame.t === 'ready') {
      // ready 只在 start 的握手阶段有意义；其余时刻说明对端状态错乱，忽略。
      return
    }
    if (frame.t === 'result') {
      settle(frame)
      return
    }
    if (frame.t === 'project-build-request') {
      const source = process
      if (!connected || frame.hostInstanceId !== instanceId || source === undefined || buildReadProcess === source) return
      buildReadProcess = source
      void (async () => {
        let records: ProjectBuildReplyFrame['records'] = null
        try {
          records = (frame.operationId === undefined ? await options.readProjectBuilds?.(frame.sessionId, frame.scope)
            : await options.readProjectBuilds?.(frame.sessionId, frame.scope, frame.operationId)) ?? null
        } catch {
          // A failed read is distinct from a project with no operations.
        } finally {
          if (buildReadProcess === source) buildReadProcess = undefined
        }
        if (connected && process === source && instanceId === frame.hostInstanceId) {
          try {
            const reply: ProjectBuildReplyFrame = { t: 'project-build-reply', hostInstanceId: frame.hostInstanceId, id: frame.id, records }
            source.postMessage(reply)
          } catch {
            // A disconnected Host settles through its request timeout.
          }
        }
      })()
      return
    }
    const decision = decideHostEvent(cursor, frame)
    if (!decision.accept) return
    if (decision.gap) gaps += 1
    cursor = decision.cursor
    snapshot = frame.snapshot
    notify()
  }

  const attach = (spawned: HostProcessLike): void => {
    process = spawned
    exited = false
    shutdownAcknowledged = false
    pid = spawned.pid
    offMessage = spawned.onMessage(onFrame)
    offExit = spawned.onExit(() => {
      exited = true
      const wasConnected = connected
      connected = false
      pid = undefined
      rejectHandshake?.(new HostRpcError('host-exit', 'host process exited before ready'))
      failPending(new HostRpcError('host-exit', 'host process exited'))
      if (wasConnected) {
        notify()
      }
    })
  }

  const post = (frame: unknown): void => {
    process?.postMessage(frame)
  }

  const handshake = (nextInstanceId: string): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      rejectHandshake = (error) => {
        cleanup()
        reject(error)
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new HostRpcError('timeout', 'host did not become ready'))
      }, readyTimeoutMs)
      const stop = process?.onMessage((raw) => {
        const parsed = parseHostFrame(raw)
        if (!parsed.ok || parsed.value.t !== 'ready') return
        if (parsed.value.hostInstanceId !== nextInstanceId) return
        cleanup()
        instanceId = nextInstanceId
        pid = parsed.value.pid
        connected = true
        cursor = beginHostInstance(nextInstanceId)
        notify()
        resolve()
      })
      const cleanup = (): void => {
        clearTimeout(timer)
        stop?.()
        rejectHandshake = undefined
      }
      post({
        t: 'hello',
        protocol: PROTOCOL_VERSION,
        hostInstanceId: nextInstanceId,
        workspaceRoot: options.workspaceRoot,
        mode: options.mode,
        sessionId: options.sessionId,
      })
    })

  const start = async (): Promise<void> => {
    if (connected) return
    if (starting !== undefined) return starting
    starting = (async () => {
      const nextInstanceId = randomUUID()
      attach(options.transport.spawn())
      await handshake(nextInstanceId)
    })()
    try {
      await starting
    } catch (error) {
      rejectHandshake?.(error instanceof Error ? error : new Error(String(error)))
      teardown()
      connected = false
      instanceId = undefined
      pid = undefined
      snapshot = undefined
      notify()
      throw error
    } finally {
      starting = undefined
    }
  }

  const call = <M extends HostMethod>(method: M, params: MethodParams[M]): Promise<MethodResults[M]> => {
    if (!connected || instanceId === undefined || process === undefined) {
      return Promise.reject(new HostRpcError('not-ready', 'host is not ready'))
    }
    const id = `main-${(nextCallId += 1)}`
    return new Promise<MethodResults[M]>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new HostRpcError('timeout', `${method} timed out`))
      }, method === 'shutdown' ? shutdownTimeoutMs : callTimeoutMs)
      pending.set(id, {
        method,
        resolve: (value) => resolve(value as MethodResults[M]),
        reject,
        timer,
      })
      post({ t: 'call', hostInstanceId: instanceId, id, method, params })
    })
  }

  const teardown = (kill = true): void => {
    offMessage?.()
    offExit?.()
    offMessage = undefined
    offExit = undefined
    if (kill) process?.kill()
    process = undefined
  }

  const dispose = async (): Promise<void> => {
    rejectHandshake?.(new HostRpcError('host-exit', 'host client disposed'))
    if (process !== undefined && connected) {
      try {
        await call('shutdown', undefined)
      } catch {
        // 关闭失败不阻塞退出：下面还有 kill 兜底。
      }
    }
    reset()
  }

  function reset(kill = true): void {
    failPending(new HostRpcError('host-exit', 'host client disposed'))
    connected = false
    instanceId = undefined
    pid = undefined
    snapshot = undefined
    teardown(kill)
  }

  const shutdownForExit = async (): Promise<void> => {
    if (starting !== undefined) await starting
    const owner = process
    if (owner === undefined) return
    if (!shutdownAcknowledged) {
      await call('shutdown', undefined)
      shutdownAcknowledged = true
    }
    if (process !== owner) throw new HostRpcError('host-exit', 'Coding Host changed during shutdown')
    if (!exited) {
      await new Promise<void>((resolve, reject) => {
        const off = owner.onExit(() => {
          clearTimeout(timer)
          off()
          resolve()
        })
        const timer = setTimeout(() => {
          off()
          reject(new HostRpcError('timeout', 'Coding Host did not exit after shutdown'))
        }, shutdownTimeoutMs)
        // 清理已由 Host 回执确认。与 dispose 一样收掉进程，再等待实际退出事件。
        owner.kill()
      })
    }
    if (process !== owner) throw new HostRpcError('host-exit', 'Coding Host changed during shutdown')
    reset(false)
    notify()
  }

  return {
    start,
    get connected() {
      return connected
    },
    get instanceId() {
      return instanceId
    },
    get pid() {
      return pid
    },
    snapshot: () => (connected ? snapshot : undefined),
    view,
    call,
    activeTasks: () => call('activeTasks', undefined),
    async restart() {
      await dispose()
      notify()
      await start()
    },
    dispose,
    shutdownForExit,
    get gapCount() {
      return gaps
    },
  }
}
