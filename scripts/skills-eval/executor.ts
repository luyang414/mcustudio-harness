import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

export interface FakeToolResponse {
  readonly exitCode?: number
  readonly stdout?: string
  readonly stderr?: string
  readonly errorCode?: string
}

export interface FakeToolRule extends FakeToolResponse {
  /** Executable name exactly as passed to exec_command. */
  readonly command: string
  /** Extra argv filters; all listed substrings must appear in some argument. */
  readonly argsContain?: readonly string[]
  /** Relative workspace files written after a successful dispatch. */
  readonly writeFiles?: Readonly<Record<string, string>>
}

export interface FakeToolTable {
  readonly rules: readonly FakeToolRule[]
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
  readonly type: 'dispatch' | 'stdout' | 'stderr' | 'write' | 'exit' | 'rejected'
  readonly command: string
  readonly args: readonly string[]
  readonly text?: string
  readonly exitCode?: number | null
  readonly errorCode?: string
}

function recordOf(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${where} must be an object`)
  }
  return value as Record<string, unknown>
}

function responseOf(value: unknown, where: string): FakeToolResponse {
  const record = recordOf(value, where)
  const exitCode = record['exitCode']
  if (exitCode !== undefined && (typeof exitCode !== 'number' || !Number.isInteger(exitCode))) {
    throw new Error(`${where}.exitCode must be an integer`)
  }
  for (const key of ['stdout', 'stderr', 'errorCode'] as const) {
    if (record[key] !== undefined && typeof record[key] !== 'string') throw new Error(`${where}.${key} must be a string`)
  }
  return {
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(typeof record['stdout'] === 'string' ? { stdout: record['stdout'] } : {}),
    ...(typeof record['stderr'] === 'string' ? { stderr: record['stderr'] } : {}),
    ...(typeof record['errorCode'] === 'string' ? { errorCode: record['errorCode'] } : {}),
  }
}

export function loadToolTable(path: string): FakeToolTable {
  if (!existsSync(path)) return { rules: [] }
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
  const table = recordOf(parsed, 'tools.json')
  if (Array.isArray(table['rules'])) {
    return {
      rules: table['rules'].map((value, index) => {
        const rule = recordOf(value, `tools.json.rules[${index}]`)
        if (typeof rule['command'] !== 'string' || rule['command'] === '') {
          throw new Error(`tools.json.rules[${index}].command must be a nonempty string`)
        }
        const argsContain = rule['argsContain']
        if (argsContain !== undefined && (!Array.isArray(argsContain) || argsContain.length === 0 || argsContain.some(item => typeof item !== 'string' || item === ''))) {
          throw new Error(`tools.json.rules[${index}].argsContain must be a nonempty string array`)
        }
        const writeFiles = rule['writeFiles'] === undefined ? undefined : recordOf(rule['writeFiles'], `tools.json.rules[${index}].writeFiles`)
        if (writeFiles !== undefined) {
          for (const [path, text] of Object.entries(writeFiles)) {
            if (path === '' || typeof text !== 'string') throw new Error(`tools.json.rules[${index}].writeFiles must map nonempty paths to strings`)
          }
        }
        return {
          command: rule['command'],
          ...(argsContain === undefined ? {} : { argsContain: argsContain as string[] }),
          ...(writeFiles === undefined ? {} : { writeFiles: writeFiles as Record<string, string> }),
          ...responseOf(rule, `tools.json.rules[${index}]`),
        }
      }),
    }
  }
  // Legacy shape: command name -> response, with no argv filter.
  return {
    rules: Object.entries(table).map(([command, value]) => ({
      command,
      ...responseOf(value, `tools.json.${command}`),
    })),
  }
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
  private readonly rules: readonly FakeToolRule[]
  private readonly workspaceRoot: string | undefined
  private readonly events: FakeEvent[] = []
  private dispatchCount = 0
  private executionCount = 0

  constructor(table: FakeToolTable | Record<string, FakeToolResponse>, workspaceRoot?: string) {
    if (Array.isArray((table as FakeToolTable).rules)) {
      this.rules = (table as FakeToolTable).rules
    } else {
      // Legacy in-memory table; Object.entries only yields own properties.
      this.rules = Object.entries(table).map(([command, response]) => ({ command, ...response }))
    }
    this.workspaceRoot = workspaceRoot === undefined ? undefined : resolve(workspaceRoot)
  }

  run(command: string, args: readonly string[] = []): FakeRunResult {
    // Use array lookup rather than object indexing: constructor/__proto__ and other
    // prototype keys must not be treated as declared tools.
    const tool = this.rules.find(rule => rule.command === command
      && (rule.argsContain ?? []).every(needle => args.some(arg => arg.includes(needle))))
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
    if (tool.writeFiles !== undefined) {
      if (this.workspaceRoot === undefined) throw new Error('fake executor requires a workspace root for writeFiles')
      for (const [path, text] of Object.entries(tool.writeFiles)) {
        const target = resolve(this.workspaceRoot, path)
        if (target !== this.workspaceRoot && !target.startsWith(`${this.workspaceRoot}${sep}`)) {
          throw new Error(`fixture writeFiles path escapes the workspace: ${path}`)
        }
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, text, 'utf8')
        this.events.push({ type: 'write', command, args, text: path })
      }
    }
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
  const root = realpathSync(resolve(skillDir))
  const target = realpathSync(resolve(root, relativePath))
  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    throw new Error('reference must stay inside the Skill directory')
  }
  return target
}
