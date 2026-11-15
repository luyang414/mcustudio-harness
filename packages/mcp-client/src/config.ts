/** MCP 配置文件：只接受宿主提供的显式结构，未知字段一律报错（拼错等于改了安全姿态）。 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { McpConfigError, type McpServerConfig } from './types.js'

export interface McpConfigFile {
  servers: readonly McpServerConfig[]
}

const SERVER_KEYS = new Set([
  'id',
  'command',
  'args',
  'cwd',
  'env',
  'trusted',
  'enabled',
  'timeoutMs',
  'maxTools',
])
const ROOT_KEYS = new Set(['servers'])
const ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/

function fail(path: string, message: string): never {
  throw new McpConfigError('invalid-config', `${path}: ${message}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseServer(value: unknown, index: number): McpServerConfig {
  const path = `servers[${index}]`
  if (!isRecord(value)) fail(path, 'must be an object')
  for (const key of Object.keys(value)) {
    if (!SERVER_KEYS.has(key)) fail(`${path}.${key}`, 'unknown field')
  }
  const id = value.id
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    fail(`${path}.id`, 'must match ^[a-z][a-z0-9_-]{0,31}$')
  }
  const command = value.command
  if (typeof command !== 'string' || command.trim() === '') fail(`${path}.command`, 'non-empty string required')
  if (command.includes('\0') || command.includes('\n')) fail(`${path}.command`, 'must not contain NUL or newline')

  let args: string[] | undefined
  if (value.args !== undefined) {
    if (!Array.isArray(value.args) || value.args.some((item) => typeof item !== 'string')) {
      fail(`${path}.args`, 'string[] required')
    }
    args = [...(value.args as string[])]
    if (args.some((item) => item.includes('\0'))) fail(`${path}.args`, 'must not contain NUL')
  }

  if (value.cwd !== undefined && (typeof value.cwd !== 'string' || value.cwd.trim() === '')) {
    fail(`${path}.cwd`, 'non-empty string required')
  }

  let env: Record<string, string> | undefined
  if (value.env !== undefined) {
    if (!isRecord(value.env)) fail(`${path}.env`, 'object required')
    env = {}
    for (const [key, entry] of Object.entries(value.env)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) fail(`${path}.env.${key}`, 'invalid environment variable name')
      if (typeof entry !== 'string') fail(`${path}.env.${key}`, 'string required')
      env[key] = entry
    }
  }

  const boolean = (key: 'trusted' | 'enabled'): boolean | undefined => {
    const raw = value[key]
    if (raw === undefined) return undefined
    if (typeof raw !== 'boolean') fail(`${path}.${key}`, 'boolean required')
    return raw
  }
  const integer = (key: 'timeoutMs' | 'maxTools', min: number, max: number): number | undefined => {
    const raw = value[key]
    if (raw === undefined) return undefined
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
      fail(`${path}.${key}`, `integer in [${min}, ${max}] required`)
    }
    return raw
  }

  const trusted = boolean('trusted')
  const enabled = boolean('enabled')
  const timeoutMs = integer('timeoutMs', 100, 600_000)
  const maxTools = integer('maxTools', 1, 512)

  return {
    id: id as string,
    command,
    ...(args === undefined ? {} : { args }),
    ...(typeof value.cwd === 'string' ? { cwd: value.cwd } : {}),
    ...(env === undefined ? {} : { env }),
    ...(trusted === undefined ? {} : { trusted }),
    ...(enabled === undefined ? {} : { enabled }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(maxTools === undefined ? {} : { maxTools }),
  }
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>
    return `{${Object.keys(source).sort().map(key => `${JSON.stringify(key)}:${stableJson(source[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** 用户级信任绑定的服务器内容指纹：命令、参数、cwd、env 任一变化都使旧授权失效。 */
export function mcpServerConfigHash(server: McpServerConfig): string {
  return createHash('sha256').update(stableJson({
    id: server.id,
    command: server.command,
    args: server.args ?? [],
    cwd: server.cwd ?? null,
    env: server.env ?? {},
  })).digest('hex')
}

export function parseMcpConfig(value: unknown): McpConfigFile {
  if (!isRecord(value)) fail('config', 'must be an object')
  for (const key of Object.keys(value)) {
    if (!ROOT_KEYS.has(key)) fail(key, 'unknown field')
  }
  const servers = value.servers
  if (!Array.isArray(servers)) fail('servers', 'array required')
  const ids = new Set<string>()
  const parsed = servers.map((entry, index) => {
    const server = parseServer(entry, index)
    if (ids.has(server.id)) fail(`servers[${index}].id`, `duplicate server id: ${server.id}`)
    ids.add(server.id)
    return server
  })
  return { servers: parsed }
}

export function loadMcpConfig(path: string): McpConfigFile {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    throw new McpConfigError('invalid-config', `cannot read mcp config ${path}: ${String(error)}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new McpConfigError('invalid-config', `mcp config is not valid JSON: ${String(error)}`)
  }
  return parseMcpConfig(parsed)
}
