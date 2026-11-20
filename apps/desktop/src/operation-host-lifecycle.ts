import { OPERATION_DATABASE_SCHEMA_VERSION, OPERATION_HOST_PROTOCOL_VERSION } from '@agent-desktop/operation-host/protocol'
import type { OperationJobRegistry } from './operation-job-registry.js'

export interface OperationHostProcessLike {
  readonly pid?: number | undefined
  postMessage(message: unknown): void
  kill(): void
  on(event: 'message' | 'exit', listener: (value: unknown) => void): void
  off(event: 'message' | 'exit', listener: (value: unknown) => void): void
}

export interface OperationHostLifecycleOptions {
  spawn(): OperationHostProcessLike
  startupTimeoutMs?: number
  shutdownTimeoutMs?: number
  killTimeoutMs?: number
  onExit?(code: number): void
  onMessage?(message: unknown): void
  jobs?: OperationJobRegistry
  onJobError?(error: unknown): void
}

export class OperationHostLifecycle {
  private child: OperationHostProcessLike | undefined
  private ready = false
  private starting: Promise<void> | undefined
  private stopping: Promise<void> | undefined
  /** 已派发过 exit 的子进程：再次等待退出会永远等不到。 */
  private readonly exited = new WeakSet<OperationHostProcessLike>()
  private readonly startupTimeoutMs: number
  private readonly shutdownTimeoutMs: number
  private readonly killTimeoutMs: number

  constructor(private readonly options: OperationHostLifecycleOptions) {
    this.startupTimeoutMs = options.startupTimeoutMs ?? 10_000
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? 5_000
    this.killTimeoutMs = options.killTimeoutMs ?? 2_000
  }

  get running(): boolean {
    return this.ready && this.child !== undefined
  }

  start(): Promise<void> {
    if (this.running) return Promise.resolve()
    if (this.starting !== undefined) return this.starting
    const wrapped = this.startChild().finally(() => {
      if (this.starting === wrapped) this.starting = undefined
    })
    this.starting = wrapped
    return wrapped
  }

  stop(): Promise<void> {
    if (this.stopping !== undefined) return this.stopping
    const stopping = this.stopChild().finally(() => { this.stopping = undefined })
    this.stopping = stopping
    return stopping
  }

  send(message: unknown): boolean {
    if (!this.running || this.child === undefined) return false
    try {
      this.child.postMessage(message)
      return true
    } catch {
      return false
    }
  }

  private async startChild(): Promise<void> {
    const child = this.options.spawn()
    this.child = child
    this.ready = false
    let earlyExit: ((code: number) => void) | undefined
    let messageListener: ((value: unknown) => void) | undefined
    const exited = (value: unknown): void => {
      const code = typeof value === 'number' ? value : -1
      this.exited.add(child)
      if (messageListener !== undefined) child.off('message', messageListener)
      if (this.child === child) this.child = undefined
      this.ready = false
      this.options.onExit?.(code)
      // 启动期间退出必须立刻失败：否则调用方要等满 startupTimeoutMs 才知道 Host 没起来。
      earlyExit?.(code)
    }
    child.on('exit', exited)

    await new Promise<void>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout>
      const cleanupMessage = (): void => {
        if (messageListener !== undefined) child.off('message', messageListener)
        messageListener = undefined
      }
      const fail = (error: Error): void => {
        if (settled) return
        settled = true
        earlyExit = undefined
        clearTimeout(timer)
        cleanupMessage()
        child.kill()
        reject(error)
      }
      earlyExit = code => fail(new Error(`operation host exited before ready (code ${code})`))
      messageListener = (value: unknown): void => {
        if (typeof value === 'object' && value !== null && (value as { type?: unknown }).type === 'ready') {
          const frame = value as { protocolVersion?: unknown; schemaVersion?: unknown }
          if (frame.protocolVersion !== OPERATION_HOST_PROTOCOL_VERSION || frame.schemaVersion !== OPERATION_DATABASE_SCHEMA_VERSION) {
            fail(new Error('operation host protocol or schema version mismatch'))
            return
          }
          if (settled) return
          settled = true
          earlyExit = undefined
          clearTimeout(timer)
          this.ready = true
          resolve()
          return
        }
        if (this.ready && this.child === child) {
          this.handleJobMessage(child, value)
          this.options.onMessage?.(value)
        }
      }
      timer = setTimeout(() => fail(new Error('operation host startup timed out')), this.startupTimeoutMs)
      child.on('message', messageListener)
    })
  }

  private handleJobMessage(child: OperationHostProcessLike, value: unknown): void {
    const jobs = this.options.jobs
    if (jobs === undefined || typeof value !== 'object' || value === null) return
    const frame = value as { type?: unknown; operationId?: unknown; jobHandle?: unknown }
    if (typeof frame.operationId !== 'string') return
    try {
      if (frame.type === 'build-job-prepared' && typeof frame.jobHandle === 'string' && child.pid !== undefined) {
        jobs.adoptFromHost(frame.operationId, child.pid, frame.jobHandle)
        child.postMessage({ type: 'build-job-accepted', operationId: frame.operationId })
      } else if (frame.type === 'build-job-released') {
        jobs.release(frame.operationId)
      }
    } catch (error) {
      this.options.onJobError?.(error)
    }
  }

  async stopRetainedJobs(timeoutMs = 2_000): Promise<void> {
    const jobs = this.options.jobs
    if (jobs === undefined) return
    for (const id of jobs.listOperationIds()) {
      if (!jobs.release(id)) jobs.terminate(id)
    }
    const deadline = Date.now() + timeoutMs
    for (let pending = jobs.listOperationIds(); pending.length > 0; pending = jobs.listOperationIds()) {
      for (const id of pending) jobs.release(id)
      if (jobs.listOperationIds().length === 0) return
      if (Date.now() >= deadline) throw new Error('build Job resource release could not be confirmed')
      await new Promise<void>(resolve => setTimeout(resolve, 25))
    }
  }

  private async stopChild(): Promise<void> {
    const starting = this.starting
    if (starting !== undefined) await starting.catch(() => undefined)
    const child = this.child
    if (child === undefined) return
    if (this.ready) {
      let requested = false
      try {
        child.postMessage({ id: 'desktop-shutdown', method: 'shutdown' })
        requested = true
      } catch {
        // 子进程可能已崩溃但 exit 事件尚未派发；直接走强停，不再等优雅退出。
      }
      if (requested && await this.waitForExit(child, this.shutdownTimeoutMs)) return
    }
    child.kill()
    if (await this.waitForExit(child, this.killTimeoutMs)) return
    throw new Error('operation host did not exit after shutdown and kill')
  }

  /** 等待退出；超时返回 false，由调用方决定强停还是报错。 */
  private waitForExit(child: OperationHostProcessLike, timeoutMs: number): Promise<boolean> {
    if (this.exited.has(child)) return Promise.resolve(true)
    return new Promise<boolean>((resolve) => {
      const listener = (): void => {
        clearTimeout(timer)
        child.off('exit', listener)
        resolve(true)
      }
      const timer = setTimeout(() => {
        child.off('exit', listener)
        resolve(false)
      }, timeoutMs)
      child.on('exit', listener)
    })
  }
}
