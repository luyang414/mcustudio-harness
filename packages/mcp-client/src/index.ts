/** MCP 宿主集成：协议客户端、管理器、配置解析与工具名限定。 */

export { McpClient, normalizeContent, type ClientTransport, type McpClientOptions, type McpInitializeResult, type McpRoot, type RawCallToolResult, type RawTool, type RequestOptions } from './client.js'
export { loadMcpConfig, mcpServerConfigHash, parseMcpConfig, type McpConfigFile } from './config.js'
export { mcpProcessEnv } from './env.js'
export { isMcpToolName, MCP_TOOL_PREFIX, qualifyToolName, sanitizeSegment } from './naming.js'
export { McpManager, type McpCallOptions, type McpManagerOptions } from './manager.js'
export { StdioTransport, type StdioTransportOptions } from './transport.js'
export {
  JSON_RPC_ERROR_CODES,
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from './protocol.js'
export {
  McpConfigError,
  McpError,
  type McpCallResult,
  type McpDiagnostic,
  type McpErrorCode,
  type McpServerConfig,
  type McpServerState,
  type McpServerStatus,
  type McpToolAnnotations,
  type McpToolInfo,
} from './types.js'
