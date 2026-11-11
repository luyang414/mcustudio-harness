/** MCP 的 JSON-RPC 2.0 分帧：stdio 传输按行分隔，一行一条消息。 */

import { McpError } from './types.js'

/** 客户端首选的协议版本；协商结果以服务器返回为准。 */
export const LATEST_PROTOCOL_VERSION = '2025-06-18'
export const SUPPORTED_PROTOCOL_VERSIONS = [LATEST_PROTOCOL_VERSION, '2025-03-26', '2024-11-05'] as const
export type SupportedProtocolVersion = (typeof SUPPORTED_PROTOCOL_VERSIONS)[number]

export const JSON_RPC_ERROR_CODES = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
} as const

export type JsonRpcId = string | number

export interface JsonRpcRequest {
  jsonrpc: '2.0'
  id: JsonRpcId
  method: string
  params?: unknown
}

export interface JsonRpcNotification {
  jsonrpc: '2.0'
  method: string
  params?: unknown
}

export interface JsonRpcErrorObject {
  code: number
  message: string
  data?: unknown
}

export interface JsonRpcSuccess {
  jsonrpc: '2.0'
  id: JsonRpcId
  result: unknown
}

export interface JsonRpcFailure {
  jsonrpc: '2.0'
  id: JsonRpcId | null
  error: JsonRpcErrorObject
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure
export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isRequest(message: JsonRpcMessage): message is JsonRpcRequest {
  return 'method' in message && 'id' in message
}

export function isNotification(message: JsonRpcMessage): message is JsonRpcNotification {
  return 'method' in message && !('id' in message)
}

export function isResponse(message: JsonRpcMessage): message is JsonRpcResponse {
  return !('method' in message) && ('result' in message || 'error' in message)
}

/** 严格解析：不是合法 JSON-RPC 2.0 消息即抛错，不允许「猜一个形状继续跑」。 */
export function parseMessage(line: string): JsonRpcMessage {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    throw new McpError('invalid-message', `message is not valid JSON: ${line.slice(0, 120)}`)
  }
  if (!isRecord(parsed) || parsed.jsonrpc !== '2.0') {
    throw new McpError('invalid-message', 'message is not a JSON-RPC 2.0 object')
  }
  const method = parsed.method
  const id = parsed.id
  const idValid = typeof id === 'string' || typeof id === 'number'
  if (typeof method === 'string' && method.length > 0) {
    if (Object.hasOwn(parsed, 'id') && !idValid) {
      throw new McpError('invalid-message', 'request id must be a string or number')
    }
    return parsed as unknown as JsonRpcMessage
  }
  if (Object.hasOwn(parsed, 'result')) {
    if (!idValid) throw new McpError('invalid-message', 'response id must be a string or number')
    return parsed as unknown as JsonRpcMessage
  }
  if (Object.hasOwn(parsed, 'error')) {
    const error = parsed.error
    if (id !== null && !idValid) throw new McpError('invalid-message', 'error response id must be a string, number or null')
    if (!isRecord(error) || typeof error.code !== 'number' || typeof error.message !== 'string') {
      throw new McpError('invalid-message', 'error object requires numeric code and string message')
    }
    return parsed as unknown as JsonRpcMessage
  }
  throw new McpError('invalid-message', 'message has neither method, result nor error')
}

/** 按行分帧；JSON.stringify 会转义换行，因此一条消息不会跨行。 */
export function encodeMessage(message: JsonRpcMessage): string {
  return `${JSON.stringify(message)}\n`
}

export class LineDecoder {
  private buffer = ''
  private readonly maxBytes: number

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes
  }

  push(chunk: string): string[] {
    this.buffer += chunk
    // 未收到换行且已超上限：继续累积会耗尽内存，属于服务器协议违规。
    if (!this.buffer.includes('\n') && this.overBudget()) {
      throw new McpError('message-too-large', `message exceeds ${this.maxBytes} bytes without a newline`)
    }
    const lines: string[] = []
    for (;;) {
      const index = this.buffer.indexOf('\n')
      if (index === -1) break
      const line = this.buffer.slice(0, index).replace(/\r$/, '')
      this.buffer = this.buffer.slice(index + 1)
      if (line.trim() !== '') lines.push(line)
    }
    if (this.overBudget()) {
      throw new McpError('message-too-large', `message exceeds ${this.maxBytes} bytes`)
    }
    return lines
  }

  /** UTF-8 每字符最多 4 字节：先用字符数做廉价预筛，再核真实字节数，避免每块都全量扫描。 */
  private overBudget(): boolean {
    return this.buffer.length * 4 > this.maxBytes && Buffer.byteLength(this.buffer, 'utf8') > this.maxBytes
  }

  /** 连接结束时残留的半条消息：不解析，交给调用方登记为截断。 */
  flush(): string | undefined {
    const rest = this.buffer.trim()
    this.buffer = ''
    return rest === '' ? undefined : rest
  }
}
