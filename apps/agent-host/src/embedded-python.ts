import { execFile } from 'node:child_process'
import { isAbsolute, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { resolveExecutable } from '@agent-desktop/sandbox'

const execFileAsync = promisify(execFile)
const probe = 'import sys; print(sys.executable if sys.version_info >= (3, 10) else "")'

function outsideWorkspace(executable: string, workspace: string): boolean {
  const path = relative(workspace, executable)
  return isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)
}

export async function resolveEmbeddedPython(input: {
  override?: string | undefined
  path: string
  workspace: string
}): Promise<string | undefined> {
  const configured = input.override?.trim()
  const commands = [
    ...(configured ? [{ name: configured, args: [] }] : []),
    { name: 'python', args: [] },
    process.platform === 'win32' ? { name: 'py', args: ['-3'] } : { name: 'python3', args: [] },
  ]
  for (const { name, args } of commands) {
    const candidate = resolveExecutable(name, input.path)
    if (!candidate || !isAbsolute(candidate) || !outsideWorkspace(candidate, input.workspace)
      || (process.platform === 'win32' && /[\\/]WindowsApps[\\/]python(?:3)?\.exe$/iu.test(candidate))) continue
    try {
      const { stdout } = await execFileAsync(candidate, [...args, '-I', '-S', '-B', '-X', 'utf8', '-c', probe], {
        cwd: import.meta.dirname, timeout: 1500, windowsHide: true, maxBuffer: 4096,
        env: { PATH: input.path, ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' } : {}) },
      })
      const executable = stdout.trim()
      if (isAbsolute(executable) && outsideWorkspace(executable, input.workspace)
        && resolveExecutable(executable, input.path) !== undefined) return executable
    } catch { /* Try the next locally installed interpreter. */ }
  }
  return undefined
}
