import { OPERATION_HOST_PROTOCOL_VERSION } from './protocol.js'
import { OperationStore, OPERATION_DATABASE_SCHEMA_VERSION, StoreError, type OperationInput } from './store.js'
import { OperationBuildScheduler, type BuildProcessFactory, type SchedulerOptions } from './build-scheduler.js'

export interface OperationHostPort {
  postMessage(message: unknown): void
  onMessage(listener: (message: unknown) => void): () => void
}

export interface OperationHostHandle {
  readonly done: Promise<void>
  /**
   * 宿主自己触发的停机（父进程消失等）。与 RPC `shutdown` 走同一状态机：
   * 先停执行链，再关库，最后让 `done` 完成。
   */
  shutdown(): Promise<void>
}

export interface OperationHostOptions {
  port: OperationHostPort
  databasePath: string
  buildProcessFactory?: BuildProcessFactory
  /** 测试用：注入监测适配层、时钟与工具身份读取。 */
  schedulerOptions?: ConstructorParameters<typeof OperationBuildScheduler>[3]
  /** 派发前向主进程核对当前会话与权限档。 */
  authorizationProvider?: SchedulerOptions['authorizationProvider']
}

function createScheduler(
  store: OperationStore,
  port: OperationHostPort,
  factory: BuildProcessFactory,
  options?: ConstructorParameters<typeof OperationBuildScheduler>[3],
): OperationBuildScheduler {
  return new OperationBuildScheduler(store, port, factory, options)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new Error(`invalid ${name}`)
  return value
}

export type RpcErrorCode =
  | 'INVALID_ARGUMENT'
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'STALE_CONTEXT'
  | 'UNAVAILABLE'
  | 'NOT_CANCELLABLE'
  | 'NOT_STOPPABLE'
  | 'REQUEST_CONFLICT'
  | 'INTERNAL'

function errorCodeFor(error: unknown): RpcErrorCode {
  if (!(error instanceof StoreError)) return 'INTERNAL'
  switch (error.code) {
    case 'NOT_FOUND': return 'NOT_FOUND'
    case 'STALE_CONTEXT': return 'STALE_CONTEXT'
    case 'REQUEST_CONFLICT': return 'REQUEST_CONFLICT'
    case 'CONFIG_CONFLICT': return 'STALE_CONTEXT'
    case 'PROJECT_BUSY': return 'UNAVAILABLE'
    case 'INVALID_STATE': return 'INVALID_ARGUMENT'
    default: return 'INTERNAL'
  }
}

const defaultBuildProcessFactory: BuildProcessFactory = {
  async prepare(request, onOutput) {
    if (process.platform !== 'win32') throw new Error('Windows Job build execution is unavailable on this platform')
    const { createWindowsBuildProcessFactory } = await import('./win32-build-process.js')
    return createWindowsBuildProcessFactory().prepare(request, onOutput)
  },
}

export function runOperationHost(options: OperationHostOptions): OperationHostHandle {
  const store = OperationStore.open(options.databasePath)
  const scheduler = createScheduler(
    store,
    options.port,
    options.buildProcessFactory ?? defaultBuildProcessFactory,
    {
      ...options.schedulerOptions,
      ...(options.authorizationProvider === undefined ? {} : { authorizationProvider: options.authorizationProvider }),
    },
  )
  let closing = false
  let resolveDone!: () => void
  const done = new Promise<void>(resolve => { resolveDone = resolve })

  // `off` 在订阅之后才有值；停机路径可能先于最后一行赋值发生，所以用可变引用。
  let off = (): void => {}
  const shutdown = async (replyId?: string): Promise<void> => {
    if (closing) return
    closing = true
    try {
      await scheduler.shutdown()
      off()
      store.close()
      // 回执必须在 `done` 完成前发出：调用方常在 `done` 之后立即读取最后一条回执。
      if (replyId !== undefined) options.port.postMessage({ id: replyId, ok: true, result: { stopped: true } })
      resolveDone()
    } catch (error) {
      closing = false
      throw error
    }
  }

  const finishShutdown = async (id: string): Promise<void> => {
    try {
      await shutdown(id)
    } catch (error) {
      options.port.postMessage({ id, ok: false, error: error instanceof Error ? error.message.slice(0, 256) : 'shutdown failed', code: 'INTERNAL' })
    }
  }

  off = options.port.onMessage((message) => {
    if (isRecord(message) && message['type'] === 'build-job-accepted' && typeof message['operationId'] === 'string') {
      scheduler.acceptJob(message['operationId'])
      return
    }
    if (closing) return
    if (!isRecord(message) || typeof message['id'] !== 'string' || message['id'].length < 1 || message['id'].length > 128) {
      options.port.postMessage({ type: 'protocol-error', error: 'invalid request id' })
      return
    }
    const id = message['id']
    try {
      const method = message['method']
      let result: unknown
      if (method === 'registerBuildConfig') {
        result = scheduler.registerConfig(message['snapshot'], message['envValues'])
      } else if (method === 'submitBuild') {
        result = scheduler.submit(message['input'])
      } else if (method === 'getOperation') {
        const read = store.getOperation(requiredString(message['operationId'], 'operationId'), {
          ...(typeof message['afterLogSeq'] === 'number' ? { afterLogSeq: message['afterLogSeq'] } : {}),
          ...(typeof message['limit'] === 'number' ? { limit: message['limit'] } : {}),
        })
        if (typeof message['projectId'] === 'string' && message['projectId'] !== read.operation.projectId) {
          throw new StoreError('NOT_FOUND', 'operation belongs to another project')
        }
        result = read
      } else if (method === 'listOperations') {
        result = store.listOperations(requiredString(message['projectId'], 'projectId'), {
          ...(typeof message['sessionId'] === 'string' ? { sessionId: message['sessionId'] } : {}),
          ...(typeof message['cursor'] === 'string' ? { cursor: message['cursor'] } : {}),
          ...(typeof message['limit'] === 'number' ? { limit: message['limit'] } : {}),
        })
      } else if (method === 'listPendingOperations') {
        const projectIds = message['projectIds']
        if (projectIds !== undefined && (!Array.isArray(projectIds)
          || projectIds.some(value => typeof value !== 'string' || value.trim() === '' || value.length > 512))) {
          throw new Error('invalid projectIds')
        }
        result = store.listPendingOperations(
          projectIds === undefined ? undefined : projectIds as string[],
          typeof message['limit'] === 'number' ? message['limit'] : 200,
        )
      } else if (method === 'confirmOperation') {
        const operationId = requiredString(message['operationId'], 'operationId')
        const digest = requiredString(message['planDigest'], 'planDigest')
        if (!/^[a-f0-9]{64}$/u.test(digest)) throw new Error('invalid planDigest')
        const decidedBy = typeof message['decidedBy'] === 'string' && /^user:[A-Za-z0-9._-]{1,64}$/u.test(message['decidedBy'])
          ? message['decidedBy']
          : 'user:page-confirm'
        // 确认必须带上当前会话与权限档：主进程在发送前重新解析，Host 再核对归属。
        const sessionId = requiredString(message['sessionId'], 'sessionId')
        const tier = message['sessionTier']
        if (tier !== 'read_only' && tier !== 'workspace_write' && tier !== 'danger_full_access') {
          throw new Error('invalid sessionTier')
        }
        // 确认要重新核对配置、工具与输入，可能触发 IO；异步回复，避免阻塞通道。
        void scheduler.confirm(operationId, digest, decidedBy, sessionId, tier).then(
          result => { options.port.postMessage({ id, ok: true, result }) },
          error => {
            const messageText = error instanceof Error ? error.message : 'confirmation failed'
            options.port.postMessage({ id, ok: false, error: messageText.slice(0, 256), code: errorCodeFor(error) })
          },
        )
        return
      } else if (method === 'cancelWaiting') {
        const operationId = requiredString(message['operationId'], 'operationId')
        const lifecycle = store.getOperation(operationId).operation.lifecycle
        if (lifecycle !== 'waiting' && lifecycle !== 'awaiting_confirmation') {
          throw new StoreError('INVALID_STATE', 'operation is already dispatched')
        }
        result = scheduler.stop(operationId)
      } else if (method === 'stopRunning') {
        const operationId = requiredString(message['operationId'], 'operationId')
        const lifecycle = store.getOperation(operationId).operation.lifecycle
        if (lifecycle !== 'running' && lifecycle !== 'stopping') {
          throw new StoreError('INVALID_STATE', 'operation is not running')
        }
        result = scheduler.stop(operationId)
      } else if (method === 'confirmResourcesReleased') {
        const decidedBy = isRecord(message['decidedBy']) && message['decidedBy']['kind'] === 'operator'
          ? { kind: 'operator' as const, id: requiredString(message['decidedBy']['id'], 'decidedBy.id') }
          : { kind: 'user' as const, id: 'local' }
        result = scheduler.confirmRelease(
          requiredString(message['operationId'], 'operationId'),
          requiredString(message['evidence'], 'evidence'),
          decidedBy,
        )
      } else if (method === 'submitOperation') {
        // 历史探针专用：只登记记录，不派发、不进入页面语义。
        if (!isRecord(message['input'])) throw new Error('invalid input')
        const input = message['input']
        result = store.submitLegacyOperation({
          projectId: requiredString(input['projectId'], 'projectId'),
          sessionId: requiredString(input['sessionId'], 'sessionId'),
          requestId: requiredString(input['requestId'], 'requestId'),
        } satisfies OperationInput, new Date().toISOString())
      } else if (method === 'appendLog') {
        result = { seq: store.appendLog(requiredString(message['operationId'], 'operationId'), requiredString(message['text'], 'text')) }
      } else if (method === 'shutdown') {
        void finishShutdown(id)
        return
      } else {
        throw new Error('unknown operation host method')
      }
      options.port.postMessage({ id, ok: true, result })
    } catch (error) {
      const messageText = error instanceof Error ? error.message : 'operation host request failed'
      options.port.postMessage({ id, ok: false, error: messageText.slice(0, 256), code: errorCodeFor(error) })
    }
  })

  options.port.postMessage({ type: 'ready', protocolVersion: OPERATION_HOST_PROTOCOL_VERSION, schemaVersion: OPERATION_DATABASE_SCHEMA_VERSION })
  return { done, shutdown }
}
