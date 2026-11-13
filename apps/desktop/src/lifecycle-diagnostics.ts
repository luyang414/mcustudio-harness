import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

export interface LifecycleDetails {
  hostPid?: number | undefined
  hostInstanceId?: string
  workspaceId?: string
  sessionId?: string
  operation?: string | undefined
  reason?: string
  exitCode?: number
  accepted?: boolean
  errorName?: string
  errorCode?: string
  stack?: readonly string[]
}

export type LifecycleRecord = (event: string, details?: LifecycleDetails) => void

export function diagnosticError(error: unknown): LifecycleDetails {
  if (!(error instanceof Error)) return { errorName: 'UnknownError' }
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined
  // Skip the entire message, including embedded newlines; only retain V8 call sites.
  const stack = error.stack?.split('\n').slice(error.message.split('\n').length)
    .filter(line => /^\s+at .+:\d+:\d+\)?$/u.test(line)).slice(0, 8).map(line => line.slice(0, 512))
  return { errorName: error.name, ...(code === undefined ? {} : { errorCode: code }), ...(stack === undefined ? {} : { stack }) }
}

/** Synchronous exit evidence, with a fixed field allowlist and at most two bounded files. */
export function createLifecycleDiagnostics(directory: string, maxBytes = 512 * 1024): LifecycleRecord {
  const file = join(directory, 'desktop-lifecycle.jsonl')
  const previous = join(directory, 'desktop-lifecycle.previous.jsonl')
  return (event, details = {}) => {
    try {
      const row: Record<string, unknown> = { at: new Date().toISOString(), pid: process.pid, event: event.slice(0, 80) }
      for (const key of ['hostPid', 'exitCode', 'accepted', 'hostInstanceId', 'workspaceId', 'sessionId', 'operation', 'reason', 'errorName', 'errorCode'] as const) {
        const value = details[key]
        if (typeof value === 'string') row[key] = value.slice(0, 256)
        else if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) row[key] = value
      }
      if (details.stack !== undefined) row['stack'] = details.stack.slice(0, 8).map(line => line.slice(0, 512))
      const line = `${JSON.stringify(row)}\n`
      mkdirSync(directory, { recursive: true })
      if (existsSync(file) && statSync(file).size + Buffer.byteLength(line) > maxBytes) renameSync(file, previous)
      appendFileSync(file, line, 'utf8')
    } catch { /* Diagnostics must never prevent startup, recovery, or exit. */ }
  }
}
