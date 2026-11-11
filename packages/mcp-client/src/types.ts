/** MCP 客户端对外类型：配置、工具描述、调用结果、健康状态。 */

export type McpServerStatus = 'connected' | 'unavailable' | 'untrusted' | 'disabled'

/**
 * 宿主提供的 MCP 服务器配置。模型无法增删服务器或参数：
 * 配置只来自宿主（文件/代码），`trusted` 必须显式为 true 才启动（fail-closed）。
 */
export interface McpServerConfig {
  /** 稳定 id；用于工具名限定与 AgentRevision。 */
  id: string
  /** 可执行文件或命令名；只按可信 PATH 快照解析，相对路径一律拒绝。 */
  command: string
  args?: readonly string[]
  /** 相对 workspaceRoot 的工作目录；越界即拒绝启动。 */
  cwd?: string
  /** 追加给服务器进程的环境变量；不与宿主环境自动合并敏感变量。 */
  env?: Readonly<Record<string, string>>
  /** 人工确认过的服务器才允许启动；缺失/false 一律不启动。 */
  trusted?: boolean
  enabled?: boolean
  /** 单次请求超时（ms），默认 30s。 */
  timeoutMs?: number
  /** 工具发现上限，默认 64；超出不注册并登记诊断。 */
  maxTools?: number
}

export interface McpToolAnnotations {
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

/** 发现到的工具：`name` 是注册给工具注册表/Pi 的限定名，`tool` 是服务器原始名。 */
export interface McpToolInfo {
  serverId: string
  tool: string
  name: string
  description: string
  /** 服务器给出的 JSON Schema；原样透传，不改写。 */
  inputSchema: Record<string, unknown>
  annotations?: McpToolAnnotations
}

/** 一次调用的规范化结果；二进制内容只留摘要，不把 base64 塞进模型上下文。 */
export interface McpCallResult {
  serverId: string
  tool: string
  isError: boolean
  content: readonly string[]
  structuredContent?: unknown
  durationMs: number
}

export interface McpServerState {
  id: string
  status: McpServerStatus
  reason?: string
  protocolVersion?: string
  serverName?: string
  serverVersion?: string
  toolCount: number
  /** stderr 尾部（截断）；服务器崩溃时是唯一可用证据。 */
  stderrTail?: string
}

export interface McpDiagnostic {
  serverId: string
  /** 机器可读原因码；与 reason 文案分离，便于断言。 */
  code:
    | 'untrusted'
    | 'disabled'
    | 'command-not-found'
    | 'shell-wrapper-unsupported'
    | 'cwd-outside-workspace'
    | 'connect-failed'
    | 'initialize-failed'
    | 'list-tools-failed'
    | 'name-collision'
    | 'tool-limit'
  reason: string
  tool?: string
}

export type McpErrorCode =
  | 'invalid-config'
  | 'transport-closed'
  | 'transport-error'
  | 'invalid-message'
  | 'message-too-large'
  | 'unsupported-protocol-version'
  | 'server-error'
  | 'timeout'
  | 'aborted'
  | 'not-connected'
  | 'unknown-tool'

export class McpError extends Error {
  constructor(
    readonly code: McpErrorCode,
    message: string,
    readonly detail?: unknown,
  ) {
    super(message)
    this.name = 'McpError'
  }
}

export class McpConfigError extends Error {
  constructor(
    readonly code: 'invalid-config',
    message: string,
  ) {
    super(message)
    this.name = 'McpConfigError'
  }
}
