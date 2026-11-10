import { spawn } from 'node:child_process'
import { isAbsolute, relative, resolve } from 'node:path'

export interface CommandPolicy {
  allowlist: readonly string[]
  timeoutMs?: number
  outputCapBytes?: number
}

export interface CommandResult {
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  truncated: boolean
}

const FORBIDDEN_FLAGS = ['-e', '--eval', '-p', '--print']
const METACHARS = /[;&|<>`$]/

export class CommandDeniedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CommandDeniedError'
  }
}

/**
 * S1 最小受限执行器：命令白名单 + 路径边界 + 禁止内联求值 + 超时 + 输出上限。
 * 注意：这是策略层，不是操作系统沙箱；真正的隔离依赖 S2a（ACL）。
 */
export class CommandExecutor {
  private readonly root: string
  private readonly allowlist: ReadonlySet<string>
  private readonly timeoutMs: number
  private readonly outputCapBytes: number

  constructor(
    workspaceRoot: string,
    policy: CommandPolicy,
  ) {
    this.root = resolve(workspaceRoot)
    this.allowlist = new Set(policy.allowlist)
    this.timeoutMs = policy.timeoutMs ?? 30_000
    this.outputCapBytes = policy.outputCapBytes ?? 64 * 1024
    if (this.allowlist.size === 0) throw new Error('allowlist must not be empty')
  }

  private validate(command: string, args: readonly string[]): void {
    if (!this.allowlist.has(command)) throw new CommandDeniedError(`command not in allowlist: ${command}`)
    for (const arg of args) {
      if (arg.includes('..')) throw new CommandDeniedError(`path traversal rejected: ${arg}`)
      if (METACHARS.test(arg)) throw new CommandDeniedError(`shell metacharacter rejected: ${arg}`)
      if (FORBIDDEN_FLAGS.includes(arg)) throw new CommandDeniedError(`inline eval rejected: ${arg}`)
      if (isAbsolute(arg)) {
        const rel = relative(this.root, resolve(arg))
        if (rel.startsWith('..') || isAbsolute(rel)) throw new CommandDeniedError(`path outside workspace: ${arg}`)
      }
    }
  }

  async run(command: string, args: readonly string[] = []): Promise<CommandResult> {
    this.validate(command, args)
    return new Promise((done, fail) => {
      const child = spawn(command, [...args], {
        cwd: this.root,
        shell: false,
        env: {
          PATH: process.env.PATH ?? '',
          SystemRoot: process.env.SystemRoot ?? '',
          TEMP: this.root,
          TMP: this.root,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      let truncated = false
      const collect = (chunk: Buffer, target: 'stdout' | 'stderr') => {
        const text = chunk.toString('utf8')
        if (target === 'stdout') {
          const remaining = this.outputCapBytes - stdout.length
          if (remaining <= 0) {
            truncated = true
            return
          }
          if (text.length > remaining) truncated = true
          stdout += text.slice(0, remaining)
        } else {
          const remaining = this.outputCapBytes - stderr.length
          if (remaining > 0) stderr += text.slice(0, remaining)
        }
      }
      child.stdout.on('data', (chunk: Buffer) => collect(chunk, 'stdout'))
      child.stderr.on('data', (chunk: Buffer) => collect(chunk, 'stderr'))
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        done({ exitCode: null, stdout, stderr, timedOut: true, truncated })
      }, this.timeoutMs)
      child.on('error', (error) => {
        clearTimeout(timer)
        fail(error)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        done({ exitCode: code, stdout, stderr, timedOut: false, truncated })
      })
    })
  }
}
