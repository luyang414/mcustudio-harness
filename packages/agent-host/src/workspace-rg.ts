import { spawn } from 'node:child_process'
import { resolveExecutable } from '@agent-desktop/sandbox'
import { protectedWorkspaceName, workspacePath } from '@agent-desktop/workspace-fs'

export type SearchStatus = 'complete' | 'incomplete' | 'unavailable' | 'failed' | 'cancelled'

/** 上下文规则观察只需有界路径；固定 64 条，独立于结果行数上限。 */
const MATCHED_PATH_LIMIT = 64

export interface WorkspaceContentSearchResult {
  matches: string[]
  /** 06′：从 rg --json 保留的有界去重路径，供上下文规则观察使用；不从显示正文解析。 */
  paths?: string[]
  status: SearchStatus
  returnedCount: number
  truncated: boolean
  /** 已声明范围：搜索根、glob、ignore 规则。 */
  scope: string
  skippedFiles: number
  reason?: string
}

export interface WorkspaceFindResult {
  paths: string[]
  status: SearchStatus
  returnedCount: number
  truncated: boolean
  scope: string
  reason?: string
}

export interface RipgrepOptions {
  /** 受控可执行文件绝对路径；缺省从进程 PATH 解析。 */
  executable?: string
  pathEnv?: string
}

const MAX_PATTERN = 1024
const MAX_LIMIT = 1000
const DEFAULT_LIMIT = 200
const OUTPUT_BYTES = 64 * 1024

export class RipgrepUnavailableError extends Error {
  readonly code = 'ripgrep-unavailable'
  constructor() {
    super('ripgrep (rg) is not available')
    this.name = 'RipgrepUnavailableError'
  }
}

function rgPath(options: RipgrepOptions = {}): string {
  if (options.executable !== undefined) return options.executable
  const fromEnv = process.env['MCU_RG_PATH']?.trim()
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  const resolved = resolveExecutable('rg', options.pathEnv ?? process.env.PATH ?? '')
  if (resolved === undefined) throw new RipgrepUnavailableError()
  return resolved
}

function safeLimit(value: unknown, fallback = DEFAULT_LIMIT): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > MAX_LIMIT) {
    throw new Error(`limit must be an integer between 1 and ${MAX_LIMIT}`)
  }
  return value
}

function ignoreArgs(): string[] {
  // 排除必须覆盖任意深度（嵌套仓库/状态目录），环境文件按大小写不敏感匹配。
  return [
    '--glob', '!node_modules/**', '--glob', '!**/node_modules/**',
    '--glob', '!.git/**', '--glob', '!**/.git/**',
    '--glob', '!.mcu-desktop/**', '--glob', '!**/.mcu-desktop/**',
    '--iglob', '!**/.env*',
  ]
}

/** 搜索结果回到模型前再校验一次：glob 顺序或后端差异不能把保护路径带出去。 */
function protectedRelativePath(path: string): boolean {
  return path.replaceAll('\\', '/').split('/').some(segment =>
    segment !== '' && segment !== '.' && (segment.toLowerCase() === 'node_modules' || protectedWorkspaceName(segment)))
}

function normalizedPath(root: string, value: string): string {
  const absolute = workspacePath(root, value)
  const relativePath = absolute.slice(root.length).replace(/^[\\/]/u, '').replaceAll('\\', '/')
  return relativePath === '' ? '.' : relativePath
}

function runRipgrep(
  executable: string,
  root: string,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string; code: number | null; cancelled: boolean; outputLimited: boolean }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      resolve({ stdout: '', stderr: '', code: null, cancelled: true, outputLimited: false })
      return
    }
    const child = spawn(executable, [...args], {
      cwd: root,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let outputLimited = false
    let cancelled = false
    const append = (current: string, chunk: Buffer): string => {
      const remaining = OUTPUT_BYTES - Buffer.byteLength(current, 'utf8')
      if (remaining <= 0) { outputLimited = true; return current }
      const next = chunk.toString('utf8')
      if (Buffer.byteLength(next, 'utf8') > remaining) outputLimited = true
      return (current + next.slice(0, Math.max(0, remaining))).slice(0, OUTPUT_BYTES)
    }
    child.stdout.on('data', (chunk: Buffer) => { stdout = append(stdout, chunk) })
    child.stderr.on('data', (chunk: Buffer) => { stderr = append(stderr, chunk) })
    const cancel = () => {
      cancelled = true
      child.kill()
    }
    signal?.addEventListener('abort', cancel, { once: true })
    child.on('error', error => {
      signal?.removeEventListener('abort', cancel)
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') reject(new RipgrepUnavailableError())
      else reject(error)
    })
    child.on('close', code => {
      signal?.removeEventListener('abort', cancel)
      resolve({ stdout, stderr, code, cancelled, outputLimited })
    })
  })
}

/** 受控 ripgrep 内容搜索；不拼 shell，不跟随符号链接，默认尊重 ignore。 */
export async function searchWorkspaceContent(
  root: string,
  pattern: string,
  options: {
    path?: string
    glob?: string
    context?: number
    limit?: number
    ignoreCase?: boolean
    signal?: AbortSignal
    ripgrep?: RipgrepOptions
  } = {},
): Promise<WorkspaceContentSearchResult> {
  if (pattern.length === 0 || pattern.length > MAX_PATTERN) throw new Error(`pattern is too long or empty (maximum ${MAX_PATTERN} characters)`)
  const context = options.context === undefined ? 0 : options.context
  if (!Number.isSafeInteger(context) || context < 0 || context > 20) throw new Error('context must be an integer between 0 and 20')
  const limit = safeLimit(options.limit)
  const start = options.path === undefined || options.path === '' ? '.' : options.path
  const scopePath = normalizedPath(root, start)
  const scope = `path=${scopePath}; glob=${options.glob ?? '*'}; ignore=node_modules,.git,.mcu-desktop,.env*`
  let executable: string
  try { executable = rgPath(options.ripgrep) } catch (error) {
    if (error instanceof RipgrepUnavailableError) {
      return { matches: [], status: 'unavailable', returnedCount: 0, truncated: false, scope, skippedFiles: 0, reason: error.message }
    }
    throw error
  }
  const args = [
    '--no-config', '--json', '--line-number', '--color=never', '--hidden',
    ...(options.ignoreCase === false ? ['--case-sensitive'] : ['--ignore-case']),
    ...(options.glob === undefined || options.glob === '' ? [] : ['--glob', options.glob]),
    '--context', String(context),
    ...ignoreArgs(),
    '--', pattern, scopePath,
  ]
  let result
  try {
    result = await runRipgrep(executable, root, args, options.signal)
  } catch (error) {
    if (error instanceof RipgrepUnavailableError) {
      return { matches: [], status: 'unavailable', returnedCount: 0, truncated: false, scope, skippedFiles: 0, reason: error.message }
    }
    return { matches: [], status: 'failed', returnedCount: 0, truncated: false, scope, skippedFiles: 0, reason: error instanceof Error ? error.message : String(error) }
  }
  if (result.cancelled) return { matches: [], status: 'cancelled', returnedCount: 0, truncated: false, scope, skippedFiles: 0, reason: 'search cancelled' }
  if (result.code !== 0 && result.code !== 1) {
    return { matches: [], status: 'failed', returnedCount: 0, truncated: false, scope, skippedFiles: 0, reason: result.stderr.trim() || `rg exited with code ${String(result.code)}` }
  }

  const matches: string[] = []
  const matchedPaths: string[] = []
  const matchedPathSet = new Set<string>()
  let skippedFiles = 0
  let truncated = result.outputLimited
  let status: SearchStatus = result.outputLimited ? 'incomplete' : 'complete'
  let reason: string | undefined = result.outputLimited ? 'output limit reached' : undefined
  const seen = new Set<string>()
  const lines = result.stdout.split(/\r?\n/u)
  for (const line of lines) {
    if (line.trim() === '') continue
    let parsed: unknown
    try { parsed = JSON.parse(line) } catch { continue }
    if (typeof parsed !== 'object' || parsed === null) continue
    const record = parsed as Record<string, unknown>
    const type = record['type']
    const data = record['data']
    if ((type !== 'match' && type !== 'context') || typeof data !== 'object' || data === null) continue
    const detail = data as Record<string, unknown>
    const path = typeof detail['path'] === 'object' && detail['path'] !== null
      ? String((detail['path'] as Record<string, unknown>)['text'] ?? '')
      : ''
    const lineNumber = detail['line_number']
    const text = typeof detail['lines'] === 'object' && detail['lines'] !== null
      ? String((detail['lines'] as Record<string, unknown>)['text'] ?? '').replace(/\r?\n$/u, '')
      : ''
    if (path === '' || typeof lineNumber !== 'number') continue
    const key = `${path}:${lineNumber}:${text}`
    if (seen.has(key)) continue
    seen.add(key)
    if (type === 'match' && matches.length >= limit) {
      truncated = true
      status = 'incomplete'
      reason = `match limit ${limit} reached`
      break
    }
    const displayPath = path.replaceAll('\\', '/').replace(/^\.\//u, '')
    if (protectedRelativePath(displayPath)) continue
    // 06′：结构化路径与显示行同源，但不去解析显示行。上限固定 64（消费方只看 64 条），
    // 避免把最多 1000 条路径重复写进 Pi 工具结果 details 并持久化到会话文件。
    if (matchedPaths.length < MATCHED_PATH_LIMIT && !matchedPathSet.has(displayPath)) {
      matchedPathSet.add(displayPath)
      matchedPaths.push(displayPath)
    }
    matches.push(`${displayPath}${type === 'context' ? '-' : ':'}${lineNumber}${type === 'context' ? '-' : ':'} ${text}`)
  }
  if (status === 'complete' && result.code === 1 && matches.length === 0) {
    return { matches: [], status: 'complete', returnedCount: 0, truncated: false, scope, skippedFiles: 0 }
  }
  if (matches.length > limit) {
    matches.length = limit
    truncated = true
    status = 'incomplete'
    reason = `match limit ${limit} reached`
  }
  if (result.outputLimited) {
    truncated = true
    status = 'incomplete'
    reason ??= 'output limit reached'
  }
  return { matches, paths: matchedPaths, status, returnedCount: matches.length, truncated, scope, skippedFiles, ...(reason === undefined ? {} : { reason }) }
}

/** 受控路径匹配；`**` 覆盖根与多级目录，返回工作区相对路径。 */
export async function findWorkspaceFiles(
  root: string,
  pattern: string,
  options: { path?: string; limit?: number; signal?: AbortSignal; ripgrep?: RipgrepOptions } = {},
): Promise<WorkspaceFindResult> {
  if (pattern.length === 0 || pattern.length > MAX_PATTERN || pattern.includes('\0')) throw new Error(`pattern is too long or empty (maximum ${MAX_PATTERN} characters)`)
  const limit = safeLimit(options.limit)
  const start = options.path === undefined || options.path === '' ? '.' : options.path
  const scopePath = normalizedPath(root, start)
  const scope = `path=${scopePath}; pattern=${pattern}; ignore=node_modules,.git,.mcu-desktop,.env*`
  let executable: string
  try { executable = rgPath(options.ripgrep) } catch (error) {
    if (error instanceof RipgrepUnavailableError) return { paths: [], status: 'unavailable', returnedCount: 0, truncated: false, scope, reason: error.message }
    throw error
  }
  // 用户 glob 在前、保护规则在后：后出现的 glob 优先，避免 `--glob .git/**` 覆盖排除。
  const args = ['--no-config', '--files', '--hidden', '--null', '--glob', pattern, ...ignoreArgs(), '--', scopePath]
  let result
  try { result = await runRipgrep(executable, root, args, options.signal) } catch (error) {
    if (error instanceof RipgrepUnavailableError) return { paths: [], status: 'unavailable', returnedCount: 0, truncated: false, scope, reason: error.message }
    return { paths: [], status: 'failed', returnedCount: 0, truncated: false, scope, reason: error instanceof Error ? error.message : String(error) }
  }
  if (result.cancelled) return { paths: [], status: 'cancelled', returnedCount: 0, truncated: false, scope, reason: 'search cancelled' }
  if (result.code !== 0 && result.code !== 1) return { paths: [], status: 'failed', returnedCount: 0, truncated: false, scope, reason: result.stderr.trim() || `rg exited with code ${String(result.code)}` }
  const paths = result.stdout.split('\0').map(value => value.replace(/\r?\n$/u, '').replaceAll('\\', '/').replace(/^\.\//u, ''))
    .filter(value => value !== '' && !protectedRelativePath(value))
  const truncated = paths.length > limit || result.outputLimited
  const status: SearchStatus = truncated ? 'incomplete' : 'complete'
  return {
    paths: paths.slice(0, limit),
    status,
    returnedCount: Math.min(paths.length, limit),
    truncated,
    scope,
    ...(truncated ? { reason: result.outputLimited ? 'output limit reached' : `path limit ${limit} reached` } : {}),
  }
}
