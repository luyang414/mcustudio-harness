/** Coding 会话的文件、搜索、编辑与项目命令工具；全部在 Host 侧执行。 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  ApprovalLedger,
  wrapUntrusted,
  type HostToolResult,
  type ToolDefinition,
} from '@agent-desktop/runtime-pi'
import { CommandAbortedError, CommandExecutor, DEFAULT_COMMAND_TIMEOUT_MS, MAX_COMMAND_TIMEOUT_MS, validateCommandTimeout, type CommandPolicy, type CommandOutput, type CommandOutputListener, type SandboxEnforcement } from '@agent-desktop/sandbox'
import type { CommandOutputStore } from './output-store.js'
import { pageForUntrustedRead, READ_OUTPUT_PAGE_BYTES } from './bounded-result.js'
import { protectedWorkspaceName, workspacePath as pathInside } from '@agent-desktop/workspace-fs'
import { findWorkspaceFiles, searchWorkspaceContent } from './workspace-rg.js'
import { MAX_READ_LINES, readWorkspaceFile } from './workspace-read.js'
import { formatImageReadOutput, MAX_IMAGE_BYTES, readWorkspaceImage } from './workspace-image.js'
import { BackgroundJobManager, type BackgroundJobSnapshot } from './background-jobs.js'

export interface CodingToolsOptions {
  askUser?: (toolCallId: string, params: unknown, signal?: AbortSignal) => ReturnType<ToolDefinition['execute']>
  workspaceRoot: string
  ledger: ApprovalLedger
  /** 项目命令白名单；空数组默认使用常见构建/测试工具。 */
  commandAllowlist?: readonly string[]
  trustedPath?: string
  /** 工作区外只读根目录；允许作为命令参数传入的嵌入式 Skill 脚本等。 */
  readOnlyRoots?: readonly string[]
  /** 命令超时与输出上限；默认值与现有执行器一致。 */
  timeoutMs?: number
  outputCapBytes?: number
  /** 受控 ripgrep 绝对路径；缺省从 Host PATH/MCU_RG_PATH 解析。 */
  rgPath?: string
  /** 只读模式只注册读取/搜索工具，不注册写、移动、删除或命令。 */
  mode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  /** 计划模式隐藏全部写入/执行工具，仅保留只读工具与计划提交。 */
  planMode?: boolean
  /** 文件改动回调：用于 UI 的 changedFiles 与后续撤回。 */
  onFileChanged?: (path: string) => void
  afterFileWrite?: (tool: 'Write' | 'Edit', path: string, signal?: AbortSignal) =>
    Promise<{ summary: string; feedback?: string } | undefined>
  /** 首次改动前的快照；null 表示新建文件，directory 表示原空目录。返回 false 表示该路径无法安全撤回（已有外部修改）。 */
  onFileBeforeChange?: (path: string, before: Buffer | null | 'directory') => boolean | void
  /** 把与某路径关联的另一个路径也标记为不可安全撤回（移动时的成对关系）。 */
  onFileConflict?: (path: string) => void
  /** 记录一次成功的移动，供撤回时把源和目标作为一组处理。 */
  onFileMove?: (from: string, to: string) => void
  /** 已批准命令的冻结可执行文件路径；执行端必须使用该路径。 */
  ticketFor?: (toolCallId: string) => string | undefined
  /** 执行器真实隔离能力变化时回传，供 UI 显示而非猜测。 */
  onEnforcement?: (enforcement: SandboxEnforcement) => void
  /** 保存执行器保留的输出；超出执行器上限的部分无法取回。 */
  outputs?: CommandOutputStore
  /** 任务清单成功写入后的持久化回调；失败即工具失败，不把未保存的清单当成已更新。 */
  onTodos?: (todos: readonly TodoItem[]) => void
  /** 读取当前会话的完整任务清单；用于 todo_read 与压缩后确认。 */
  readTodos?: () => readonly TodoItem[] | undefined
  /** 当前模型是否声明 image input；read_image 执行时动态检查。 */
  supportsImages?: () => boolean
  /** 复用同一后台任务管理器；知识资源重建时进程和任务 ID 必须继续可用。 */
  backgroundJobs?: BackgroundJobManager
  /** 会话关闭时需要取消并等待的后台任务管理器。 */
  onBackgroundJobs?: (manager: BackgroundJobManager) => void
}

const READ_OUTPUT_LIMIT = 32_768
const OUTPUT_PREVIEW_LIMIT = 12_000
const TODO_LIMIT = 100
const TODO_CONTENT_LIMIT = 500
type TodoStatus = 'pending' | 'in_progress' | 'completed'
interface TodoItem { readonly content: string; readonly status: TodoStatus }
const TODO_STATUSES: readonly TodoStatus[] = ['pending', 'in_progress', 'completed']

export const DEFAULT_CODING_COMMANDS = [
  'node',
  'pnpm',
  'npm',
  'yarn',
  'python',
  'python3',
  'cmake',
  'make',
  'ninja',
  'git',
  'tsc',
  'cmd.exe',
] as const

const LIST_LIMIT = 1000

/** The same validated access request is displayed and consumed by Host execution. */
export function codingCommandAccess(params: Record<string, unknown>, mode = 'workspace-write'): { sandboxMode: 'workspace-write' | 'danger-full-access'; justification?: string; timeoutMs?: number } {
  const timeoutMs = params['timeoutMs'] === undefined ? undefined : validateCommandTimeout(params['timeoutMs'])
  const sandboxMode = params['sandboxMode'] ?? (mode === 'danger-full-access' ? 'danger-full-access' : 'workspace-write')
  if (sandboxMode !== 'workspace-write' && sandboxMode !== 'danger-full-access') throw new Error('invalid sandboxMode')
  const justification = typeof params['justification'] === 'string' ? params['justification'].trim() : mode === 'danger-full-access' ? '用户已启用完全权限。' : ''
  if (sandboxMode === 'danger-full-access' && justification === '') throw new Error('danger-full-access requires justification')
  return { sandboxMode, ...(justification === '' ? {} : { justification }), ...(timeoutMs === undefined ? {} : { timeoutMs }) }
}

function schema(value: Record<string, unknown>): never {
  return value as never
}

function textResult(text: string, details: HostToolResult = {}) {
  return { content: [{ type: 'text' as const, text }], details }
}

function jobStatusLine(job: BackgroundJobSnapshot): string {
  return job.detail === undefined ? job.status : `${job.status}, ${job.detail}`
}

/** Validate a complete replacement list; malformed items never reach the UI projection. */
function normalizeTodos(value: unknown): TodoItem[] {
  if (!Array.isArray(value)) throw new Error('todos must be an array')
  if (value.length > TODO_LIMIT) throw new Error(`todos must contain at most ${TODO_LIMIT} items`)
  const seen = new Set<string>()
  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error(`todos[${index}] must be an object`)
    const row = item as Record<string, unknown>
    const content = typeof row['content'] === 'string' ? row['content'].trim() : ''
    if (content === '' || content.length > TODO_CONTENT_LIMIT) throw new Error(`todos[${index}].content must contain 1 to ${TODO_CONTENT_LIMIT} characters`)
    if (seen.has(content)) throw new Error(`duplicate todo content: ${content}`)
    seen.add(content)
    const status = row['status']
    if (!TODO_STATUSES.includes(status as TodoStatus)) throw new Error(`todos[${index}].status must be pending, in_progress, or completed`)
    return { content, status: status as TodoStatus }
  })
}

function displayPath(root: string, absolute: string): string {
  const rel = relative(root, absolute)
  return rel === '' ? '.' : rel.replaceAll('\\', '/')
}

function atomicWrite(absolute: string, content: string): void {
  mkdirSync(dirname(absolute), { recursive: true })
  const temporary = `${absolute}.mcu-${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, content, 'utf8')
    renameSync(temporary, absolute)
  } catch (error) {
    try {
      rmSync(temporary, { force: true })
    } catch {
      // 清理失败不覆盖原始错误
    }
    throw error
  }
}


function simpleDiff(root: string, absolute: string, before: string, after: string): string {
  const path = displayPath(root, absolute)
  const beforeLines = before.split('\n')
  const afterLines = after.split('\n')
  const lines = [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`,
    ...beforeLines.map((line) => `-${line}`),
    ...afterLines.map((line) => `+${line}`),
  ]
  return lines.join('\n').slice(0, 64 * 1024)
}

/** Complete snapshots only: a clipped file must never appear as the actual diff. */
function fileDiffDetails(path: string, before: Buffer | null, after: string): HostToolResult {
  const oldText = before?.toString('utf8') ?? null
  if ((oldText?.length ?? 0) + after.length > 256 * 1024 || oldText?.includes('\0') || after.includes('\0')
    || (before !== null && !Buffer.from(oldText!, 'utf8').equals(before))) {
    return { truncated: true, diffOmitted: 'File diff is too large or binary; inspect the workspace file.' }
  }
  return { fileDiffs: [{ path, oldText, newText: after }] }
}

function quoteWindowsArgument(value: string): string {
  if (value.includes('"')) throw new Error('Windows command wrappers do not support arguments containing double quotes; use an executable directly')
  return value === '' || /\s/.test(value) ? `"${value}"` : value
}

/**
 * Windows 的 pnpm/npm 是 .cmd 包装器，Node spawn 不能直接执行；
 * 只有显式项目命令经 cmd.exe 一行执行，命令与参数仍来自受控工具调用。
 */
function runProjectCommand(
  executor: CommandExecutor,
  command: string,
  args: readonly string[],
  signal: AbortSignal | undefined,
  executable: string | undefined,
  cwd: string | undefined,
  onOutput?: CommandOutputListener,
  mode: 'workspace-write' | 'danger-full-access' = 'workspace-write',
  timeoutMs?: number,
  background = false,
): Promise<Awaited<ReturnType<CommandExecutor['run']>>> {
  if (process.platform === 'win32') {
    const resolved = executor.resolveExecutable(command)
    if (resolved !== undefined && !/\.(?:exe|com)$/i.test(resolved)) {
      // 固定包装器绝对路径，避免 cmd.exe 在当前目录命中同名 pnpm.cmd。
      const wrapper = existsSync(`${resolved}.cmd`) ? `${resolved}.cmd` : resolved
      const line = [quoteWindowsArgument(wrapper), ...args.map(quoteWindowsArgument)].join(' ')
      return executor.run('cmd.exe', ['/d', '/s', '/c', line], signal, {
        mode,
        background,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(executable === undefined ? {} : { executable }),
        ...(cwd === undefined ? {} : { cwd }),
        ...(onOutput === undefined ? {} : { onOutput }),
      })
    }
  }
  return executor.run(command, args, signal, {
    mode,
    background,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(executable === undefined ? {} : { executable }),
    ...(cwd === undefined ? {} : { cwd }),
    ...(onOutput === undefined ? {} : { onOutput }),
  })
}

function applyEdits(content: string, edits: readonly { oldText: string; newText: string }[]): string {
  let next = content
  for (const edit of edits) {
    if (edit.oldText === '') throw new Error('edit oldText must not be empty')
    const normalized = next.replaceAll('\r\n', '\n')
    const needle = edit.oldText.replaceAll('\r\n', '\n')
    const first = normalized.indexOf(needle)
    if (first === -1) throw new Error(`edit oldText not found: ${edit.oldText.slice(0, 80)}`)
    const second = normalized.indexOf(needle, first + 1)
    if (second !== -1) throw new Error(`edit oldText is not unique: ${edit.oldText.slice(0, 80)}`)
    // Map only the matched boundaries back to the original bytes; leave other regions intact.
    let start = 0
    for (let offset = 0; offset < first; offset++, start++) {
      if (next[start] === '\r' && next[start + 1] === '\n') start++
    }
    let end = start
    for (let offset = 0; offset < needle.length; offset++, end++) {
      if (next[end] === '\r' && next[end + 1] === '\n') end++
    }
    const eol = /\r?\n/u.exec(next.slice(start, end))?.[0] ?? /\r?\n/u.exec(next)?.[0] ?? '\n'
    const replacement = edit.newText.replaceAll('\r\n', '\n').replaceAll('\n', eol)
    next = `${next.slice(0, start)}${replacement}${next.slice(end)}`
  }
  return next
}

/**
 * Coding 工具集：名称稳定，参数是纯 JSON Schema，执行全部经过 Host 路径边界与命令执行器。
 */
export function createCodingTools(options: CodingToolsOptions): ToolDefinition[] {
  const root = resolve(options.workspaceRoot)
  const readOnly = options.mode === 'read-only' || options.planMode === true
  const backgroundJobs = options.backgroundJobs ?? new BackgroundJobManager()
  options.onBackgroundJobs?.(backgroundJobs)
  const ledger = options.ledger
  const allowlist = options.commandAllowlist === undefined || options.commandAllowlist.length === 0
    ? [...DEFAULT_CODING_COMMANDS]
    : [...options.commandAllowlist]
  let executor: CommandExecutor | undefined
  const usedApprovals = new Set<string>()
  const makeExecutor = (dangerApproval?: CommandPolicy['dangerApproval']): CommandExecutor => new CommandExecutor(root, {
    allowlist,
    mode: 'workspace-write',
    allowWrapperArgs: true,
    ...(dangerApproval === undefined ? {} : { allowUnrestricted: true, allowUnrestrictedCommands: true, dangerApproval }),
    ...(options.trustedPath === undefined ? {} : { trustedPath: options.trustedPath }),
    ...(options.readOnlyRoots === undefined ? {} : { readOnlyRoots: options.readOnlyRoots }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.outputCapBytes === undefined ? {} : { outputCapBytes: options.outputCapBytes }),
  })
  const commandExecutor = (): CommandExecutor => {
    if (executor === undefined) {
      executor = makeExecutor()
      options.onEnforcement?.(executor.enforcement())
    }
    return executor
  }

  const requireApproval = (toolCallId: string, params: unknown): void => {
    if (!ledger.matches(toolCallId, params)) {
      throw new Error('command requires a matching one-time approval')
    }
  }

  const tools: ToolDefinition[] = [
    {
      name: 'read_file',
      label: 'Read File',
      description: 'Read a text file inside the workspace; returns 1-based line numbers, the actual displayed range, and the EOF or continuation position. Defaults to at most 2000 lines and 48 KiB, with at most 4 KiB per line; continue from the offset shown in the body when truncated. Use list_files for directories. Example: read_file(path="src/app.ts", offset=1, limit=200).',
      promptSnippet: 'read_file(path, offset?, limit?) - read a workspace file',
      parameters: schema({
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the workspace root, or an absolute path inside the workspace.' },
          offset: { type: 'integer', minimum: 1, default: 1, description: '1-based first line to read. Use the continuation offset from a capped result.' },
          limit: { type: 'integer', minimum: 1, maximum: MAX_READ_LINES, default: MAX_READ_LINES, description: 'Maximum source lines to return; the byte cap can return fewer lines.' },
        },
        required: ['path'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown, signal: AbortSignal | undefined) {
        const p = params as Record<string, unknown>
        const result = await readWorkspaceFile(root, String(p['path'] ?? ''), {
          ...(typeof p['offset'] === 'number' ? { offset: p['offset'] } : {}),
          ...(typeof p['limit'] === 'number' ? { limit: p['limit'] } : {}),
          ...(signal === undefined ? {} : { signal }),
        })
        return textResult(result.text, {
          path: result.path,
          startLine: result.startLine,
          endLine: result.endLine,
          eof: result.eof,
          truncated: result.truncated,
          ...(result.nextOffset === undefined ? {} : { nextOffset: result.nextOffset }),
          ...(result.totalLines === undefined ? {} : { totalLines: result.totalLines }),
          ...(result.lineTruncated === undefined ? {} : { lineTruncated: true }),
        })
      },
    },
    {
      name: 'read_image',
      label: 'Read Image',
      description: 'Read a PNG/JPEG/WebP/GIF image inside the workspace and return the image itself; large images are downscaled by Pi and extension-less files are detected from their signature. Requires a model that accepts image input.',
      promptSnippet: 'read_image(file_path) - read a workspace PNG/JPEG/WebP/GIF image; requires an image-capable model',
      parameters: schema({
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'Image path relative to the workspace root, or an absolute path inside the workspace. PNG/JPEG/WebP/GIF; extension-less files are detected from their signature.' },
        },
        required: ['file_path'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown, signal: AbortSignal | undefined) {
        const p = params as Record<string, unknown>
        const filePath = String(p['file_path'] ?? '')
        if (filePath.trim() === '') throw new Error('file_path must be a non-empty string')
        if (options.supportsImages?.() === false) {
          throw new Error('read_image requires a model that accepts image input; switch to an image-capable model to read this image')
        }
        const image = await readWorkspaceImage(root, filePath, {
          maxBytes: MAX_IMAGE_BYTES,
          ...(signal === undefined ? {} : { signal }),
        })
        return {
          content: [
            { type: 'text' as const, text: formatImageReadOutput(image.path, image) },
            { type: 'image' as const, data: image.data, mimeType: image.mediaType },
          ],
          details: {
            path: image.absolutePath,
            image: {
              mediaType: image.mediaType,
              bytes: image.bytes,
              width: image.width,
              height: image.height,
              ...(image.originalDimensions === undefined ? {} : { originalDimensions: image.originalDimensions }),
            },
          },
        }
      },
    },
    {
      name: 'list_files',
      label: 'List Files',
      description: 'List one directory level inside the workspace, up to 1000 entries; truncation is noted in the body—narrow with find_files or a subdirectory. Excludes protected names and symlinks.',
      promptSnippet: 'list_files(path?) - list workspace files',
      parameters: schema({
        type: 'object',
        properties: { path: { type: 'string', default: '.', description: 'Directory inside the workspace. Defaults to the workspace root; does not recurse.' } },
        required: [],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown) {
        const p = params as Record<string, unknown>
        const start = typeof p['path'] === 'string' && p['path'] !== '' ? p['path'] : '.'
        const absolute = pathInside(root, start)
        if (!existsSync(absolute)) {
          const zip = pathInside(root, `${start}.zip`)
          const hint = existsSync(zip) && statSync(zip).isFile() ? `；存在 ${displayPath(root, zip)}，它是压缩包，尚未解压成目录` : ''
          throw new Error(`目录不存在：${displayPath(root, absolute)}${hint}。请先列出实际父目录，使用已有路径。`)
        }
        const visible = readdirSync(absolute, { withFileTypes: true })
          .filter(entry => !protectedWorkspaceName(entry.name) && !entry.isSymbolicLink())
        const entries = visible
          .slice(0, LIST_LIMIT)
          .map((entry) => `${entry.isDirectory() ? 'dir ' : 'file'} ${entry.name}`)
        const truncated = visible.length > LIST_LIMIT
        const notice = truncated ? [`Directory listing capped: showing ${entries.length} of ${visible.length} entries. Use find_files with a narrower pattern or list a subdirectory.`] : []
        return textResult([...entries, ...notice].join('\n'), { path: displayPath(root, absolute), count: entries.length, truncated, totalCount: visible.length })
      },
    },
    {
      name: 'find_files',
      label: 'Find Files',
      description: 'Find workspace file paths by glob without searching contents. Returns relative paths, count, range, and completion status; honors ignore rules and excludes protected paths, and truncation or failure cannot prove absence. Example: find_files(pattern="**/*.json").',
      promptSnippet: 'find_files(pattern, path?, limit?) - find file paths by glob; respects workspace ignore rules',
      parameters: schema({
        type: 'object',
        properties: {
          pattern: { type: 'string', description: "Ripgrep file glob, such as '**/*.ts' or 'src/**/*.json'. Slash-containing patterns match from the workspace root; use **/ to match at any depth." },
          path: { type: 'string', default: '.', description: 'Search root directory inside the workspace; defaults to the workspace root.' },
          limit: { type: 'integer', minimum: 1, maximum: 1000, default: 200, description: 'Maximum paths returned. Narrow path or pattern when results are capped.' },
        },
        required: ['pattern'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown, signal: AbortSignal | undefined) {
        const p = params as Record<string, unknown>
        const result = await findWorkspaceFiles(root, String(p['pattern'] ?? ''), {
          ...(typeof p['path'] === 'string' && p['path'] !== '' ? { path: p['path'] } : {}),
          ...(typeof p['limit'] === 'number' ? { limit: p['limit'] } : {}),
          ...(signal === undefined ? {} : { signal }),
          ...(options.rgPath === undefined ? {} : { ripgrep: { executable: options.rgPath } }),
        })
        const summary = result.status === 'complete'
          ? `Found ${result.returnedCount} paths. Scope: ${result.scope}`
          : `[Search ${result.status}; returned ${result.returnedCount} paths${result.reason === undefined ? '' : `; ${result.reason}`}; scope: ${result.scope}]`
        return textResult([...result.paths, summary].join('\n'), {
          paths: result.paths,
          status: result.status,
          returnedCount: result.returnedCount,
          truncated: result.truncated,
          scope: result.scope,
          ...(result.reason === undefined ? {} : { reason: result.reason }),
        })
      },
    },
    {
      name: 'search_files',
      label: 'Search Files',
      description: 'Search workspace text content with a ripgrep regular expression and return paths, 1-based line numbers, matching lines, and completion status. Honors ignore rules and excludes protected paths; supports glob and context, and truncation or failure cannot prove absence. Example: search_files(pattern="TODO", glob="src/**/*.ts", context=2).',
      promptSnippet: 'search_files(pattern, path?, glob?, context?, limit?, ignoreCase?) - search text in workspace files',
      parameters: schema({
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Ripgrep regular expression, not a filename glob. Escape regex metacharacters to match them literally.' },
          path: { type: 'string', default: '.', description: 'File or directory inside the workspace to search; defaults to the workspace root.' },
          glob: { type: 'string', description: "Ripgrep file glob, such as '*.ejs' or '**/*.ts'. Slash-containing patterns match from the workspace root; use **/ to match at any depth." },
          context: { type: 'integer', minimum: 0, maximum: 20, default: 0, description: 'Surrounding lines before and after each match.' },
          limit: { type: 'integer', minimum: 1, maximum: 1000, default: 200, description: 'Maximum result lines returned, including context lines. Narrow the query when capped.' },
          ignoreCase: { type: 'boolean', default: true, description: 'Case-insensitive by default; set false for exact symbol casing.' },
        },
        required: ['pattern'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown, signal: AbortSignal | undefined) {
        const p = params as Record<string, unknown>
        const result = await searchWorkspaceContent(root, String(p['pattern'] ?? ''), {
          ...(typeof p['path'] === 'string' && p['path'] !== '' ? { path: p['path'] } : {}),
          ...(typeof p['glob'] === 'string' && p['glob'] !== '' ? { glob: p['glob'] } : {}),
          ...(typeof p['context'] === 'number' ? { context: p['context'] } : {}),
          ...(typeof p['limit'] === 'number' ? { limit: p['limit'] } : {}),
          ...(typeof p['ignoreCase'] === 'boolean' ? { ignoreCase: p['ignoreCase'] } : {}),
          ...(signal === undefined ? {} : { signal }),
          ...(options.rgPath === undefined ? {} : { ripgrep: { executable: options.rgPath } }),
        })
        const summary = result.status === 'complete'
          ? result.returnedCount === 0
            ? `No matches found. Scope: ${result.scope}`
            : `Found ${result.returnedCount} matches. Scope: ${result.scope}`
          : `[Search ${result.status}; returned ${result.returnedCount} matches${result.reason === undefined ? '' : `; ${result.reason}`}; scope: ${result.scope}]`
        return textResult([...result.matches, summary].join('\n'), {
          matches: result.returnedCount,
          // 06′：与显示行同源的结构化路径（去重、受 limit 约束），不从显示正文解析。
          matchedPaths: result.paths ?? [],
          status: result.status,
          returnedCount: result.returnedCount,
          truncated: result.truncated,
          scope: result.scope,
          ...(result.reason === undefined ? {} : { reason: result.reason }),
        })
      },
    },
    {
      name: 'write_file',
      label: 'Write File',
      description: 'Create or replace a file inside the workspace; writes go through a temporary file + rename. Prefer edit_file for focused changes; use write_file for new files or a deliberate full replacement.',
      promptSnippet: 'write_file(path, content) - create or replace a workspace file',
      parameters: schema({
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown, signal?: AbortSignal) {
        const p = params as Record<string, unknown>
        const absolute = pathInside(root, String(p['path'] ?? ''))
        const content = String(p['content'] ?? '')
        const before = existsSync(absolute) ? readFileSync(absolute) : null
        atomicWrite(absolute, content)
        // 只有实际写入成功后才登记备份；失败写入不能污染撤回快照。
        options.onFileBeforeChange?.(displayPath(root, absolute), before)
        options.onFileChanged?.(displayPath(root, absolute))
        const check = await options.afterFileWrite?.('Write', displayPath(root, absolute), signal)
        const feedback = check?.feedback === undefined ? '' : '\n' + wrapUntrusted('project-hook', check.feedback)
        return textResult(`wrote ${displayPath(root, absolute)} (${Buffer.byteLength(content, 'utf8')} bytes)` + feedback, {
          ...(check === undefined || check.feedback !== undefined ? {} : { projectHookSummary: check.summary }),
          path: displayPath(root, absolute),
          bytes: Buffer.byteLength(content, 'utf8'),
          ...fileDiffDetails(displayPath(root, absolute), before, content),
        })
      },
    },
    {
      name: 'edit_file',
      label: 'Edit File',
      description: 'Modify a workspace file with exact text replacements; oldText must match uniquely in the original file. Read the file first; each oldText must be unique. Prefer this over write_file for focused changes.',
      promptSnippet: 'edit_file(path, edits) - apply exact text replacements',
      parameters: schema({
        type: 'object',
        properties: {
          path: { type: 'string' },
          edits: {
            type: 'array',
            items: {
              type: 'object',
              properties: { oldText: { type: 'string' }, newText: { type: 'string' } },
              required: ['oldText', 'newText'],
              additionalProperties: false,
            },
          },
        },
        required: ['path', 'edits'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown, signal?: AbortSignal) {
        const p = params as Record<string, unknown>
        const absolute = pathInside(root, String(p['path'] ?? ''))
        const beforeBuffer = readFileSync(absolute)
        const before = beforeBuffer.toString('utf8')
        const edits = Array.isArray(p['edits'])
          ? p['edits'].map((entry) => {
              const record = entry as Record<string, unknown>
              return { oldText: String(record['oldText'] ?? ''), newText: String(record['newText'] ?? '') }
            })
          : []
        if (edits.length === 0) throw new Error('edit_file requires at least one edit')
        // 只有完整替换且实际写入成功后才登记备份；oldText 不匹配或写盘失败不能污染撤回快照。
        const after = applyEdits(before, edits)
        atomicWrite(absolute, after)
        options.onFileBeforeChange?.(displayPath(root, absolute), beforeBuffer)
        options.onFileChanged?.(displayPath(root, absolute))
        const check = await options.afterFileWrite?.('Edit', displayPath(root, absolute), signal)
        const feedback = check?.feedback === undefined ? '' : '\n' + wrapUntrusted('project-hook', check.feedback)
        return textResult(`edited ${displayPath(root, absolute)}` + feedback, {
          ...(check === undefined || check.feedback !== undefined ? {} : { projectHookSummary: check.summary }),
          path: displayPath(root, absolute),
          diff: simpleDiff(root, absolute, before, after),
          ...fileDiffDetails(displayPath(root, absolute), beforeBuffer, after),
        })
      },
    },
    {
      name: 'move_file',
      label: 'Move File',
      description: 'Move or rename a file inside the workspace.',
      promptSnippet: 'move_file(from, to) - move or rename a workspace file',
      parameters: schema({
        type: 'object',
        properties: { from: { type: 'string' }, to: { type: 'string' } },
        required: ['from', 'to'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown) {
        const p = params as Record<string, unknown>
        const from = pathInside(root, String(p['from'] ?? ''))
        const to = pathInside(root, String(p['to'] ?? ''))
        const fromBefore = readFileSync(from)
        const toBefore = existsSync(to) ? readFileSync(to) : null
        mkdirSync(dirname(to), { recursive: true })
        renameSync(from, to)
        const fromPath = displayPath(root, from)
        const toPath = displayPath(root, to)
        // 移动是一对路径的原子操作：源不可安全撤回时，目标也必须一并标记冲突，避免只撤回目标而丢源内容。
        const fromSafe = options.onFileBeforeChange?.(fromPath, fromBefore) !== false
        const toSafe = options.onFileBeforeChange?.(toPath, toBefore) !== false
        if (!fromSafe) options.onFileConflict?.(toPath)
        if (!toSafe) options.onFileConflict?.(fromPath)
        options.onFileMove?.(fromPath, toPath)
        options.onFileChanged?.(fromPath)
        options.onFileChanged?.(toPath)
        return textResult(`moved ${displayPath(root, from)} -> ${displayPath(root, to)}`, {
          from: displayPath(root, from),
          to: displayPath(root, to),
        })
      },
    },
    {
      name: 'delete_file',
      label: 'Delete File',
      description: 'Delete a file or empty directory inside the workspace.',
      promptSnippet: 'delete_file(path) - delete a workspace file',
      parameters: schema({
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown) {
        const p = params as Record<string, unknown>
        const absolute = pathInside(root, String(p['path'] ?? ''))
        if (absolute === root) throw new Error('cannot delete the workspace root')
        if (statSync(absolute).isDirectory()) {
          if (readdirSync(absolute).length !== 0) throw new Error('directory is not empty')
          rmdirSync(absolute)
          options.onFileBeforeChange?.(displayPath(root, absolute), 'directory')
        } else {
          const before = readFileSync(absolute)
          rmSync(absolute)
          options.onFileBeforeChange?.(displayPath(root, absolute), before)
        }
        options.onFileChanged?.(displayPath(root, absolute))
        return textResult(`deleted ${displayPath(root, absolute)}`, { path: displayPath(root, absolute) })
      },
    },
    {
      name: 'exec_command',
      label: 'Exec Command',
      description: options.mode === 'danger-full-access'
        ? 'Run a project build, test, or check command. The user enabled full access, so commands run with the current user\'s permissions and without OS file isolation. Example: command "python", args ["-B", "tools/build.py"]; pass an executable plus args, not a single shell line.'
        : 'Run a project build, test, or check command. Commands in the workspace sandbox run without per-call confirmation; device writes (flash, erase, debug register/memory writes, serial send) and widening to danger-full-access require confirmation. Defaults to workspace-write; under Windows ACL a piped child process may hit EPERM—when a compatible permission is required, explicitly request sandboxMode=danger-full-access with a justification; this call then runs with the current user\'s permissions and without OS file isolation, and is never retried automatically. Example: command "python", args ["-B", "tools/build.py"]; pass an executable plus args, not a single shell line.',
      promptSnippet: options.mode === 'danger-full-access'
        ? 'exec_command(command, args?, cwd?, timeoutMs?, run_in_background?, sandboxMode?, justification?) - command is an executable, args is an array; full access is enabled'
        : 'exec_command(command, args?, cwd?, timeoutMs?, run_in_background?, sandboxMode?, justification?) - command is an executable, args is an array; workspace commands run in the sandbox, device writes and escalation need confirmation',
      parameters: schema({
        type: 'object',
        properties: {
          command: { type: 'string' },
          args: { type: 'array', items: { type: 'string' } },
          cwd: { type: 'string' },
          timeoutMs: { type: 'integer', minimum: 1, maximum: MAX_COMMAND_TIMEOUT_MS, default: DEFAULT_COMMAND_TIMEOUT_MS, description: 'Per-call time limit in milliseconds; default 30000, maximum 600000. Ignored when run_in_background is true. Cancellation still stops the process.' },
          run_in_background: { type: 'boolean', default: false, description: 'Start a background process and return its job id immediately; read it with job_output and stop it with job_kill.' },
          sandboxMode: { type: 'string', enum: ['workspace-write', 'danger-full-access'] },
          justification: { type: 'string' },
        },
        required: ['command'],
        additionalProperties: false,
      }),
      async execute(toolCallId: string, params: unknown, signal: AbortSignal | undefined, onUpdate: Parameters<ToolDefinition['execute']>[3]) {
        const p = params as Record<string, unknown>
        requireApproval(toolCallId, params)
        const access = codingCommandAccess(p, options.mode)
        if (usedApprovals.has(toolCallId)) throw new Error('command approval already consumed')
        usedApprovals.add(toolCallId)
        const executable = options.ticketFor?.(toolCallId)
        let authorized = false
        const activeExecutor = access.sandboxMode === 'danger-full-access' ? makeExecutor({
          authorize: (request, abort) => {
            if (authorized || abort?.aborted || executable === undefined || request.executable !== executable || !ledger.matches(toolCallId, params)) return 'denied'
            authorized = true
            options.onEnforcement?.({ mode: 'danger-full-access', level: 'unrestricted', reasons: [options.mode === 'danger-full-access'
              ? 'danger-full-access: 用户已启用完全权限，无 OS 隔离' : 'danger-full-access: 本次调用已授权，无 OS 隔离'] })
            return 'approved'
          },
        }) : commandExecutor()
        if (access.sandboxMode === 'workspace-write') options.onEnforcement?.(activeExecutor.enforcement())
        const command = String(p['command'] ?? '')
        const args = Array.isArray(p['args']) ? p['args'].map(String) : []
        const cwd = typeof p['cwd'] === 'string' && p['cwd'] !== '' ? pathInside(root, p['cwd']) : undefined
        if (p['run_in_background'] !== undefined && typeof p['run_in_background'] !== 'boolean') throw new Error('run_in_background must be a boolean')
        if (p['run_in_background'] === true) {
          if (signal?.aborted) throw new CommandAbortedError('ABORTED_BEFORE_DISPATCH')
          let jobId: string
          try {
            jobId = backgroundJobs.start({
              label: [command, ...args].join(' '),
              command,
              args,
              cwd: cwd ?? root,
              start: (jobSignal, onOutput) => runProjectCommand(
                activeExecutor, command, args, jobSignal, executable, cwd, onOutput, access.sandboxMode, access.timeoutMs, true,
              ),
              ...(access.sandboxMode === 'danger-full-access' ? { dispose: () => activeExecutor.dispose() } : {}),
            })
          } catch (error) {
            if (access.sandboxMode === 'danger-full-access') activeExecutor.dispose()
            throw error
          }
          return textResult(JSON.stringify({ jobId, status: 'running', command, args, cwd: cwd ?? root }), {
            jobId, status: 'running', background: true, cwd: cwd ?? root, enforcement: activeExecutor.enforcement(),
          })
        }
        let progress: CommandOutput = { stdout: '', stderr: '', truncated: false }
        let updateTimer: ReturnType<typeof setTimeout> | undefined
        let lastUpdate = 0
        const publish = (): void => {
          updateTimer = undefined
          if (signal?.aborted) return
          lastUpdate = Date.now()
          onUpdate?.(textResult('', { ...progress, cwd: cwd ?? root, timedOut: false, enforcement: activeExecutor.enforcement() }))
        }
        let result
        try {
          result = await runProjectCommand(
            activeExecutor,
            command,
            args,
            signal,
            executable,
            cwd,
            output => {
              progress = output
              options.onEnforcement?.(activeExecutor.enforcement())
              if (Date.now() - lastUpdate >= 50 && updateTimer === undefined) publish()
              else if (updateTimer === undefined) updateTimer = setTimeout(publish, 50)
            },
            access.sandboxMode,
            access.timeoutMs,
          )
        } catch (error) {
          if (!(error instanceof CommandAbortedError)) throw error
          let retentionError: string | undefined
          try { options.outputs?.put({ toolCallId, command: [command, ...args].join(' '), ...progress, exitCode: null }) } catch { retentionError = 'Output retention failed; complete captured output is included inline.' }
          return { ...textResult(JSON.stringify({ ...progress, exitCode: null, aborted: true, hint: '命令已停止', ...(retentionError === undefined ? {} : { retentionError }) }), { ...progress, exitCode: null, cwd: cwd ?? root, timedOut: false, aborted: true, enforcement: activeExecutor.enforcement() }), isError: true }
        } finally {
          if (updateTimer !== undefined) clearTimeout(updateTimer)
          options.onEnforcement?.(activeExecutor.enforcement())
          if (access.sandboxMode === 'danger-full-access') activeExecutor.dispose()
        }
        const enforcement: SandboxEnforcement = activeExecutor.enforcement()
        let retained = false
        let retentionError: string | undefined
        try { options.outputs?.put({
          toolCallId,
          command: [command, ...args].join(' '),
          stdout: result.stdout,
          stderr: result.stderr,
          exitCode: result.exitCode,
          truncated: result.truncated,
        }); retained = options.outputs?.get(toolCallId) !== undefined } catch { retentionError = 'Output retention failed; complete captured output is included inline.' }
        const preview = (text: string) => {
          const chars = Array.from(text)
          if (!retained || chars.length <= OUTPUT_PREVIEW_LIMIT / 2) return { text, omittedCharacters: 0 }
          const count = OUTPUT_PREVIEW_LIMIT / 4
          return { text: chars.slice(0, count).join('') + '\n[... omitted ...]\n' + chars.slice(-count).join(''), omittedCharacters: chars.length - count * 2 }
        }
        const stdoutPreview = preview(result.stdout)
        const stderrPreview = preview(result.stderr)
        const omittedCharacters = stdoutPreview.omittedCharacters + stderrPreview.omittedCharacters
        return textResult(
          JSON.stringify({
            exitCode: result.exitCode,
            stdout: stdoutPreview.text,
            stderr: stderrPreview.text,
            ...(retentionError === undefined ? {} : { retentionError }),
            ...(omittedCharacters === 0 ? {} : { previewClipped: true, omittedCharacters, characterUnit: 'Unicode code points', hint: `Read captured stdout then stderr with read_output({"toolCallId":${JSON.stringify(toolCallId)},"offset":0,"limit":${READ_OUTPUT_LIMIT}}); continue using nextOffset.` }),
            timedOut: result.timedOut,
            truncated: result.truncated,
            enforcement,
            ...(result.truncated ? { executorWarning: `输出已截断；超出执行器上限的内容未保留，无法恢复。${!retained ? '' : `用 read_output({"toolCallId":"${toolCallId}"}) 读取已保留的输出。`}` } : {}),
          }),
          {
            exitCode: result.exitCode,
            stdout: result.stdout,
            stderr: result.stderr,
            timedOut: result.timedOut,
            truncated: result.truncated,
            enforcement,
            toolCallId,
            cwd: cwd ?? root,
          },
        )
      },
    },
    {
      name: 'read_output',
      label: 'Read Output',
      description: 'Read output already retained by this session for a command or MCP tool by its toolCallId; each page is bounded by the final visible byte budget, and content beyond the executor limit cannot be recovered. Call it only after a truncated exec_command or MCP result, passing that toolCallId.',
      promptSnippet: `read_output(toolCallId, offset=0, limit=32768) - page retained output; each page is capped at ${READ_OUTPUT_PAGE_BYTES} UTF-8 bytes and nextOffset follows the actually returned text; executor overflow cannot be recovered`,
      parameters: schema({
        type: 'object',
        properties: { toolCallId: { type: 'string' }, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: READ_OUTPUT_LIMIT } },
        required: ['toolCallId'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown) {
        const p = params as Record<string, unknown>
        const id = String(p['toolCallId'] ?? '')
        const entry = options.outputs?.get(id)
        if (entry === undefined) throw new Error(`no stored output for toolCallId: ${id}`)
        const offset = p['offset'] ?? 0
        const limit = p['limit'] ?? READ_OUTPUT_LIMIT
        if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw new Error('offset must be a nonnegative integer')
        if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > READ_OUTPUT_LIMIT) throw new Error(`limit must be between 1 and ${READ_OUTPUT_LIMIT}`)
        const chars = Array.from(entry.stdout + entry.stderr)
        if (offset > chars.length) throw new Error('offset exceeds output length')
        // 04′ P1/P2：按最终可见字节预算分页；回读正文会经 wrapUntrusted 消毒后截断，
        // 因此按消毒后的字节数反算页大小，保证 nextOffset 对应实际可见内容。
        const page = pageForUntrustedRead(chars, offset, limit)
        const nextOffset = page.nextOffset
        const metadata = { toolCallId: id, exitCode: entry.exitCode, offset, nextOffset, totalCharacters: chars.length, stdoutCharacters: Array.from(entry.stdout).length, stderrCharacters: Array.from(entry.stderr).length, end: nextOffset === chars.length, characterUnit: 'Unicode code points', pageBytes: READ_OUTPUT_PAGE_BYTES, truncated: entry.truncated }
        return textResult(JSON.stringify({ ...metadata, text: page.text, ...(entry.truncated ? { warning: '输出已截断；超出执行器上限的内容未保留，无法恢复。' } : {}) }), metadata)
      },
    },
    {
      name: 'job_output',
      label: 'Read Job Output',
      description: 'Read output added since the previous read for a background job; the optional wait blocks until the job finishes or the timeout expires.',
      promptSnippet: 'job_output(job_id, wait?, timeout_ms?) - read a background job; wait blocks until it settles or times out',
      parameters: schema({
        type: 'object',
        properties: {
          job_id: { type: 'string' },
          wait: { type: 'boolean', default: false, description: 'Block until the job finishes or timeout expires; a timed-out wait leaves the job running.' },
          timeout_ms: { type: 'integer', minimum: 1, maximum: MAX_COMMAND_TIMEOUT_MS, default: 30000 },
        },
        required: ['job_id'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown, signal: AbortSignal | undefined) {
        const p = params as Record<string, unknown>
        const id = String(p['job_id'] ?? '')
        if (id === '') throw new Error('job_id must be a non-empty string')
        if (p['wait'] !== undefined && typeof p['wait'] !== 'boolean') throw new Error('wait must be a boolean')
        if (p['timeout_ms'] !== undefined && (typeof p['timeout_ms'] !== 'number' || !Number.isSafeInteger(p['timeout_ms']) || p['timeout_ms'] < 1 || p['timeout_ms'] > MAX_COMMAND_TIMEOUT_MS)) {
          throw new Error(`timeout_ms must be an integer between 1 and ${MAX_COMMAND_TIMEOUT_MS}`)
        }
        if (p['wait'] === true) await backgroundJobs.waitFor(id, (p['timeout_ms'] as number | undefined) ?? 30_000, signal)
        const read = backgroundJobs.read(id)
        const body = read.text === '' ? '(no new output)' : read.text
        const pageMarker = read.hasMore ? '\n[output page truncated; call job_output again]' : ''
        return textResult(`${body}${read.truncated ? '\n[output truncated]' : ''}${pageMarker}\n[status: ${jobStatusLine(read.job)}]`, {
          jobId: id, job: read.job, truncated: read.truncated, hasMore: read.hasMore,
        })
      },
    },
    {
      name: 'job_list',
      label: 'List Jobs',
      description: 'List the current session\'s background jobs and their status.',
      promptSnippet: 'job_list() - list background jobs',
      parameters: schema({ type: 'object', properties: {}, additionalProperties: false }),
      async execute() {
        const jobs = backgroundJobs.list()
        return textResult(jobs.length === 0 ? '(no background jobs)' : jobs.map(job => `${job.id} [${job.kind}] ${job.status} — ${job.label}`).join('\n'), { jobs })
      },
    },
    {
      name: 'job_kill',
      label: 'Kill Job',
      description: 'Request cancellation of a background job; cancellation terminates the whole process tree.',
      promptSnippet: 'job_kill(job_id, reason?) - request cancellation of a background job',
      parameters: schema({
        type: 'object',
        properties: { job_id: { type: 'string' }, reason: { type: 'string' } },
        required: ['job_id'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown) {
        const p = params as Record<string, unknown>
        const id = String(p['job_id'] ?? '')
        if (id === '') throw new Error('job_id must be a non-empty string')
        const reason = typeof p['reason'] === 'string' && p['reason'].trim() !== '' ? p['reason'].trim() : undefined
        const outcome = backgroundJobs.kill(id, reason)
        const job = backgroundJobs.get(id)
        return textResult(outcome === 'requested' ? `requested cancellation of job ${id}` : `job ${id} had already finished [status: ${jobStatusLine(job)}]`, { outcome, job })
      },
    },
    {
      name: 'todo_write',
      label: 'Update Todo List',
      description: 'Update the current session task list by sending the complete list, replacing the previous one; use only during implementation to track multi-step work, not during planning (use exit_plan_mode), and skip it for single-step requests.',
      promptSnippet: 'todo_write(todos) - replace the whole task list; statuses: pending | in_progress | completed',
      parameters: schema({
        type: 'object',
        properties: {
          todos: {
            type: 'array',
            maxItems: TODO_LIMIT,
            items: {
              type: 'object',
              properties: {
                content: { type: 'string', minLength: 1, maxLength: TODO_CONTENT_LIMIT, description: 'A short imperative task description.' },
                status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
              },
              required: ['content', 'status'],
              additionalProperties: false,
            },
          },
        },
        required: ['todos'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown) {
        const p = params as Record<string, unknown>
        const todos = normalizeTodos(p['todos'])
        options.onTodos?.(todos)
        const completed = todos.filter(todo => todo.status === 'completed').length
        const active = todos.filter(todo => todo.status === 'in_progress').length
        const pending = todos.length - completed - active
        const summary = todos.length === 0 ? '任务清单已清空。'
          : `任务清单已更新：${completed}/${todos.length} 已完成，${active} 进行中，${pending} 待处理。`
        return textResult(summary, { todos, total: todos.length, completed, inProgress: active, pending })
      },
    },
    {
      name: 'todo_read',
      label: 'Read Todo List',
      description: 'Read the current session task list in full (not truncated by context compaction); use it to confirm all items before updating the list.',
      promptSnippet: 'todo_read() - read the full current task list, including items omitted from a compacted context',
      parameters: schema({ type: 'object', properties: {}, additionalProperties: false }),
      async execute() {
        const todos = options.readTodos?.() ?? []
        const completed = todos.filter(todo => todo.status === 'completed').length
        const active = todos.filter(todo => todo.status === 'in_progress').length
        const pending = todos.length - completed - active
        return textResult(JSON.stringify({ todos, total: todos.length, completed, inProgress: active, pending }),
          { todos, total: todos.length, completed, inProgress: active, pending })
      },
    },
  ]
  if (options.askUser !== undefined) tools.push({
    name: 'ask_user', label: 'Ask User',
    description: 'Ask one or more questions and wait for real user answers in the current tool call. Never invent a default answer.',
    parameters: schema({ type: 'object', properties: { questions: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' }, multiple: { type: 'boolean' }, options: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' } }, required: ['id', 'label'], additionalProperties: false } } }, required: ['id', 'text'], additionalProperties: false } } }, required: ['questions'], additionalProperties: false }),
    execute: (id, params, signal) => options.askUser!(id, params, signal),
  })
  if (!readOnly) return tools
  const readOnlyNames = new Set(['ask_user', 'read_file', 'read_image', 'list_files', 'find_files', 'search_files', 'todo_read',
    ...(options.planMode === true ? [] : ['read_output', 'job_output', 'job_list', 'job_kill'])])
  const visible = tools.filter((tool) => readOnlyNames.has(tool.name))
  if (options.planMode === true) visible.push({
    name: 'exit_plan_mode',
    label: 'Submit Plan',
    description: 'Submit the complete Markdown plan for user review; it must start with a level-one heading. Plan mode does not permit modifying files or running commands. The session stays in plan mode after submission until the user exits.',
    promptSnippet: 'exit_plan_mode(plan) - submit the proposed plan for user review',
    parameters: schema({
      type: 'object',
      properties: { plan: { type: 'string', minLength: 1, maxLength: 65536, description: 'Complete Markdown plan starting with a level-one heading: # Plan title' } },
      required: ['plan'],
      additionalProperties: false,
    }),
    async execute(_toolCallId: string, params: unknown) {
      const plan = (params as Record<string, unknown>)['plan']
      if (typeof plan !== 'string' || plan.trim() === '' || plan.length > 65_536) throw new Error('plan must contain 1 to 65536 characters')
      if (!/^#\s+(\S[^\r\n]*)/u.test(plan.trim())) throw new Error('plan must start with a level-one Markdown heading (# Title)')
      return textResult('Plan submitted for review.', { plan })
    },
  })
  return visible
}
