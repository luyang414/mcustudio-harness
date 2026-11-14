/** Coding 会话的文件、搜索、编辑与项目命令工具；全部在 Host 侧执行。 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  ApprovalLedger,
  type HostToolResult,
  type ToolDefinition,
} from '@agent-desktop/runtime-pi'
import { CommandAbortedError, CommandExecutor, DEFAULT_COMMAND_TIMEOUT_MS, MAX_COMMAND_TIMEOUT_MS, validateCommandTimeout, type CommandPolicy, type CommandOutput, type CommandOutputListener, type SandboxEnforcement } from '@agent-desktop/sandbox'
import type { CommandOutputStore } from './output-store.js'
import { protectedWorkspaceName, workspacePath as pathInside } from './workspace-path.js'
import { searchWorkspace } from './workspace-search.js'

export interface CodingToolsOptions {
  askUser?: (toolCallId: string, params: unknown, signal?: AbortSignal) => ReturnType<ToolDefinition['execute']>
  workspaceRoot: string
  ledger: ApprovalLedger
  /** 项目命令白名单；空数组默认使用常见构建/测试工具。 */
  commandAllowlist?: readonly string[]
  trustedPath?: string
  /** 命令超时与输出上限；默认值与现有执行器一致。 */
  timeoutMs?: number
  outputCapBytes?: number
  /** 只读模式只注册读取/搜索工具，不注册写、移动、删除或命令。 */
  mode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  /** 计划模式隐藏全部写入/执行工具，仅保留只读工具与计划提交。 */
  planMode?: boolean
  /** 文件改动回调：用于 UI 的 changedFiles 与后续撤回。 */
  onFileChanged?: (path: string) => void
  /** 首次改动前的快照；null 表示新建文件，directory 表示原空目录。 */
  onFileBeforeChange?: (path: string, before: Buffer | null | 'directory') => void
  /** 已批准命令的冻结可执行文件路径；执行端必须使用该路径。 */
  ticketFor?: (toolCallId: string) => string | undefined
  /** 执行器真实隔离能力变化时回传，供 UI 显示而非猜测。 */
  onEnforcement?: (enforcement: SandboxEnforcement) => void
  /** 保存执行器保留的输出；超出执行器上限的部分无法取回。 */
  outputs?: CommandOutputStore
}

const READ_OUTPUT_LIMIT = 1024 * 1024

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

const READ_LIMIT_BYTES = 512 * 1024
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

function lineWindow(text: string, offset: number | undefined, limit: number | undefined): { text: string; truncated: boolean } {
  const lines = text.split('\n')
  const start = Math.max(0, (offset ?? 1) - 1)
  const end = limit === undefined ? lines.length : Math.min(lines.length, start + Math.max(1, limit))
  return { text: lines.slice(start, end).join('\n'), truncated: end < lines.length }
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
): Promise<Awaited<ReturnType<CommandExecutor['run']>>> {
  if (process.platform === 'win32') {
    const resolved = executor.resolveExecutable(command)
    if (resolved !== undefined && !/\.(?:exe|com)$/i.test(resolved)) {
      // 固定包装器绝对路径，避免 cmd.exe 在当前目录命中同名 pnpm.cmd。
      const wrapper = existsSync(`${resolved}.cmd`) ? `${resolved}.cmd` : resolved
      const line = [quoteWindowsArgument(wrapper), ...args.map(quoteWindowsArgument)].join(' ')
      return executor.run('cmd.exe', ['/d', '/s', '/c', line], signal, {
        mode,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(executable === undefined ? {} : { executable }),
        ...(cwd === undefined ? {} : { cwd }),
        ...(onOutput === undefined ? {} : { onOutput }),
      })
    }
  }
  return executor.run(command, args, signal, {
    mode,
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
      description: '读取工作区内文件的内容；支持 offset/limit 按行读取。',
      promptSnippet: 'read_file(path, offset?, limit?) - read a workspace file',
      parameters: schema({
        type: 'object',
        properties: {
          path: { type: 'string' },
          offset: { type: 'number' },
          limit: { type: 'number' },
        },
        required: ['path'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown) {
        const p = params as Record<string, unknown>
        const absolute = pathInside(root, String(p['path'] ?? ''))
        const content = readFileSync(absolute, 'utf8')
        if (Buffer.byteLength(content, 'utf8') > READ_LIMIT_BYTES) {
          throw new Error(`file too large to read (${Buffer.byteLength(content, 'utf8')} bytes)`)
        }
        const window = lineWindow(
          content,
          typeof p['offset'] === 'number' ? p['offset'] : undefined,
          typeof p['limit'] === 'number' ? p['limit'] : undefined,
        )
        return textResult(window.text, { path: displayPath(root, absolute), truncated: window.truncated })
      },
    },
    {
      name: 'list_files',
      label: 'List Files',
      description: '列出工作区内目录的文件与子目录。',
      promptSnippet: 'list_files(path?) - list workspace files',
      parameters: schema({
        type: 'object',
        properties: { path: { type: 'string' } },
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
        return textResult(entries.join('\n'), { path: displayPath(root, absolute), count: entries.length, truncated: visible.length > LIST_LIMIT })
      },
    },
    {
      name: 'search_files',
      label: 'Search Files',
      description: '在工作区内按正则搜索文件内容，返回路径、行号和匹配行。',
      promptSnippet: 'search_files(pattern, path?) - search text in workspace files',
      parameters: schema({
        type: 'object',
        properties: { pattern: { type: 'string' }, path: { type: 'string' } },
        required: ['pattern'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown, signal: AbortSignal | undefined) {
        const p = params as Record<string, unknown>
        const result = await searchWorkspace(root, String(p['pattern'] ?? ''),
          typeof p['path'] === 'string' && p['path'] !== '' ? p['path'] : '.', signal)
        const status = result.truncated
          ? `[Search incomplete; skipped files: ${result.skippedFiles}. Narrow the path or pattern; zero matches cannot prove absence.]`
          : result.matches.length === 0 ? 'No matches found in the searchable files.' : ''
        return textResult([...result.matches, ...(status === '' ? [] : [status])].join('\n'),
          { matches: result.matches.length, truncated: result.truncated, skippedFiles: result.skippedFiles })
      },
    },
    {
      name: 'write_file',
      label: 'Write File',
      description: '创建或覆盖工作区内的文件；写入使用临时文件 + rename。',
      promptSnippet: 'write_file(path, content) - create or replace a workspace file',
      parameters: schema({
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown) {
        const p = params as Record<string, unknown>
        const absolute = pathInside(root, String(p['path'] ?? ''))
        const content = String(p['content'] ?? '')
        const before = existsSync(absolute) ? readFileSync(absolute) : null
        options.onFileBeforeChange?.(displayPath(root, absolute), before)
        atomicWrite(absolute, content)
        options.onFileChanged?.(displayPath(root, absolute))
        return textResult(`wrote ${displayPath(root, absolute)} (${Buffer.byteLength(content, 'utf8')} bytes)`, {
          path: displayPath(root, absolute),
          bytes: Buffer.byteLength(content, 'utf8'),
          ...fileDiffDetails(displayPath(root, absolute), before, content),
        })
      },
    },
    {
      name: 'edit_file',
      label: 'Edit File',
      description: '用精确文本替换修改工作区文件；oldText 必须在原文件中唯一匹配。',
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
      async execute(_toolCallId: string, params: unknown) {
        const p = params as Record<string, unknown>
        const absolute = pathInside(root, String(p['path'] ?? ''))
        const beforeBuffer = readFileSync(absolute)
        options.onFileBeforeChange?.(displayPath(root, absolute), beforeBuffer)
        const before = beforeBuffer.toString('utf8')
        const edits = Array.isArray(p['edits'])
          ? p['edits'].map((entry) => {
              const record = entry as Record<string, unknown>
              return { oldText: String(record['oldText'] ?? ''), newText: String(record['newText'] ?? '') }
            })
          : []
        if (edits.length === 0) throw new Error('edit_file requires at least one edit')
        const after = applyEdits(before, edits)
        atomicWrite(absolute, after)
        options.onFileChanged?.(displayPath(root, absolute))
        return textResult(`edited ${displayPath(root, absolute)}`, {
          path: displayPath(root, absolute),
          diff: simpleDiff(root, absolute, before, after),
          ...fileDiffDetails(displayPath(root, absolute), beforeBuffer, after),
        })
      },
    },
    {
      name: 'move_file',
      label: 'Move File',
      description: '在工作区内移动或重命名文件。',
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
        options.onFileBeforeChange?.(displayPath(root, from), readFileSync(from))
        options.onFileBeforeChange?.(
          displayPath(root, to),
          existsSync(to) ? readFileSync(to) : null,
        )
        mkdirSync(dirname(to), { recursive: true })
        renameSync(from, to)
        options.onFileChanged?.(displayPath(root, from))
        options.onFileChanged?.(displayPath(root, to))
        return textResult(`moved ${displayPath(root, from)} -> ${displayPath(root, to)}`, {
          from: displayPath(root, from),
          to: displayPath(root, to),
        })
      },
    },
    {
      name: 'delete_file',
      label: 'Delete File',
      description: '删除工作区内的文件或空目录。',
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
          options.onFileBeforeChange?.(displayPath(root, absolute), 'directory')
          rmdirSync(absolute)
        } else {
          options.onFileBeforeChange?.(displayPath(root, absolute), readFileSync(absolute))
          rmSync(absolute)
        }
        options.onFileChanged?.(displayPath(root, absolute))
        return textResult(`deleted ${displayPath(root, absolute)}`, { path: displayPath(root, absolute) })
      },
    },
    {
      name: 'exec_command',
      label: 'Exec Command',
      description: options.mode === 'danger-full-access'
        ? '执行项目构建、测试或检查命令；用户已启用完全权限，命令直接以当前用户权限执行，无 OS 文件隔离。'
        : '执行项目构建、测试或检查命令；每次执行需确认。默认 workspace-write；Windows ACL 下 piped 子进程可能 EPERM，需要兼容权限时显式申请 sandboxMode=danger-full-access 并说明 justification；本次以当前用户权限执行，无 OS 文件隔离，绝不自动重试。',
      promptSnippet: options.mode === 'danger-full-access'
        ? 'exec_command(command, args?, cwd?, timeoutMs?, sandboxMode?, justification?) - command is an executable, args is an array; full access is enabled'
        : 'exec_command(command, args?, cwd?, timeoutMs?, sandboxMode?, justification?) - command is an executable, args is an array; confirm each command',
      parameters: schema({
        type: 'object',
        properties: {
          command: { type: 'string' },
          args: { type: 'array', items: { type: 'string' } },
          cwd: { type: 'string' },
          timeoutMs: { type: 'integer', minimum: 1, maximum: MAX_COMMAND_TIMEOUT_MS, default: DEFAULT_COMMAND_TIMEOUT_MS, description: 'Per-call time limit in milliseconds; default 30000, maximum 600000. Cancellation still stops the process.' },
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
              ? 'danger-full-access: 用户已启用完全权限，无 OS 隔离' : 'danger-full-access: 单次批准，无 OS 隔离'] })
            return 'approved'
          },
        }) : commandExecutor()
        if (access.sandboxMode === 'workspace-write') options.onEnforcement?.(activeExecutor.enforcement())
        const command = String(p['command'] ?? '')
        const args = Array.isArray(p['args']) ? p['args'].map(String) : []
        const cwd = typeof p['cwd'] === 'string' && p['cwd'] !== '' ? pathInside(root, p['cwd']) : undefined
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
          options.outputs?.put({ toolCallId, command: [command, ...args].join(' '), ...progress, exitCode: null })
          return { ...textResult(JSON.stringify({ ...progress, exitCode: null, aborted: true, hint: '命令已停止' }), { ...progress, exitCode: null, cwd: cwd ?? root, timedOut: false, aborted: true, enforcement: activeExecutor.enforcement() }), isError: true }
        } finally {
          if (updateTimer !== undefined) clearTimeout(updateTimer)
          options.onEnforcement?.(activeExecutor.enforcement())
          if (access.sandboxMode === 'danger-full-access') activeExecutor.dispose()
        }
        const enforcement: SandboxEnforcement = activeExecutor.enforcement()
        options.outputs?.put({
          toolCallId,
          command: [command, ...args].join(' '),
          stdout: result.stdout,
          stderr: result.stderr,
          exitCode: result.exitCode,
          truncated: result.truncated,
        })
        return textResult(
          JSON.stringify({
            exitCode: result.exitCode,
            stdout: result.stdout,
            stderr: result.stderr,
            timedOut: result.timedOut,
            truncated: result.truncated,
            enforcement,
            ...(result.truncated ? { hint: `输出已截断；超出执行器上限的内容未保留，无法恢复。${options.outputs === undefined ? '' : `用 read_output({"toolCallId":"${toolCallId}"}) 读取已保留的输出。`}` } : {}),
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
      description: '按 toolCallId 读取本次会话中命令已保留的输出；超出执行器上限的内容无法恢复。',
      promptSnippet: 'read_output(toolCallId) - retrieve retained command output; executor overflow cannot be recovered',
      parameters: schema({
        type: 'object',
        properties: { toolCallId: { type: 'string' } },
        required: ['toolCallId'],
        additionalProperties: false,
      }),
      async execute(_toolCallId: string, params: unknown) {
        const p = params as Record<string, unknown>
        const id = String(p['toolCallId'] ?? '')
        const entry = options.outputs?.get(id)
        if (entry === undefined) throw new Error(`no stored output for toolCallId: ${id}`)
        const warning = entry.truncated ? '[输出已截断；超出执行器上限的内容未保留，无法恢复]\n' : ''
        const text = `${warning}command: ${entry.command}\nexitCode: ${entry.exitCode}\n--- stdout ---\n${entry.stdout}\n--- stderr ---\n${entry.stderr}`
        return textResult(text.slice(0, READ_OUTPUT_LIMIT), {
          toolCallId: id,
          exitCode: entry.exitCode,
          truncated: entry.truncated || text.length > READ_OUTPUT_LIMIT,
        })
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
  const readOnlyNames = new Set(['ask_user', 'read_file', 'list_files', 'search_files', ...(options.planMode === true ? [] : ['read_output'])])
  const visible = tools.filter((tool) => readOnlyNames.has(tool.name))
  if (options.planMode === true) visible.push({
    name: 'exit_plan_mode',
    label: 'Submit Plan',
    description: '提交完整 Markdown 计划供用户查看，必须以 # 标题 开头。计划模式下不得修改文件或执行命令。提交后仍保持计划模式，由用户退出。',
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
