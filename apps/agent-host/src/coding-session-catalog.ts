import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { CodingSessionSummary } from '@agent-desktop/desktop-protocol'
import { listHostSessionSummaries } from '@agent-desktop/runtime-pi'

export function sessionFileFor(agentDir: string, sessionId: string): string {
  const digest = createHash('sha256').update(sessionId, 'utf8').digest('hex').slice(0, 16)
  return join(agentDir, 'sessions', `${digest}.jsonl`)
}

const indexFile = (stateRoot: string) => join(stateRoot, 'config', 'sessions.json')
const timestamp = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined

export function readCodingSessionEntries(stateRoot: string, fallbackId?: string): CodingSessionSummary[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(indexFile(stateRoot), 'utf8'))
    if (Array.isArray(parsed)) {
      const entries = parsed.flatMap((entry: unknown): CodingSessionSummary[] => {
        if (entry === null || typeof entry !== 'object') return []
        const row = entry as Record<string, unknown>
        if (typeof row['id'] !== 'string' || row['id'] === '' || row['id'].length > 256
          || typeof row['name'] !== 'string' || row['name'] === '' || row['name'].length > 256) return []
        const createdAt = timestamp(row['createdAt'])
        const updatedAt = timestamp(row['updatedAt'])
        return [{ id: row['id'], name: row['name'], ...(createdAt === undefined ? {} : { createdAt }),
          ...(updatedAt === undefined ? {} : { updatedAt }), ...(typeof row['blank'] === 'boolean' ? { blank: row['blank'] } : {}),
          ...(row['titleSource'] === 'auto' || row['titleSource'] === 'user' ? { titleSource: row['titleSource'] } : {}) }]
      })
      if (entries.length > 0) return entries
    }
  } catch { /* A workspace with no index has at most the legacy default log. */ }
  const id = fallbackId ?? 'desktop-session'
  if (fallbackId === undefined && !existsSync(sessionFileFor(join(stateRoot, 'agent'), id))) return []
  const now = Date.now()
  return [{ id, name: '当前会话', ...(fallbackId === undefined ? {} : { createdAt: now, updatedAt: now, blank: true }) }]
}

export function persistCodingSessions(stateRoot: string, sessions: readonly CodingSessionSummary[]): void {
  const file = indexFile(stateRoot)
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.tmp`
  const content = `${JSON.stringify(sessions, null, 2)}\n`
  writeFileSync(temporary, content, 'utf8')
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(temporary, file)
      return
    } catch (error) {
      if (attempt >= 4) throw error
      // Windows readers, antivirus and indexing services can briefly lock the old index.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1))
    }
  }
}

/** Names come from the Host index; log dates and blankness come from Pi's read-only list. */
export async function readCodingSessionCatalog(workspaceRoot: string, fallbackId?: string): Promise<CodingSessionSummary[]> {
  const stateRoot = join(workspaceRoot, '.mcu-desktop')
  const entries = readCodingSessionEntries(stateRoot, fallbackId)
  if (entries.length === 0) return []
  const agentDir = join(stateRoot, 'agent')
  const info = new Map((await listHostSessionSummaries(join(agentDir, 'sessions'))).map(row => [resolve(row.file), row]))
  const stats = statSync(existsSync(indexFile(stateRoot)) ? indexFile(stateRoot) : workspaceRoot)
  const fallback = timestamp(stats.birthtimeMs > 0 ? Math.trunc(stats.birthtimeMs) : Math.trunc(stats.mtimeMs))!
  return entries.map(entry => {
    const log = info.get(sessionFileFor(agentDir, entry.id))
    const createdAt = timestamp(log?.createdAt) ?? entry.createdAt ?? fallback
    return { ...entry, createdAt, updatedAt: timestamp(log?.updatedAt) ?? entry.updatedAt ?? createdAt,
      blank: log?.blank ?? entry.blank ?? !existsSync(sessionFileFor(agentDir, entry.id)) }
  })
}
