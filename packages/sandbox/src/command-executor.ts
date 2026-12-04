import { spawn, type ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import type { CommandOutputListener } from './command-output.js'
import { existsSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { resolveExecutable } from './executable.js'
import { runAsCurrentUser } from './win32/current-user.js'
import { AclUnavailableError, AclSandbox, detectAclCapability, type AclCapability, type AclEnforcement, type AclMode, type AclRunResult, type IntegrityLevel } from './win32/index.js'

/** 三模式逐调用传策略：只读 / 工作区写 / 完全放开（需显式批准）。 */
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'

/**
 * 实际生效的隔离级别：
 * - `acl`：受限令牌 + 能力 SID + Low 完整性 + kill-on-close Job；
 * - `acl-partial`：DACL + 受限令牌，Low 标签因目录所有权/特权不可用（已显式降级）；
 * - `degraded`：ACL 能力不可用，退到策略层（白名单 + 路径边界 + 提案协议）；
 * - `unrestricted`：danger-full-access，无 OS 隔离；
 * - `denied`：策略不允许降级，ACL 不可用时拒绝执行。
 */
export type EnforcementLevel = 'acl' | 'acl-partial' | 'degraded' | 'unrestricted' | 'denied'

export interface SandboxEnforcement {
  mode: SandboxMode
  level: EnforcementLevel
  reasons: string[]
}

/** 一次性升权批准：每次 danger-full-access 调用都必须重新请求，不可缓存。 */
export interface DangerApprovalRequest {
  command: string
  args: readonly string[]
  /** 审批时冻结的可信绝对路径；执行端必须消费同一路径。 */
  executable: string
  mode: 'danger-full-access'
}

export type DangerApprovalDecision = 'approved' | 'denied' | 'timeout'

export interface DangerApproval {
  authorize(request: DangerApprovalRequest, signal?: AbortSignal): Promise<DangerApprovalDecision> | DangerApprovalDecision
}

export interface CommandPolicy {
  allowlist: readonly string[]
  timeoutMs?: number
  outputCapBytes?: number
  /** 默认 workspace-write。 */
  mode?: SandboxMode
  /** ACL 不可用时是否允许退到策略层；默认 true，但状态始终标记 degraded。 */
  allowDegraded?: boolean
  /** danger-full-access 必须显式开启，并提供一次性批准通道。 */
  allowUnrestricted?: boolean
  /** Coding 显式无隔离执行可使用任意可信可执行入口和参数；仍须 danger 一次性授权。兼容 task 默认保留策略预检。 */
  allowUnrestrictedCommands?: boolean
  /** 每次 danger 调用都重新请求；缺失时 danger 模式一律拒绝。 */
  dangerApproval?: DangerApproval
  /** Low 标签策略；默认 auto：先试 low，目录不允许时显式降级为 DACL-only。 */
  integrity?: IntegrityLevel | 'auto'
  /** 可信 PATH 快照；默认取构造时的 process.env.PATH。 */
  trustedPath?: string
  /** 只读根目录：允许作为 exec_command 参数传入的、工作区外的绝对路径。 */
  readOnlyRoots?: readonly string[]
  /** 测试注入点：覆盖能力探测结果。 */
  capability?: AclCapability
  /** Windows 包装器（cmd.exe）参数允许 `/d`、`/c` 等根路径形式；仅对显式 cmd.exe 生效。 */
  allowWrapperArgs?: boolean
  /** 测试注入点；不传时用真实 AclSandbox。 */
  aclFactory?: (options: {
    workspaceRoot: string
    mode: AclMode
    integrity: IntegrityLevel | 'auto'
    timeoutMs: number
    outputCapBytes: number
  }) => AclRunner
}

export interface CommandResult {
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  truncated: boolean
}

/** CommandExecutor 需要的 ACL 后端最小面。 */
export interface AclRunner {
  readonly enforcement: AclEnforcement
  run(command: string, args: readonly string[], options: { timeoutMs: number; outputCapBytes: number; signal?: AbortSignal; executable?: string; cwd?: string; onOutput?: CommandOutputListener }): Promise<AclRunResult>
  dispose(): void
}

const FORBIDDEN_FLAGS = ['-e', '--eval', '-p', '--print']
const METACHARS = /[;&|<>`$]/
const SHELL_COMMANDS = new Set([
  'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe',
  'bash', 'bash.exe', 'sh', 'sh.exe', 'zsh', 'zsh.exe',
])

export const DEFAULT_COMMAND_TIMEOUT_MS = 30_000
export const MAX_COMMAND_TIMEOUT_MS = 600_000
/** Background jobs use a long safety deadline; explicit job_kill remains the normal stop path. */
export const BACKGROUND_COMMAND_TIMEOUT_MS = 24 * 60 * 60 * 1000

export function validateCommandTimeout(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > MAX_COMMAND_TIMEOUT_MS) {
    throw new Error(`timeoutMs must be an integer between 1 and ${MAX_COMMAND_TIMEOUT_MS}`)
  }
  return value
}

export class CommandDeniedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CommandDeniedError'
  }
}

/** 取消必须真正杀掉子进程，而不是执行完再报告 ABORTED。 */
export class CommandAbortedError extends Error {
  constructor(readonly phase: 'ABORTED' | 'ABORTED_BEFORE_DISPATCH') {
    super(phase)
    this.name = 'CommandAbortedError'
  }
}

/** Policy-only mode has no Job object: use taskkill /T on Windows so grandchildren die too. */
function killPolicyTree(child: ChildProcess): Promise<void> {
  if (process.platform !== 'win32') {
    try { process.kill(-child.pid!, 'SIGKILL') } catch { child.kill('SIGKILL') }
    return Promise.resolve()
  }
  if (child.pid === undefined) {
    child.kill('SIGKILL')
    return Promise.resolve()
  }
  return new Promise(resolve => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
    let killer: ChildProcess
    try {
      killer = spawn(taskkill, ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    } catch {
      child.kill('SIGKILL')
      finish()
      return
    }
    killer.on('error', () => {
      try { child.kill('SIGKILL') } catch { /* already gone */ }
      finish()
    })
    killer.on('close', code => {
      if (code !== 0) {
        try { child.kill('SIGKILL') } catch { /* already gone */ }
      }
      finish()
    })
    // A hung taskkill must not leave the command promise pending forever.
    setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* already gone */ }
      finish()
    }, 3000).unref()
  })
}

function defaultAclFactory(options: {
  workspaceRoot: string
  mode: AclMode
  integrity: IntegrityLevel | 'auto'
  timeoutMs: number
  outputCapBytes: number
}): AclRunner {
  return AclSandbox.create(options)
}

/**
 * 命令执行端：ACL 受限令牌（S2a）+ 命令白名单/路径边界/内联求值拦截（S1 策略层）。
 *
 * 三模式逐调用生效；ACL 能力不可用时按策略降级为策略层，`enforcement()` 如实返回
 * `degraded`/`denied`，绝不静默假装有 OS 隔离。`danger-full-access` 需显式开启。
 */
export class CommandExecutor {
  private readonly root: string
  private readonly allowlist: ReadonlySet<string>
  private readonly timeoutMs: number
  private readonly outputCapBytes: number
  private readonly defaultMode: SandboxMode
  private readonly allowDegraded: boolean
  private readonly allowUnrestricted: boolean
  private readonly allowUnrestrictedCommands: boolean
  private readonly dangerApproval: DangerApproval | undefined
  private readonly allowWrapperArgs: boolean
  private readonly integrity: IntegrityLevel | 'auto'
  private readonly aclFactory: NonNullable<CommandPolicy['aclFactory']>
  private readonly capability: AclCapability
  /** 构造时快照的可信 PATH；执行/审批都用它解析，避免 cwd/PATH 劫持。 */
  private readonly trustedPath: string
  private readonly readOnlyRoots: readonly string[]
  private readonly runners = new Map<AclMode, AclRunner>()
  private status: SandboxEnforcement

  constructor(
    workspaceRoot: string,
    policy: CommandPolicy,
  ) {
    this.root = resolve(workspaceRoot)
    this.allowlist = new Set(policy.allowlist)
    this.timeoutMs = policy.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS
    this.outputCapBytes = policy.outputCapBytes ?? 64 * 1024
    if (this.allowlist.size === 0) throw new Error('allowlist must not be empty')
    this.defaultMode = policy.mode ?? 'workspace-write'
    this.allowDegraded = policy.allowDegraded ?? true
    this.allowUnrestricted = policy.allowUnrestricted ?? false
    this.allowUnrestrictedCommands = policy.allowUnrestrictedCommands === true
    this.dangerApproval = policy.dangerApproval
    this.allowWrapperArgs = policy.allowWrapperArgs === true
    this.integrity = policy.integrity ?? 'auto'
    this.aclFactory = policy.aclFactory ?? defaultAclFactory
    this.capability = policy.capability ?? detectAclCapability()
    this.trustedPath = policy.trustedPath ?? process.env.PATH ?? ''
    this.readOnlyRoots = (policy.readOnlyRoots ?? []).map(root => resolve(root))
    if (this.defaultMode === 'danger-full-access' && (!this.allowUnrestricted || this.dangerApproval === undefined)) {
      throw new Error('danger-full-access requires allowUnrestricted: true and a dangerApproval channel')
    }
    this.status = this.initialStatus(this.defaultMode)
  }

  private initialStatus(mode: SandboxMode): SandboxEnforcement {
    if (mode === 'danger-full-access') {
      return { mode, level: 'unrestricted', reasons: ['danger-full-access: 无 OS 隔离，需一次性批准'] }
    }
    if (this.capability.available) return { mode, level: 'acl', reasons: [] }
    const reason = this.capability.reason ?? 'acl unavailable'
    return { mode, level: this.allowDegraded ? 'degraded' : 'denied', reasons: [reason] }
  }

  /** 执行前预检：只做策略校验，不产生副作用；用于“先校验再持久化 intent”。 */
  assertAllowed(command: string, args: readonly string[] = []): void {
    this.validate(command, args)
  }

  /** 用构造时 PATH 快照把命令解析为绝对路径；审批与执行共用同一结果。 */
  resolveExecutable(command: string): string | undefined {
    return resolveExecutable(command, this.trustedPath)
  }

  /** 当前实际隔离状态；UI 与日志必须据此标注降级。 */
  enforcement(): SandboxEnforcement {
    return { ...this.status, reasons: [...this.status.reasons] }
  }

  private validate(command: string, args: readonly string[]): void {
    if (!this.allowlist.has(command)) throw new CommandDeniedError(`command not in allowlist: ${command}`)
    const wrapperCommand = this.allowWrapperArgs && command.toLowerCase() === 'cmd.exe'
    const shellCommand = SHELL_COMMANDS.has(command.toLowerCase())
    for (const arg of args) {
      if (arg.includes('..')) throw new CommandDeniedError(`path traversal rejected: ${arg}`)
      if ((wrapperCommand || shellCommand) && METACHARS.test(arg)) throw new CommandDeniedError(`shell metacharacter rejected: ${arg}`)
      if (FORBIDDEN_FLAGS.includes(arg)) throw new CommandDeniedError(`inline eval rejected: ${arg}`)
      if (!wrapperCommand && isAbsolute(arg)) {
        const resolved = resolve(arg)
        const rel = relative(this.root, resolved)
        const insideWorkspace = rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
        const insideReadOnly = this.readOnlyRoots.some(root => {
          const child = relative(root, resolved)
          return child === '' || (!child.startsWith('..') && !isAbsolute(child))
        })
        if (!insideWorkspace && !insideReadOnly) throw new CommandDeniedError(`path outside workspace: ${arg}`)
      }
    }
  }

  private runnerFor(mode: AclMode): AclRunner {
    const existing = this.runners.get(mode)
    if (existing !== undefined) return existing
    const runner = this.aclFactory({
      workspaceRoot: this.root,
      mode,
      integrity: this.integrity,
      timeoutMs: this.timeoutMs,
      outputCapBytes: this.outputCapBytes,
    })
    this.runners.set(mode, runner)
    return runner
  }

  private markFrom(runner: AclRunner): void {
    const enforcement = runner.enforcement
    this.status = {
      mode: enforcement.mode,
      level: enforcement.level,
      reasons: [...enforcement.reasons],
    }
  }

  /** read-only 无法在策略层实现只读：ACL 不可用时必须拒绝，不能降级放行写。 */
  private denyReadOnly(reason: string): never {
    this.status = {
      mode: 'read-only',
      level: 'denied',
      reasons: [reason, 'read-only cannot be enforced without ACL'],
    }
    throw new CommandDeniedError(`read-only mode requires ACL enforcement: ${reason}`)
  }

  async run(
    command: string,
    args: readonly string[] = [],
    signal?: AbortSignal,
    options: { mode?: SandboxMode; executable?: string; cwd?: string; onOutput?: CommandOutputListener; timeoutMs?: number; background?: boolean } = {},
  ): Promise<CommandResult> {
    const timeoutMs = options.background === true
      ? BACKGROUND_COMMAND_TIMEOUT_MS
      : options.timeoutMs === undefined ? this.timeoutMs : validateCommandTimeout(options.timeoutMs)
    const mode = options.mode ?? this.defaultMode
    if (mode !== 'danger-full-access' || !this.allowUnrestrictedCommands) this.validate(command, args)
    if (options.cwd !== undefined) {
      const cwd = resolve(options.cwd)
      const rel = relative(this.root, cwd)
      if (rel.startsWith('..') || isAbsolute(rel)) {
        throw new CommandDeniedError(`cwd outside workspace: ${options.cwd}`)
      }
    }
    if (signal?.aborted) throw new CommandAbortedError('ABORTED_BEFORE_DISPATCH')
    // 审批票据可冻结绝对路径：传入时不再重新解析，避免审批后 PATH/cwd 变化改变执行目标。
    const executable = options.executable ?? this.resolveExecutable(command)
    if (executable === undefined) {
      throw new CommandDeniedError(`command not found in trusted PATH: ${command}`)
    }
    if (options.executable !== undefined && (!isAbsolute(executable) || !existsSync(executable))) {
      throw new CommandDeniedError(`approved executable is not an existing absolute path: ${executable}`)
    }

    if (mode === 'danger-full-access') {
      if (!this.allowUnrestricted || this.dangerApproval === undefined) {
        throw new CommandDeniedError('danger-full-access is not enabled')
      }
      let decision: DangerApprovalDecision
      try {
        decision = await this.dangerApproval.authorize({ command, args, executable, mode }, signal)
      } catch {
        decision = 'denied'
      }
      if (decision !== 'approved') {
        this.status = { mode, level: 'denied', reasons: [`danger-full-access approval ${decision}`] }
        throw new CommandDeniedError(`danger-full-access approval ${decision}`)
      }
      if (signal?.aborted) throw new CommandAbortedError('ABORTED_BEFORE_DISPATCH')
      this.status = { mode, level: 'unrestricted', reasons: ['danger-full-access: 本次调用已授权，无 OS 隔离'] }
      if (process.platform === 'win32') {
        const result = await runAsCurrentUser(command, args, executable, {
          cwd: options.cwd ?? this.root,
          trustedPath: this.trustedPath,
          timeoutMs,
          outputCapBytes: this.outputCapBytes,
          ...(signal === undefined ? {} : { signal }),
          ...(options.onOutput === undefined ? {} : { onOutput: options.onOutput }),
        })
        if (result.aborted) throw new CommandAbortedError('ABORTED')
        return { ...result, exitCode: result.timedOut ? null : result.exitCode }
      }
      return this.runPolicyOnly(command, args, signal, executable, options.cwd, options.onOutput, timeoutMs)
    }

    if (!this.capability.available) {
      const reason = this.capability.reason ?? 'acl unavailable'
      if (mode === 'read-only') this.denyReadOnly(reason)
      if (!this.allowDegraded) {
        this.status = { mode, level: 'denied', reasons: [reason] }
        throw new CommandDeniedError(`sandbox unavailable: ${reason}`)
      }
      this.status = { mode, level: 'degraded', reasons: [reason] }
      return this.runPolicyOnly(command, args, signal, executable, options.cwd, options.onOutput, timeoutMs)
    }

    let runner: AclRunner
    try {
      runner = this.runnerFor(mode)
    } catch (error) {
      const reason = error instanceof AclUnavailableError ? error.message : (error instanceof Error ? error.message : String(error))
      if (mode === 'read-only') this.denyReadOnly(reason)
      if (!this.allowDegraded) {
        this.status = { mode, level: 'denied', reasons: [reason] }
        throw new CommandDeniedError(`sandbox unavailable: ${reason}`)
      }
      this.status = { mode, level: 'degraded', reasons: [reason] }
      return this.runPolicyOnly(command, args, signal, executable, options.cwd, options.onOutput, timeoutMs)
    }
    this.markFrom(runner)
    let result: AclRunResult
    try {
      result = await runner.run(command, args, {
        timeoutMs,
        outputCapBytes: this.outputCapBytes,
        executable,
        ...signal === undefined ? {} : { signal },
        ...options.cwd === undefined ? {} : { cwd: options.cwd },
        ...options.onOutput === undefined ? {} : { onOutput: options.onOutput },
      })
    } catch (error) {
      // 运行期能力失效（例如权限被回收）：按策略降级或拒绝，不伪装成功。
      if (error instanceof AclUnavailableError) {
        if (mode === 'read-only') this.denyReadOnly(error.message)
        if (this.allowDegraded) {
          this.status = { mode, level: 'degraded', reasons: [error.message] }
          return this.runPolicyOnly(command, args, signal, executable, options.cwd, options.onOutput, timeoutMs)
        }
        this.status = { mode, level: 'denied', reasons: [error.message] }
      }
      throw error
    }
    if (result.aborted) throw new CommandAbortedError('ABORTED')
    return {
      exitCode: result.timedOut ? null : result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
      timedOut: result.timedOut,
      truncated: result.truncated,
    }
  }

  /** S1 策略层执行：白名单 + 路径边界 + 最小环境；没有 OS 级隔离。 */
  private runPolicyOnly(
    command: string,
    args: readonly string[],
    signal: AbortSignal | undefined,
    executable: string,
    cwd?: string,
    onOutput?: CommandOutputListener,
    timeoutMs = this.timeoutMs,
  ): Promise<CommandResult> {
    return new Promise((done, fail) => {
      const child = spawn(executable, [...args], {
        cwd: cwd ?? this.root,
        shell: false,
        // POSIX policy fallback gets its own process group for tree cancellation.
        detached: process.platform !== 'win32',
        env: {
          // 用构造时的 PATH 快照；跨平台只注入运行所需的最小变量。
          PATH: this.trustedPath,
          ...(process.platform === 'win32'
            ? {
                SystemRoot: process.env.SystemRoot ?? '',
                // 工具链按用户级安装解析：Python user site、Keil 默认路径、pyOCD 等。
                // 只传路径，不传凭据。
                ...(process.env.APPDATA ? { APPDATA: process.env.APPDATA } : {}),
                ...(process.env.LOCALAPPDATA ? { LOCALAPPDATA: process.env.LOCALAPPDATA } : {}),
                ...(process.env.USERPROFILE ? { USERPROFILE: process.env.USERPROFILE } : {}),
              }
            : { HOME: process.env.HOME ?? this.root }),
          TEMP: this.root,
          TMP: this.root,
          // Python 在 Windows 管道中默认采用本机代码页；与输出端 UTF-8 解码保持一致。
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      let truncated = false
      const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') }
      const collect = (chunk: Buffer, target: 'stdout' | 'stderr') => {
        if (finished) return
        const text = decoders[target].write(chunk)
        if (target === 'stdout') {
          const remaining = this.outputCapBytes - stdout.length
          if (remaining <= 0) {
            if (!truncated && !signal?.aborted) onOutput?.({ stdout, stderr, truncated: true })
            truncated = true
            return
          }
          if (text.length > remaining) truncated = true
          stdout += text.slice(0, remaining)
        } else {
          const remaining = this.outputCapBytes - stderr.length
          if (remaining > 0) stderr += text.slice(0, remaining)
          if (text.length > Math.max(0, remaining)) truncated = true
        }
        if (!signal?.aborted) onOutput?.({ stdout, stderr, truncated })
      }
      child.stdout.on('data', (chunk: Buffer) => collect(chunk, 'stdout'))
      child.stderr.on('data', (chunk: Buffer) => collect(chunk, 'stderr'))
      let finished = false
      let termination: 'timeout' | 'abort' | undefined
      let terminationTimer: ReturnType<typeof setTimeout> | undefined
      const flushDecoders = (): void => {
        stdout += decoders.stdout.end().slice(0, Math.max(0, this.outputCapBytes - stdout.length))
        stderr += decoders.stderr.end().slice(0, Math.max(0, this.outputCapBytes - stderr.length))
        onOutput?.({ stdout, stderr, truncated })
      }
      const settleTermination = (): void => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        if (terminationTimer !== undefined) clearTimeout(terminationTimer)
        signal?.removeEventListener('abort', onAbort)
        flushDecoders()
        if (termination === 'abort') fail(new CommandAbortedError('ABORTED'))
        else done({ exitCode: null, stdout, stderr, timedOut: true, truncated })
      }
      const terminate = (kind: 'timeout' | 'abort'): void => {
        if (finished || termination !== undefined) return
        termination = kind
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        void killPolicyTree(child).then(() => {
          if (finished) return
          // Do not let a broken taskkill leave the command promise pending forever.
          terminationTimer = setTimeout(settleTermination, 3000)
        })
      }
      let timer: ReturnType<typeof setTimeout>
      function onAbort(): void { terminate('abort') }
      timer = setTimeout(() => terminate('timeout'), timeoutMs)
      if (signal) {
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
      child.on('error', (error) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        if (terminationTimer !== undefined) clearTimeout(terminationTimer)
        signal?.removeEventListener('abort', onAbort)
        fail(error)
      })
      child.on('close', (code) => {
        if (finished) return
        if (termination !== undefined) {
          settleTermination()
          return
        }
        finished = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        flushDecoders()
        done({ exitCode: code, stdout, stderr, timedOut: false, truncated })
      })
    })
  }

  /** 释放 ACL 后端（测试与桌面端退出时调用）；之后再 run 会重新创建。 */
  dispose(): void {
    for (const runner of this.runners.values()) runner.dispose()
    this.runners.clear()
  }
}
