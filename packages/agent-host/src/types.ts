/**
 * Host 对 MCP 的最小接口（结构化类型）。
 *
 * 由 `@agent-desktop/mcp-client` 的 `McpManager` 结构化满足，因此 agent-host 不依赖该包，
 * 也不会把 MCP 客户端塞进 Pi 适配层之外的分层里。
 */

export interface McpToolDescriptor {
  /** 已限定的工具名：`mcp__<server>__<tool>`。 */
  name: string
  serverId: string
  /** 服务器原始工具名（审批与审计展示用）。 */
  tool: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface McpCallOutcome {
  serverId: string
  tool: string
  isError: boolean
  content: readonly string[]
  structuredContent?: unknown
  durationMs: number
}

export interface McpServerHealthView {
  id: string
  status: string
  reason?: string
  toolCount: number
  protocolVersion?: string
  serverName?: string
  serverVersion?: string
  stderrTail?: string
}

export interface McpToolSource {
  readonly tools: readonly McpToolDescriptor[]
  call(
    name: string,
    args: Record<string, unknown>,
    options: { signal: AbortSignal | undefined },
  ): Promise<McpCallOutcome>
  health(): readonly McpServerHealthView[]
  /** AgentRevision 的 mcpServers 条目：连接参数或工具集合变化必须改版本。 */
  revision(): readonly { name: string; configVersion: string }[]
}
