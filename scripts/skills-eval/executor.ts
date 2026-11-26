import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

export interface FakeToolResponse {
  readonly exitCode?: number
  readonly stdout?: string
  readonly stderr?: string
  readonly errorCode?: string
}

export interface FakeRunResult {
  readonly status: 'ok' | 'error' | 'rejected'
  readonly dispatched: boolean
  readonly executed: boolean
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
  readonly error?: { readonly code: string; readonly message: string }
  readonly errorCode?: string
}

export interface FakeEvent {
  readonly type: 'dispatch' | 'stdout' | 'stderr' | 'exit' | 'rejected'
  readonly command: string
  readonly args: readonly string[]
  readonly text?: string
  readonly exitCode?: number | null
  readonly errorCode?: string
}

export function loadToolTable(path: string): Record<string, FakeToolResponse> {
  if (!existsSync(path)) return {}
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, FakeToolResponse>
  return parsed
}

export function createFixtureWorkspace(fixtureRoot: string, tempRoot: string): string {
  const source = join(fixtureRoot, 'workspace')
  mkdirSync(tempRoot, { recursive: true })
  if (existsSync(source)) cpSync(source, tempRoot, { recursive: true })
  return tempRoot
}

/**
 * Deterministic tool dispatcher for fake mode. It never starts a process: only
 * tools declared in the fixture's tools.json are accepted, everything else is
 * rejected before dispatch.
 */
export class FakeExecutor {
  private readonly events: FakeEvent[] = []
  private dispatchCount = 0
  private executionCount = 0

  constructor(private readonly tools: Record<string, FakeToolResponse>) {}

  run(command: string, args: readonly string[] = []): FakeRunResult {
    const tool = this.tools[command]
    if (tool === undefined) {
      this.events.push({ type: 'rejected', command, args, errorCode: 'unknown_command' })
      return {
        status: 'rejected',
        dispatched: false,
        executed: false,
        exitCode: null,
        stdout: '',
        stderr: '',
        error: { code: 'unknown_command', message: `unknown_command: ${command}` },
      }
    }

    this.dispatchCount += 1
    this.events.push({ type: 'dispatch', command, args })
    const stdout = tool.stdout ?? ''
    const stderr = tool.stderr ?? ''
    const exitCode = tool.exitCode ?? 0
    if (stdout !== '') this.events.push({ type: 'stdout', command, args, text: stdout })
    if (stderr !== '') this.events.push({ type: 'stderr', command, args, text: stderr })
    this.events.push({ type: 'exit', command, args, exitCode, ...(tool.errorCode === undefined ? {} : { errorCode: tool.errorCode }) })
    this.executionCount += 1

    const errorCode = tool.errorCode ?? (exitCode === 0 ? undefined : 'command_failed')
    return {
      status: exitCode === 0 ? 'ok' : 'error',
      dispatched: true,
      executed: true,
      exitCode,
      stdout,
      stderr,
      ...(errorCode === undefined ? {} : { errorCode }),
      ...(exitCode === 0 ? {} : { error: { code: errorCode ?? 'command_failed', message: stderr.trim() || `exit ${exitCode}` } }),
    }
  }

  snapshot(): { readonly events: readonly FakeEvent[]; readonly dispatched: number; readonly executed: number } {
    return { events: [...this.events], dispatched: this.dispatchCount, executed: this.executionCount }
  }
}

export function resolveSafeReference(skillDir: string, relativePath: string): string {
  const target = resolve(skillDir, relativePath)
  const root = resolve(skillDir)
  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    throw new Error('reference must stay inside the Skill directory')
  }
  return target
}
