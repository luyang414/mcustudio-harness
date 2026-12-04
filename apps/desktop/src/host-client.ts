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

/** 已发起但退出未确认的 Host 进程；切换/重启候选失败后仍必须纳入停机检查。 */
const pendingHostExits = new Set<HostProcessLike>()

function trackPendingExit(process: HostProcessLike): void {
  if (pendingHostExits.has(process)) return
  pendingHostExits.add(process)
  const off = process.onExit(() => {
    pendingHostExits.delete(process)
    off()
  })
}

/** 等待所有退出未确认的候选进程；超时则失败关闭，不能把空 PID 当成已停机。 */
export async function waitForPendingHostExits(timeoutMs = 30_000): Promise<void> {
  if (pendingHostExits.size === 0) return
  await Promise.all([...pendingHostExits].map(process => new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let off: (() => void) | undefined
    off = process.onExit(() => {
      if (timer !== undefined) clearTimeout(timer)
      off?.()
      pendingHostExits.delete(process)
      resolve()
    })
    timer = setTimeout(() => {
      off?.()
      reject(new HostRpcError('host-exit-timeout', 'candidate host process did not exit'))
    }, timeoutMs)
  })))
}

export interface HostClientOptions {
  transport: HostTransport
  workspaceRoot: string
  sessionId: string
  createInitialSession?: true
  mode: SessionMode
  hostVersion?: string
  readyTimeoutMs?: number
  callTimeoutMs?: number
  shutdownTimeoutMs?: number
  nextViewRevision?(): number
  onView?(view: DesktopView): void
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
  /** 等待进行中的启动/握手结束，不主动启动新 Host。 */
  waitForStart(): Promise<void>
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
  let startFailure: HostRpcError | undefined
  let rejectHandshake: ((error: Error) => void) | undefined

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
      if (startFailure !== undefined) {
        // 握手退出确认超时后进程才退出：保留的 PID 和监听在这时清空，重试才安全。
        startFailure = undefined
        reset()
      }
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
        ...(options.createInitialSession === true ? { createInitialSession: true } : {}),
      })
    })

  const startAttempt = async (): Promise<void> => {
    const nextInstanceId = randomUUID()
    attach(options.transport.spawn())
    try {
      await handshake(nextInstanceId)
    } catch (error) {
      rejectHandshake?.(error instanceof Error ? error : new Error(String(error)))
      const failed = process
      if (failed !== undefined && !exited) {
        const exitedCleanly = await new Promise<boolean>((resolve) => {
          let timer: ReturnType<typeof setTimeout> | undefined
          let off: (() => void) | undefined
          off = failed.onExit(() => { if (timer !== undefined) clearTimeout(timer); off?.(); resolve(true) })
          timer = setTimeout(() => { off?.(); resolve(false) }, shutdownTimeoutMs)
          failed.kill()
        })
        if (!exitedCleanly) {
          // 进程退出未确认：保留 PID 和监听，并把候选进程纳入全局停机检查。
          startFailure = new HostRpcError('host-exit-timeout', 'host process did not exit after startup failure')
          trackPendingExit(failed)
          throw startFailure
        }
      }
      teardown()
      connected = false
      instanceId = undefined
      pid = undefined
      snapshot = undefined
      notify()
      throw error
    }
  }

  const start = async (): Promise<void> => {
    if (connected) return
    if (startFailure !== undefined) throw startFailure
    if (starting !== undefined) return starting
    const attempt = startAttempt()
    starting = attempt
    try {
      await attempt
    } finally {
      if (starting === attempt) starting = undefined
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

  const teardown = (): void => {
    offMessage?.()
    offExit?.()
    offMessage = undefined
    offExit = undefined
    process = undefined
  }

  const dispose = async (): Promise<void> => {
    rejectHandshake?.(new HostRpcError('host-exit', 'host client disposed'))
    // 启动失败且退出未确认时不能清理句柄/监听，否则维护会误以为候选已经停机。
    if (startFailure !== undefined && process !== undefined) {
      trackPendingExit(process)
      return
    }
    const owner = process
    if (owner === undefined) {
      reset()
      return
    }
    if (connected && !shutdownAcknowledged) {
      try {
        await call('shutdown', undefined)
        shutdownAcknowledged = true
      } catch {
        // 关闭失败不阻塞退出：下面还有 kill 兜底。
      }
    }
    if (!exited) {
      // 已请求终止但未确认退出：跟踪句柄，维护和退出流程必须继续等待。
      trackPendingExit(owner)
      owner.kill()
    }
    reset()
  }

  function reset(): void {
    failPending(new HostRpcError('host-exit', 'host client disposed'))
    connected = false
    instanceId = undefined
    pid = undefined
    snapshot = undefined
    teardown()
  }

  const waitForStart = async (): Promise<void> => {
    if (starting !== undefined) {
      try {
        await starting
      } catch (error) {
        // 握手失败只有在进程确认退出后才安全；退出确认超时必须取消维护。
        if (error instanceof HostRpcError && error.code === 'host-exit-timeout') throw error
      }
    }
    if (startFailure !== undefined) throw startFailure
  }

  const waitForExit = async (owner: HostProcessLike): Promise<void> => {
    if (exited) return
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      let off: (() => void) | undefined
      off = owner.onExit(() => {
        if (timer !== undefined) clearTimeout(timer)
        off?.()
        resolve()
      })
      timer = setTimeout(() => {
        off?.()
        reject(new HostRpcError('timeout', 'Coding Host did not exit after shutdown'))
      }, shutdownTimeoutMs)
    })
  }

  const shutdownForExit = async (): Promise<void> => {
    if (starting !== undefined) {
      try { await starting } catch { /* 失败原因由退出确认决定。 */ }
    }
    const owner = process
    if (owner === undefined || exited) {
      reset()
      notify()
      return
    }
    let cleanupFailure: { error: unknown } | undefined
    if (connected && !shutdownAcknowledged) {
      try {
        await call('shutdown', undefined)
        shutdownAcknowledged = true
      } catch (error) {
        cleanupFailure = { error }
      }
    }
    if (process !== owner) throw new HostRpcError('host-exit', 'Coding Host changed during shutdown')
    // shutdown 等待期间可能已收到退出事件。只为仍在运行的进程登记退出监听。
    if (!exited) {
      trackPendingExit(owner)
      owner.kill()
      await waitForExit(owner)
    }
    if (process !== undefined && process !== owner) throw new HostRpcError('host-exit', 'Coding Host changed during shutdown')
    reset()
    notify()
    if (cleanupFailure !== undefined) throw cleanupFailure.error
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
    waitForStart,
    async restart() {
      await dispose()
      await waitForPendingHostExits()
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
