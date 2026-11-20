import { randomUUID } from 'node:crypto'
import { runOperationHost, type OperationHostPort } from './service.js'
import { watchParentProcess } from './parent-watchdog.js'

interface ParentPortLike {
  postMessage(message: unknown): void
  on(event: 'message', listener: (event: { data: unknown }) => void): void
  off(event: 'message', listener: (event: { data: unknown }) => void): void
}

type AuthorizationReply = { sessionId: string; sessionTier: 'read_only' | 'workspace_write' | 'danger_full_access' }

function isAuthorizationReply(value: unknown): value is { requestId: string; sessionId?: unknown; sessionTier?: unknown } {
  return typeof value === 'object' && value !== null && (value as { type?: unknown }).type === 'build-authorization'
}

export function serveOperationHost(): void {
  const parent = (process as unknown as { parentPort?: ParentPortLike }).parentPort
  if (parent === undefined) throw new Error('operation host must run inside Electron utilityProcess')
  const databasePath = process.env['MCU_OPERATION_DB_PATH']
  if (databasePath === undefined || databasePath.trim() === '') throw new Error('MCU_OPERATION_DB_PATH is required')

  // 主进程与 Host 共用同一条消息通道：授权回执按 requestId 分流，其余交给服务层。
  const authorizationWaiters = new Map<string, (reply: unknown) => void>()
  const serviceListeners = new Set<(message: unknown) => void>()
  parent.on('message', (event) => {
    const data = event.data
    if (isAuthorizationReply(data)) {
      const waiter = authorizationWaiters.get(data.requestId)
      if (waiter !== undefined) {
        authorizationWaiters.delete(data.requestId)
        waiter(data)
      }
      return
    }
    for (const listener of serviceListeners) listener(data)
  })

  const port: OperationHostPort = {
    postMessage: message => {
      try {
        parent.postMessage(message)
      } catch {
        // 父进程已经消失时回执无法送达；由父进程看护负责停机，不能让回执异常打断收敛。
      }
    },
    onMessage: listener => {
      serviceListeners.add(listener)
      return () => serviceListeners.delete(listener)
    },
  }

  /** 派发前向主进程重新要一次当前会话与权限档；超时或非法回执一律按失效处理。 */
  const requestAuthorization = (input: {
    operationId: string
    projectRoot: string
    sessionId: string
  }): Promise<AuthorizationReply | undefined> => new Promise((resolve) => {
    const requestId = `auth-${randomUUID()}`
    const timer = setTimeout(() => {
      authorizationWaiters.delete(requestId)
      resolve(undefined)
    }, 5_000)
    timer.unref?.()
    authorizationWaiters.set(requestId, (reply) => {
      clearTimeout(timer)
      if (typeof reply !== 'object' || reply === null) {
        resolve(undefined)
        return
      }
      const frame = reply as { sessionId?: unknown; sessionTier?: unknown }
      const tier = frame.sessionTier
      if (typeof frame.sessionId !== 'string'
        || (tier !== 'read_only' && tier !== 'workspace_write' && tier !== 'danger_full_access')) {
        resolve(undefined)
        return
      }
      resolve({ sessionId: frame.sessionId, sessionTier: tier })
    })
    try {
      parent.postMessage({ type: 'build-authorization-request', requestId, ...input })
    } catch {
      clearTimeout(timer)
      authorizationWaiters.delete(requestId)
      resolve(undefined)
    }
  })

  const host = runOperationHost({ port, databasePath, authorizationProvider: requestAuthorization })
  // 主进程被强杀时不会执行退出清理，Host 继续持有 Job 句柄会让执行子进程残留。
  // 先停执行链再退出，句柄随进程结束关闭，Job 的 kill-on-close 才会生效。
  const watchdog = watchParentProcess({
    onGone: () => {
      void host.shutdown().catch(() => undefined).finally(() => process.exit(0))
      const forced = setTimeout(() => process.exit(0), 5_000)
      forced.unref?.()
    },
  })
  void host.done.then(() => {
    watchdog.stop()
    setImmediate(() => process.exit(0))
  })
}
