import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { migrateSessionEntries, parseSessionEntries, SessionManager, type SessionEntry } from '@earendil-works/pi-coding-agent'
import { hostMessages } from './session-messages.js'
import type { HostMessageEntry } from './session.js'

export type HistoryReadErrorCode = 'unreadable' | 'invalid-log' | 'scan-limit' | 'cancelled'
export class HistoryReadError extends Error {
  constructor(readonly code: HistoryReadErrorCode) { super(code); this.name = 'HistoryReadError' }
}
/** Pi's disk loader tolerates malformed JSON lines; active recovery must not. */
function parseSessionLog(text: string, check: () => void): ReturnType<typeof parseSessionEntries> {
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    check()
    try { const row: unknown = JSON.parse(line); if (row === null || typeof row !== 'object') throw new Error() }
    catch { throw new HistoryReadError('invalid-log') }
  }
  const parsed = parseSessionEntries(text)
  const header = parsed[0]
  if (header?.type !== 'session' || typeof header.id !== 'string' || header.id.length === 0) throw new HistoryReadError('invalid-log')
  // Preserve Pi's legacy migration, but validate the entire graph before any Pi
  // traversal. Its parent walk assumes unique IDs and an acyclic, complete tree.
  migrateSessionEntries(parsed)
  const parents = new Map<string, string | null>()
  for (const entry of parsed.slice(1)) {
    check()
    if (entry.type === 'session' || typeof entry.id !== 'string' || entry.id.length === 0 || parents.has(entry.id)
      || !(entry.parentId === null || (typeof entry.parentId === 'string' && entry.parentId.length > 0))
      || (entry.type === 'message' && (typeof entry.message !== 'object' || entry.message === null))) throw new HistoryReadError('invalid-log')
    parents.set(entry.id, entry.parentId)
  }
  const validated = new Set<string>()
  for (const id of parents.keys()) {
    const path = new Set<string>()
    let current: string | null = id
    while (current !== null && !validated.has(current)) {
      check()
      if (path.has(current) || !parents.has(current)) throw new HistoryReadError('invalid-log')
      path.add(current)
      current = parents.get(current)!
    }
    for (const entryId of path) validated.add(entryId)
  }
  return parsed
}

/** Active session recovery uses the same graph validation as read-only history queries. */
export async function readAndValidateSessionLog(file: string, options: { signal?: AbortSignal; maxBytes?: number } = {}): Promise<{ parsed: ReturnType<typeof parseSessionEntries>; text: string; buffer: Buffer; bytesRead: number }> {
  const check = () => { if (options.signal?.aborted === true) throw new HistoryReadError('cancelled') }
  check()
  let handle: Awaited<ReturnType<typeof open>>
  try { handle = await open(file, 'r') } catch { throw new HistoryReadError('unreadable') }
  try {
    const stat = await handle.stat()
    const maxBytes = Math.min(options.maxBytes ?? 64 * 1024 * 1024, 64 * 1024 * 1024)
    if (!stat.isFile()) throw new HistoryReadError('unreadable')
    if (stat.size > maxBytes) throw new HistoryReadError('scan-limit')
    const buffer = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < buffer.length) {
      check()
      const result = await handle.read(buffer, offset, Math.min(buffer.length - offset, 64 * 1024), offset)
      if (result.bytesRead === 0) throw new HistoryReadError('unreadable')
      offset += result.bytesRead
    }
    check()
    const text = buffer.toString('utf8')
    return { parsed: parseSessionLog(text, check), text, buffer, bytesRead: offset }
  } catch (error) {
    if (error instanceof HistoryReadError) throw error
    throw new HistoryReadError('invalid-log')
  } finally { await handle.close() }
}

export interface HostSessionHistory {
  readonly messages: readonly HostMessageEntry[]
  readonly branch: readonly SessionEntry[]
  readonly generation: string
  readonly contentHash: string
  readonly bytesRead: number
  readonly createdAt?: number
}

/** Pi's disk loader repairs trailing newlines. Parse into an in-memory manager instead;
 * the persisted log is never opened for writing and no Agent/runtime is constructed. */
export async function readHostSessionHistory(file: string, options: { signal?: AbortSignal; maxBytes?: number } = {}): Promise<HostSessionHistory> {
  const { parsed, buffer, bytesRead } = await readAndValidateSessionLog(file, options)
  const header = parsed[0] as unknown as { id: string; cwd?: unknown; timestamp?: unknown }
  const manager = SessionManager.inMemory(typeof header.cwd === 'string' ? header.cwd : undefined, undefined, parsed)
  const branch = manager.getBranch()
  const createdAt = typeof header.timestamp === 'string' ? Date.parse(header.timestamp) : header.timestamp
  const generation = createHash('sha256').update(JSON.stringify([header.id, branch.filter(entry => entry.type === 'compaction' || entry.type === 'context_edit').map(entry => entry.id)])).digest('hex')
  return { messages: hostMessages(branch), branch, generation,
    contentHash: createHash('sha256').update(buffer).digest('hex'), bytesRead,
    ...(typeof createdAt === 'number' && Number.isFinite(createdAt) ? { createdAt } : {}) }
}
