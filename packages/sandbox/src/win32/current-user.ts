/** Explicit per-command full-access runner. Job control is retained; file isolation is absent. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadWin32Bindings } from './ffi.js'
import { openCurrentProcessToken } from './token.js'
import { runWithToken } from './run-token.js'
import type { CommandOutputListener } from '../command-output.js'

export async function runAsCurrentUser(command: string, args: readonly string[], executable: string, options: {
  cwd: string
  trustedPath: string
  timeoutMs: number
  outputCapBytes: number
  signal?: AbortSignal
  onOutput?: CommandOutputListener
}) {
  const api = loadWin32Bindings()
  const token = openCurrentProcessToken(api)
  let temporary: string | undefined
  try {
    temporary = mkdtempSync(join(tmpdir(), 'agent-command-'))
    return await runWithToken(api, token, command, args, executable, {
      ...options,
      env: {
        PATH: options.trustedPath,
        SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
        SystemDrive: process.env.SystemDrive ?? 'C:',
        COMSPEC: process.env.COMSPEC ?? 'C:\\Windows\\System32\\cmd.exe',
        ...(process.env.APPDATA ? { APPDATA: process.env.APPDATA } : {}),
        ...(process.env.LOCALAPPDATA ? { LOCALAPPDATA: process.env.LOCALAPPDATA } : {}),
        ...(process.env.USERPROFILE ? { USERPROFILE: process.env.USERPROFILE } : {}),
        ...(process.env.HOMEDRIVE ? { HOMEDRIVE: process.env.HOMEDRIVE } : {}),
        ...(process.env.HOMEPATH ? { HOMEPATH: process.env.HOMEPATH } : {}),
        TEMP: temporary,
        TMP: temporary,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
      },
    })
  } finally {
    api.closeHandle(token)
    if (temporary !== undefined) {
      try { rmSync(temporary, { recursive: true, force: true }) } catch { /* A child may retain a handle briefly. */ }
    }
  }
}
