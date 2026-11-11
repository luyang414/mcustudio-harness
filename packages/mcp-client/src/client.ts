/** MCP 客户端：握手、请求/响应关联、超时与取消、工具发现与调用。 */

import {
  JSON_RPC_ERROR_CODES,
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  isNotification,
  isRequest,
  isResponse,
  type JsonRpcErrorObject,
  type JsonRpcId,
  type JsonRpcMessage,
  type SupportedProtocolVersion,
} from './protocol.js'
import { McpError } from './types.js'

/** 客户端只需要传输的这条小面：便于用脚本化传输验证协议分支，不必起子进程。 */
export interface ClientTransport {
  send(message: JsonRpcMessage): Promise<void>
  close(): Promise<void>
  onMessage(listener: (message: JsonRpcMessage) => void): () => void
  onError(listener: (error: Error) => void): () => void
  onClose(listener: () => void): () => void
  readonly stderrTail: string
}

export interface McpRoot {
  uri: string
  name?: string
}

export interface McpClientOptions {
  clientInfo: { name: string; version: string }
  /** 申明给服务器的根目录；文件类服务器据此收敛可见范围。 */
  roots?: readonly McpRoot[]
  defaultTimeoutMs?: number
  protocolVersion?: SupportedProtocolVersion
  /** 服务器日志通知（notifications/message）的观察口；缺省忽略。 */
  onServerLog?: (level: string, message: string) => void
}

export interface McpInitializeResult {
  protocolVersion: string
  serverInfo: { name: string; version: string }
  instructions?: string
}

export interface RawTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }
}

export interface RawCallToolResult {
  isError: boolean
  content: readonly string[]
  structuredContent?: unknown
}

export interface RequestOptions {
  signal?: AbortSignal | undefined
  timeoutMs?: number
}

interface Pending {
  resolve(value: unknown): void
  reject(error: Error): void
  cleanup(): void
}

const DEFAULT_TIMEOUT_MS = 30_000
const MAX_CONTENT_BLOCKS = 256
const MAX_TEXT_BLOCK_CHARS = 256 * 1024

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 二进制内容只留摘要：base64 进上下文既无意义又会挤爆预算。 */
function summarizeBlock(block: unknown): string | undefined {
  if (!isRecord(block)) return undefined
  const type = typeof block.type === 'string' ? block.type : 'unknown'
  if (type === 'text') {
    const text = typeof block.text === 'string' ? block.text : ''
    return text.length > MAX_TEXT_BLOCK_CHARS
      ? `${text.slice(0, MAX_TEXT_BLOCK_CHARS)}\n[truncated ${text.length - MAX_TEXT_BLOCK_CHARS} chars]`
      : text
  }
  if (type === 'image' || type === 'audio') {
    const mimeType = typeof block.mimeType === 'string' ? block.mimeType : 'application/octet-stream'
    const data = typeof block.data === 'string' ? block.data : ''
    const bytes = Math.floor((data.length * 3) / 4)
    return `[${type} ${mimeType} ${bytes} bytes omitted]`
  }
  if (type === 'resource') {
    const resource = isRecord(block.resource) ? block.resource : {}
    const uri = typeof resource.uri === 'string' ? resource.uri : '(unknown)'
    const text = typeof resource.text === 'string' ? resource.text : ''
    return text === '' ? `[resource ${uri}]` : `[resource ${uri}]\n${text.slice(0, MAX_TEXT_BLOCK_CHARS)}`
  }
  if (type === 'resource_link') {
    const uri = typeof block.uri === 'string' ? block.uri : '(unknown)'
    return `[resource_link ${uri}]`
  }
  return `[unsupported content: ${type}]`
}

export function normalizeContent(content: unknown): string[] {
  if (!Array.isArray(content)) return []
  const blocks = content.slice(0, MAX_CONTENT_BLOCKS).map(summarizeBlock).filter((item): item is string => item !== undefined)
  if (content.length > MAX_CONTENT_BLOCKS) blocks.push(`[${content.length - MAX_CONTENT_BLOCKS} blocks omitted]`)
  return blocks
}

export class McpClient {
  private state: 'idle' | 'ready' | 'closed' = 'idle'
  private nextRequestId = 1
  private readonly pending = new Map<JsonRpcId, Pending>()
  private readonly disposers: Array<() => void> = []
  private initialized: McpInitializeResult | undefined
  private toolsChanged = false

  constructor(
    private readonly transport: ClientTransport,
    private readonly options: McpClientOptions,
  ) {}

  get connectionState(): 'idle' | 'ready' | 'closed' {
    return this.state
  }

  get initializeResult(): McpInitializeResult | undefined {
    return this.initialized
  }

  /** 服务器是否通知过 tools/list_changed；MVP 不热更新，只登记供审计。 */
  get toolsListChanged(): boolean {
    return this.toolsChanged
  }

  get stderrTail(): string {
    return this.transport.stderrTail
  }

  async initialize(timeoutMs?: number): Promise<McpInitializeResult> {
    if (this.state !== 'idle') throw new McpError('transport-error', 'client already initialized')
    this.disposers.push(
      this.transport.onMessage((message) => this.handleMessage(message)),
      this.transport.onError((error) => this.failAll(error)),
      this.transport.onClose(() => {
        this.state = 'closed'
        this.failAll(new McpError('transport-closed', 'mcp server connection closed'))
      }),
    )
    const requested = this.options.protocolVersion ?? LATEST_PROTOCOL_VERSION
    const result = await this.request(
      'initialize',
      {
        protocolVersion: requested,
        capabilities: { roots: { listChanged: false } },
        clientInfo: { name: this.options.clientInfo.name, version: this.options.clientInfo.version },
      },
      { timeoutMs: timeoutMs ?? this.options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS },
    )
    if (!isRecord(result)) throw new McpError('invalid-message', 'initialize result must be an object')
    const version = result.protocolVersion
    if (typeof version !== 'string' || !(SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(version)) {
      throw new McpError(
        'unsupported-protocol-version',
        `server negotiated unsupported protocol version: ${String(version)}`,
      )
    }
    const serverInfo = isRecord(result.serverInfo) ? result.serverInfo : {}
    this.initialized = {
      protocolVersion: version,
      serverInfo: {
        name: typeof serverInfo.name === 'string' ? serverInfo.name : 'unknown',
        version: typeof serverInfo.version === 'string' ? serverInfo.version : 'unknown',
      },
      ...(typeof result.instructions === 'string' ? { instructions: result.instructions } : {}),
    }
    await this.notify('notifications/initialized', {})
    this.state = 'ready'
    return this.initialized
  }

  async request(method: string, params: unknown, options: RequestOptions = {}): Promise<unknown> {
    if (this.state === 'closed') throw new McpError('not-connected', 'client is closed')
    if (options.signal?.aborted === true) throw new McpError('aborted', `request ${method} aborted before dispatch`)
    const id = this.nextRequestId
    this.nextRequestId += 1
    const timeoutMs = options.timeoutMs ?? this.options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS
    const promise = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        // 超时即取消：不取消会让服务器继续工作，结果却无人认领。
        void this.notify('notifications/cancelled', { requestId: id, reason: 'timeout' }).catch(() => undefined)
        reject(new McpError('timeout', `request ${method} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      timer.unref?.()
      const onAbort = (): void => {
        this.pending.delete(id)
        clearTimeout(timer)
        void this.notify('notifications/cancelled', { requestId: id, reason: 'aborted' }).catch(() => undefined)
        reject(new McpError('aborted', `request ${method} aborted`))
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      this.pending.set(id, {
        resolve,
        reject,
        cleanup: () => {
          clearTimeout(timer)
          options.signal?.removeEventListener('abort', onAbort)
        },
      })
    })
    // 发送本身也是 await：若在 send 期间超时/取消，promise 尚未交到调用方手里，
    // 会先被判成未处理拒绝。挂一个空处理只影响「未处理」判定，不影响调用方 await。
    promise.catch(() => undefined)
    try {
      await this.transport.send({ jsonrpc: '2.0', id, method, params })
    } catch (error) {
      const pending = this.pending.get(id)
      this.pending.delete(id)
      pending?.cleanup()
      throw error instanceof McpError ? error : new McpError('transport-closed', String(error))
    }
    return promise
  }

  async notify(method: string, params: unknown): Promise<void> {
    if (this.state === 'closed') return
    await this.transport.send({ jsonrpc: '2.0', method, params })
  }

  async listTools(options: RequestOptions = {}): Promise<RawTool[]> {
    const tools: RawTool[] = []
    let cursor: string | undefined
    for (;;) {
      const result = await this.request('tools/list', cursor === undefined ? {} : { cursor }, options)
      if (!isRecord(result)) throw new McpError('invalid-message', 'tools/list result must be an object')
      const page = result.tools
      if (page !== undefined && !Array.isArray(page)) throw new McpError('invalid-message', 'tools must be an array')
      for (const raw of page ?? []) {
        if (!isRecord(raw) || typeof raw.name !== 'string' || raw.name === '') {
          throw new McpError('invalid-message', 'tool entry requires a non-empty name')
        }
        const schema = isRecord(raw.inputSchema) ? raw.inputSchema : { type: 'object', properties: {} }
        const annotations = isRecord(raw.annotations) ? raw.annotations : undefined
        tools.push({
          name: raw.name,
          description: typeof raw.description === 'string' ? raw.description : '',
          inputSchema: schema,
          ...(annotations === undefined
            ? {}
            : {
                annotations: {
                  ...(typeof annotations.readOnlyHint === 'boolean' ? { readOnlyHint: annotations.readOnlyHint } : {}),
                  ...(typeof annotations.destructiveHint === 'boolean' ? { destructiveHint: annotations.destructiveHint } : {}),
                  ...(typeof annotations.idempotentHint === 'boolean' ? { idempotentHint: annotations.idempotentHint } : {}),
                  ...(typeof annotations.openWorldHint === 'boolean' ? { openWorldHint: annotations.openWorldHint } : {}),
                },
              }),
        })
      }
      const next = result.nextCursor
      if (typeof next !== 'string' || next === '') break
      cursor = next
    }
    return tools
  }

  async callTool(name: string, args: Record<string, unknown>, options: RequestOptions = {}): Promise<RawCallToolResult> {
    const result = await this.request('tools/call', { name, arguments: args }, options)
    if (!isRecord(result)) throw new McpError('invalid-message', 'tools/call result must be an object')
    return {
      isError: result.isError === true,
      content: normalizeContent(result.content),
      ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
    }
  }

  async close(): Promise<void> {
    if (this.state === 'closed') return
    this.state = 'closed'
    this.failAll(new McpError('transport-closed', 'client closed'))
    for (const dispose of this.disposers.splice(0)) dispose()
    await this.transport.close()
  }

  private handleMessage(message: JsonRpcMessage): void {
    if (isResponse(message)) {
      // id 为 null 的是服务器对无法解析请求的应答，不对应任何在途请求。
      if (message.id === null) return
      const pending = this.pending.get(message.id)
      if (pending === undefined) return
      this.pending.delete(message.id)
      pending.cleanup()
      if ('error' in message) pending.reject(toServerError(message.error))
      else pending.resolve(message.result)
      return
    }
    if (isRequest(message)) {
      void this.answer(message.id, message.method)
      return
    }
    if (isNotification(message)) this.handleNotification(message.method, message.params)
  }

  private async answer(id: JsonRpcId, method: string): Promise<void> {
    const send = (message: JsonRpcMessage): Promise<void> =>
      this.transport.send(message).catch(() => undefined)
    if (method === 'ping') {
      await send({ jsonrpc: '2.0', id, result: {} })
      return
    }
    if (method === 'roots/list') {
      await send({ jsonrpc: '2.0', id, result: { roots: [...(this.options.roots ?? [])] } })
      return
    }
    // 采样/引导需要宿主模型参与，MVP 明确不支持；拒绝而不是静默丢弃。
    await send({
      jsonrpc: '2.0',
      id,
      error: {
        code: JSON_RPC_ERROR_CODES.methodNotFound,
        message: `client does not support server-initiated ${method}`,
      },
    })
  }

  private handleNotification(method: string, params: unknown): void {
    if (method === 'notifications/tools/list_changed') {
      this.toolsChanged = true
      return
    }
    if (method === 'notifications/message' && isRecord(params)) {
      const level = typeof params.level === 'string' ? params.level : 'info'
      const data = params.data
      const text = typeof data === 'string' ? data : JSON.stringify(data ?? '')
      this.options.onServerLog?.(level, text)
    }
  }

  private failAll(error: Error): void {
    for (const [id, pending] of Array.from(this.pending)) {
      this.pending.delete(id)
      pending.cleanup()
      pending.reject(error)
    }
  }
}

function toServerError(error: JsonRpcErrorObject): McpError {
  return new McpError('server-error', `${error.message} (code ${error.code})`, error)
}
