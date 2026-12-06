/** Local user terminals. This process and its IPC are independent of the Agent Host. */
import { existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { IPty } from 'node-pty'
import type { Terminal } from '@xterm/headless'
import type { SerializeAddon } from '@xterm/addon-serialize'
import { MAX_PATH_CHARS } from '@mcustudio/desktop-protocol'
import { workspaceFiles } from '@mcustudio/workspace-fs'
import { bindWindowsTerminal } from './terminal-job.js'
import type { DesktopPreferences, TerminalShellPreference } from './preferences.js'

const require = createRequire(import.meta.url)
const maxInputBytes = 64 * 1024
const maxBufferedBytes = 512 * 1024
const maxCols = 300
const maxRows = 150
const defaultScrollbackLines = 1000
const isWindows = process.platform === 'win32'
const integer = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= max
const identity = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9_-]{1,160}$/iu.test(value)
const object = (value: unknown): Record<string, unknown> => typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}

/** PTY data is untrusted, even when the path has a compiler diagnostic prefix. */
export async function resolveTerminalDiagnosticPath(root: string, path: unknown, registeredPath = root): Promise<string | undefined> {
  if (typeof path !== 'string' || path.length > MAX_PATH_CHARS || /\p{Cc}/u.test(path)) return undefined
  const qualified = isWindows ? /^(?:[A-Za-z]:[/\\]|[/\\]{2}[^/\\?.])/u : /^\//u
  // DSH file addresses normalize backslashes to slashes, so POSIX names that
  // contain a literal backslash cannot be represented faithfully.
  if (!qualified.test(path) || (!isWindows && path.includes('\\'))
    || path.split(isWindows ? /[/\\]/u : '/').includes('..')) return undefined
  try {
    const stat = await workspaceFiles(root, { kind: 'stat', path }, registeredPath)
    if (stat.kind === 'stat' && 'bytes' in stat) return stat.absolutePath
  } catch {
    // Missing, protected and out-of-project paths do not open a preview.
  }
  return undefined
}

function shellProfiles(preferred: TerminalShellPreference = 'auto') {
  if (!isWindows) {
    return ([['/bin/bash', ['--noprofile', '--norc', '-i']], ['/bin/sh', ['-i']]] as const)
      .filter(([path]) => isAbsolute(path) && existsSync(path))
      .map(([path, args]) => ({ path, args: [...args], name: basename(path) }))
  }
  const system = process.env.SystemRoot ?? String.raw`C:\Windows`
  const candidates = {
    cmd: [join(system, 'System32', 'cmd.exe'), ['/D', '/Q']],
    powershell: [join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile']],
    pwsh: [join(process.env.ProgramFiles ?? String.raw`C:\Program Files`, 'PowerShell', '7', 'pwsh.exe'), ['-NoLogo', '-NoProfile']],
  } as const
  const order: readonly Exclude<TerminalShellPreference, 'auto'>[] = preferred === 'pwsh'
    ? ['pwsh', 'powershell', 'cmd']
    : preferred === 'powershell' ? ['powershell', 'cmd', 'pwsh'] : ['cmd', 'powershell', 'pwsh']
  return order.flatMap((id) => {
    const [path, args] = candidates[id]
    return isAbsolute(path) && existsSync(path)
      ? [{ path, args: [...args], name: basename(path).replace(/\.exe$/iu, '') }]
      : []
  })
}

function shellEnv() {
  // Keep enough for normal CLI discovery and avoid inheriting application/provider secrets.
  const names = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'TEMP', 'TMP',
    'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA',
    'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'USERNAME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL',
    'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS'])
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => names.has(key.toUpperCase()))),
    TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'McuStudio Harness' }
}

type Shell = ReturnType<typeof shellProfiles>[number]
interface Info {
  id: string; title: string; shell: Shell; cwd: string; cols: number; rows: number
  state: 'running' | 'exited'; exitCode: number | null
}
interface Output { type: 'output'; sequence: number; data: string }
interface Entry {
  info: Info
  pty: IPty
  killTree: () => void
  screen: Terminal
  serializer: SerializeAddon
  output: Output[]
  size: number
  sequence: number
  lease: string | undefined
  lastInput: number
  closed: boolean
  ready?: Promise<Info>
}

/** Keys include the workspace because the same session ID can occur in two workspaces. */
export class UserTerminals {
  private readonly entries = new Map<string, Entry>()

  constructor(private readonly getPreferences: () => DesktopPreferences = () => ({ developerToolsEnabled: true })) {}

  async invoke(cwd: string, activeSession: string, raw: unknown, registeredPath?: string) {
    const { kind, sessionId, id, request, title, lease, cursor, input, path } = object(raw)
    if (!identity(sessionId)) throw new Error('Invalid terminal session')
    const prefix = JSON.stringify([cwd, sessionId]).slice(0, -1) + ','
    const preferences = this.getPreferences()
    const terminalPreferences = preferences.uiTerminal
    if (kind === 'list') return [...this.entries].filter(([key]) => key.startsWith(prefix)).map(([, value]) => value.info)
    if (kind === 'environment') return { cwd, maxInputBytes, maxBufferedBytes, maxCols, maxRows,
      scrollback: terminalPreferences?.scrollbackLines ?? defaultScrollbackLines }
    if (kind === 'shells') return shellProfiles(terminalPreferences?.shell ?? 'auto')
    if (!identity(id)) throw new Error('Invalid terminal ID')
    const key = JSON.stringify([cwd, sessionId, id])
    const entry = this.entries.get(key)
    if (kind === 'close') {
      if (entry !== undefined) this.close(key, entry)
      return
    }
    if (kind === 'create') {
      if (sessionId !== activeSession) throw new Error('Inactive terminal session')
      return entry?.ready ?? entry?.info ?? this.open(key, prefix, cwd, id, request, preferences)
    }
    if (kind === 'resolveLocation' && sessionId !== activeSession) throw new Error('Inactive terminal session')
    if (entry === undefined) throw new Error('Terminal is no longer available')
    await entry.ready
    if (entry.closed) throw new Error('Terminal is closed')
    if (kind === 'retain') return true
    if (kind === 'detach') { if (entry.lease === lease) entry.lease = undefined; return }
    if (sessionId !== activeSession) throw new Error('Inactive terminal session')
    switch (kind) {
      case 'resolveLocation': {
        const resolved = await resolveTerminalDiagnosticPath(cwd, path, registeredPath)
        return this.entries.get(key) === entry && !entry.closed ? resolved : undefined
      }
      case 'rename':
        if (typeof title !== 'string' || title.trim() === '' || title.length > 120) throw new Error('Invalid terminal title')
        entry.info = { ...entry.info, title: title.trim() }
        return
      case 'attach': {
        const token = randomUUID()
        entry.lease = token
        entry.lastInput = 0
        return { lease: token, frame: await this.snapshot(entry) }
      }
      case 'read':
        this.checkLease(entry, lease)
        if (typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor < 0 || cursor > entry.sequence) throw new Error('Invalid terminal cursor')
        if (cursor + 1 < (entry.output[0]?.sequence ?? entry.sequence + 1)) return undefined
        return [...entry.output.filter(frame => frame.sequence > cursor), this.state(entry)]
      case 'input':
        this.checkLease(entry, lease)
        return this.input(entry, input)
      default: throw new Error('Unknown terminal action')
    }
  }

  private checkLease(entry: Entry, lease: unknown): void {
    if (typeof lease !== 'string' || entry.lease !== lease) throw new Error('Terminal attachment is no longer active')
  }

  private open(key: string, prefix: string, cwd: string, id: string, raw: unknown, preferences: DesktopPreferences): Promise<Info> {
    if ([...this.entries.keys()].filter(value => value.startsWith(prefix)).length >= 12) {
      throw new Error('Close a terminal in this conversation before opening another (limit: 12)')
    }
    const { cols, rows, shellPath } = object(raw)
    const shells = shellProfiles(preferences.uiTerminal?.shell ?? 'auto')
    const shell = shellPath === undefined ? shells[0] : shells.find(value => value.path === shellPath)
    if (!integer(cols, maxCols) || !integer(rows, maxRows) || shell === undefined) throw new Error('Invalid terminal profile or size')

    const scrollback = preferences.uiTerminal?.scrollbackLines ?? defaultScrollbackLines
    const maxHistory = scrollback >= 16_000 ? 2 * 1024 * 1024 : 256 * 1024
    const { Terminal: Headless } = require('@xterm/headless') as typeof import('@xterm/headless')
    const { SerializeAddon: Serialize } = require('@xterm/addon-serialize') as typeof import('@xterm/addon-serialize')
    const { spawn } = require('node-pty') as typeof import('node-pty')
    const screen = new Headless({ cols, rows, scrollback, allowProposedApi: true })
    const serializer = new Serialize()
    screen.loadAddon(serializer)
    let pty: IPty
    try {
      pty = spawn(shell.path, shell.args, { name: 'xterm-256color', cols, rows, cwd: realpathSync(cwd), env: shellEnv() })
    } catch (error) {
      screen.dispose()
      throw new Error('Unable to start the local PTY', { cause: error })
    }
    const entry: Entry = { info: { id, title: shell.name, shell, cwd, cols, rows, state: 'running', exitCode: null },
      pty, killTree: () => {}, screen, serializer, output: [], size: 0, sequence: 0, lease: undefined, lastInput: 0, closed: false }
    this.entries.set(key, entry)
    let queued = 0
    let paused = false
    pty.onData(data => {
      if (entry.closed) return
      queued += data.length
      if (!paused && queued > 512 * 1024) { paused = true; pty.pause() }
      entry.screen.write(data, () => {
        queued -= data.length
        if (paused && queued < 128 * 1024 && !entry.closed && entry.info.state === 'running') { paused = false; pty.resume() }
      })
      entry.output.push({ type: 'output', sequence: ++entry.sequence, data })
      entry.size += data.length
      while (entry.size > maxHistory || entry.output.length > 512) entry.size -= entry.output.shift()!.data.length
    })
    pty.onExit(({ exitCode }) => {
      if (entry.closed) return
      entry.killTree()
      entry.info = { ...entry.info, state: 'exited', exitCode }
    })
    entry.ready = this.bindProcess(entry).then(() => entry.info, error => {
      if (!entry.closed) this.close(key, entry)
      throw new Error('Unable to start the local PTY', { cause: error })
    })
    return entry.ready
  }

  private async bindProcess(entry: Entry): Promise<void> {
    const { pty } = entry
    if (!isWindows) {
      entry.killTree = () => {
        try { process.kill(-pty.pid, 'SIGKILL') } catch { /* group has already exited */ }
      }
      return
    }
    // On Windows node-pty publishes its real child PID asynchronously after the
    // ConPTY worker connects. Until it is in the Job, no attachment can write.
    const deadline = Date.now() + 5000
    while (pty.pid <= 0 && !entry.closed && entry.info.state === 'running' && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    if (pty.pid <= 0 || entry.closed || entry.info.state !== 'running') throw new Error('PTY did not start')
    entry.killTree = bindWindowsTerminal(pty.pid)
  }

  private state(entry: Entry) {
    return { type: 'state' as const, info: entry.info, writable: entry.info.state === 'running' }
  }

  private async snapshot(entry: Entry) {
    // Let xterm parse the queued bytes before reading its screen and matching cursor.
    const { sequence } = entry
    if (entry.closed) throw new Error('Terminal is closed')
    return new Promise<{ type: 'snapshot'; sequence: number; screen: string; info: Info; writable: boolean }>((resolve, reject) => {
      entry.screen.write('', () => {
        clearTimeout(deadline)
        if (entry.closed) { reject(new Error('Terminal is closed')); return }
        resolve({ ...this.state(entry), type: 'snapshot', sequence, screen: entry.serializer.serialize() })
      })
      // A disposed xterm drops queued callbacks. Keep this invoke bounded even if it closes mid-read.
      const deadline = setTimeout(() => reject(new Error('Terminal screen did not respond')), 2000)
      deadline.unref()
    })
  }

  private input(entry: Entry, raw: unknown) {
    const { type, sequence, data, cols, rows } = object(raw)
    if (!integer(sequence, Number.MAX_SAFE_INTEGER) || sequence !== entry.lastInput + 1) throw new Error('Invalid terminal input sequence')
    entry.lastInput = sequence
    if (entry.info.state !== 'running') return { type: 'ack', sequence, refusal: 'not-running' }
    if (type === 'write' && typeof data === 'string' && Buffer.byteLength(data, 'utf8') <= maxInputBytes) entry.pty.write(data)
    else if (type === 'resize' && integer(cols, maxCols) && integer(rows, maxRows)) {
      if (cols !== entry.info.cols || rows !== entry.info.rows) {
        entry.pty.resize(cols, rows)
        entry.screen.resize(cols, rows)
        entry.info = { ...entry.info, cols, rows }
      }
    } else throw new Error('Invalid terminal input')
    return { type: 'ack', sequence }
  }

  private close(key: string, entry: Entry): void {
    this.entries.delete(key)
    entry.closed = true
    entry.killTree()
    try { if (entry.info.state === 'running') entry.pty.kill() } catch { /* the Job may have ended it first */ }
    entry.screen.dispose()
  }

  dispose(): void {
    for (const [key, entry] of this.entries) this.close(key, entry)
  }
}
