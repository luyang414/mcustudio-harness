/** MCP 管理器：宿主统一管理服务器生命周期、工具发现与调用路由。 */

import { createHash } from 'node:crypto'
import { isAbsolute, relative, resolve, extname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { McpClient } from './client.js'
import { mcpProcessEnv } from './env.js'
import { isMcpToolName, qualifyToolName } from './naming.js'
import { StdioTransport } from './transport.js'
import {
  McpError,
  type McpCallResult,
  type McpDiagnostic,
  type McpServerConfig,
  type McpServerState,
  type McpToolInfo,
} from './types.js'

export interface McpManagerOptions {
  servers: readonly McpServerConfig[]
  workspaceRoot: string
  /**
   * 与命令执行器同一个可信 PATH 解析器；返回 undefined 一律不启动。
   * 不在此包内自带实现：可执行解析必须是单点真源。
   */
  resolveExecutable: (command: string) => string | undefined
  hostEnv?: NodeJS.ProcessEnv
  /** 握手超时；默认 15s（服务器启动可能涉及 Node 加载）。 */
  connectTimeoutMs?: number
  defaultTimeoutMs?: number
  onDiagnostic?: (diagnostic: McpDiagnostic) => void
  clientInfo?: { name: string; version: string }
}

export interface McpCallOptions {
  signal: AbortSignal | undefined
  timeoutMs?: number
}

interface Connection {
  readonly config: McpServerConfig
  state: McpServerState
  client: McpClient | undefined
}

const DEFAULT_CONNECT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_TOOLS = 64
const SHELL_WRAPPERS = new Set(['.cmd', '.bat', '.ps1'])

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>
    return `{${Object.keys(source)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(source[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export class McpManager {
  private readonly connections = new Map<string, Connection>()
  private readonly byName = new Map<string, McpToolInfo>()
  private readonly diagnostics: McpDiagnostic[] = []
  private readonly root: string
  private closed = false

  private constructor(private readonly options: McpManagerOptions) {
    this.root = resolve(options.workspaceRoot)
  }

  static async open(options: McpManagerOptions): Promise<McpManager> {
    const manager = new McpManager(options)
    await Promise.all(options.servers.map((config) => manager.startOne(config)))
    return manager
  }

  get tools(): readonly McpToolInfo[] {
    return [...this.byName.values()].sort((left, right) => (left.name < right.name ? -1 : 1))
  }

  get diagnosticsLog(): readonly McpDiagnostic[] {
    return [...this.diagnostics]
  }

  route(toolName: string): { serverId: string; tool: string } | undefined {
    const info = this.byName.get(toolName)
    return info === undefined ? undefined : { serverId: info.serverId, tool: info.tool }
  }

  health(): readonly McpServerState[] {
    return [...this.connections.values()]
      .map((connection) => ({
        ...connection.state,
        ...(connection.client?.stderrTail === undefined || connection.client.stderrTail === ''
          ? {}
          : { stderrTail: connection.client.stderrTail }),
      }))
      .sort((left, right) => (left.id < right.id ? -1 : 1))
  }

  /** AgentRevision 的 mcpServers：连接参数或工具集合变化都会改版本。 */
  revision(): readonly { name: string; configVersion: string }[] {
    return [...this.connections.values()]
      .map((connection) => ({
        name: connection.config.id,
        configVersion: this.configVersion(connection),
      }))
      .sort((left, right) => (left.name < right.name ? -1 : 1))
  }

  async call(toolName: string, args: Record<string, unknown>, options: McpCallOptions): Promise<McpCallResult> {
    if (this.closed) throw new McpError('not-connected', 'mcp manager is closed')
    if (!isMcpToolName(toolName)) throw new McpError('unknown-tool', `not an mcp tool name: ${toolName}`)
    const info = this.byName.get(toolName)
    if (info === undefined) throw new McpError('unknown-tool', `mcp tool not registered: ${toolName}`)
    const connection = this.connections.get(info.serverId)
    if (connection?.client === undefined || connection.state.status !== 'connected') {
      throw new McpError('not-connected', `mcp server not connected: ${info.serverId}`)
    }
    const startedAt = Date.now()
    const result = await connection.client.callTool(info.tool, args, {
      signal: options.signal,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    })
    return {
      serverId: info.serverId,
      tool: info.tool,
      isError: result.isError,
      content: result.content,
      ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
      durationMs: Date.now() - startedAt,
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await Promise.all(
      [...this.connections.values()].map(async (connection) => {
        try {
          await connection.client?.close()
        } catch {
          // 关闭阶段的失败不改变已记录的健康状态；进程若残留由操作系统回收。
        }
      }),
    )
  }

  private configVersion(connection: Connection): string {
    const { config } = connection
    const tools = this.tools.filter((tool) => tool.serverId === config.id).map((tool) => tool.name)
    return `mcp-${sha256(stableJson({
      id: config.id,
      command: config.command,
      args: config.args ?? [],
      cwd: config.cwd ?? null,
      env: config.env ?? {},
      tools,
    })).slice(0, 16)}`
  }

  private diagnose(diagnostic: McpDiagnostic): void {
    this.diagnostics.push(diagnostic)
    this.options.onDiagnostic?.(diagnostic)
  }

  private async startOne(config: McpServerConfig): Promise<void> {
    if (config.enabled === false) {
      this.connections.set(config.id, {
        config,
        state: { id: config.id, status: 'disabled', reason: 'disabled by config', toolCount: 0 },
        client: undefined,
      })
      this.diagnose({ serverId: config.id, code: 'disabled', reason: 'disabled by config' })
      return
    }
    // 未显式信任的服务器不启动：配置存在≠允许执行第三方代码。
    if (config.trusted !== true) {
      this.connections.set(config.id, {
        config,
        state: { id: config.id, status: 'untrusted', reason: 'server is not marked trusted', toolCount: 0 },
        client: undefined,
      })
      this.diagnose({ serverId: config.id, code: 'untrusted', reason: 'server is not marked trusted' })
      return
    }
    const executable = this.options.resolveExecutable(config.command)
    if (executable === undefined) {
      this.unavailable(config, 'command-not-found', `command not found in trusted PATH: ${config.command}`)
      return
    }
    const wrapper = SHELL_WRAPPERS.has(extname(executable).toLowerCase())
    if (wrapper) {
      // .cmd/.bat 必须经 shell 启动；那等于把 args 交给命令解释器，故直接拒绝。
      this.unavailable(
        config,
        'shell-wrapper-unsupported',
        `shell wrapper is not supported: ${executable} (run the server with its interpreter, e.g. node <script>)`,
      )
      return
    }
    const cwd = this.resolveCwd(config)
    if (typeof cwd !== 'string') {
      this.unavailable(config, 'cwd-outside-workspace', cwd.reason)
      return
    }

    const transport = new StdioTransport({
      command: executable,
      args: config.args ?? [],
      cwd,
      env: mcpProcessEnv(this.options.hostEnv ?? process.env, config.env ?? {}),
    })
    const client = new McpClient(transport, {
      clientInfo: this.options.clientInfo ?? { name: 'mcustudio-harness', version: '0.0.0' },
      roots: [{ uri: pathToFileURL(this.root).href, name: 'workspace' }],
      ...(this.options.defaultTimeoutMs === undefined ? {} : { defaultTimeoutMs: this.options.defaultTimeoutMs }),
    })
    const connectTimeoutMs = config.timeoutMs ?? this.options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
    try {
      await transport.start()
      const initialized = await client.initialize(connectTimeoutMs)
      const discovered = await client.listTools({ timeoutMs: connectTimeoutMs })
      const maxTools = config.maxTools ?? DEFAULT_MAX_TOOLS
      let registered = 0
      let limited = false
      for (const raw of discovered) {
        if (registered >= maxTools) {
          limited = true
          break
        }
        let name: string
        try {
          name = qualifyToolName(config.id, raw.name)
        } catch {
          this.diagnose({
            serverId: config.id,
            code: 'name-collision',
            reason: `tool name cannot be qualified: ${raw.name}`,
            tool: raw.name,
          })
          continue
        }
        if (this.byName.has(name)) {
          this.diagnose({
            serverId: config.id,
            code: 'name-collision',
            reason: `tool name already registered: ${name}`,
            tool: raw.name,
          })
          continue
        }
        this.byName.set(name, {
          serverId: config.id,
          tool: raw.name,
          name,
          description: raw.description === '' ? `MCP ${config.id}/${raw.name}` : raw.description,
          inputSchema: raw.inputSchema,
          ...(raw.annotations === undefined ? {} : { annotations: raw.annotations }),
        })
        registered += 1
      }
      if (limited) {
        this.diagnose({
          serverId: config.id,
          code: 'tool-limit',
          reason: `tool limit reached (${maxTools}); remaining tools are not registered`,
        })
      }
      this.connections.set(config.id, {
        config,
        state: {
          id: config.id,
          status: 'connected',
          protocolVersion: initialized.protocolVersion,
          serverName: initialized.serverInfo.name,
          serverVersion: initialized.serverInfo.version,
          toolCount: registered,
        },
        client,
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      const code = transport.pid === undefined
        ? 'connect-failed'
        : client.initializeResult === undefined
          ? 'initialize-failed'
          : 'list-tools-failed'
      await client.close().catch(() => undefined)
      this.unavailable(config, code, reason, client)
    }
  }

  private resolveCwd(config: McpServerConfig): string | { reason: string } {
    const target = config.cwd === undefined ? this.root : resolve(this.root, config.cwd)
    const rel = relative(this.root, target)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      return { reason: `cwd escapes workspace: ${target}` }
    }
    return target
  }

  private unavailable(
    config: McpServerConfig,
    code: McpDiagnostic['code'],
    reason: string,
    client?: McpClient,
  ): void {
    this.connections.set(config.id, {
      config,
      state: { id: config.id, status: 'unavailable', reason, toolCount: 0 },
      // 保留客户端只为读取 stderr 尾部：崩溃后 stderr 是唯一证据。
      client,
    })
    this.diagnose({ serverId: config.id, code, reason })
  }
}
