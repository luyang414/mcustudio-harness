import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { CodingSessionSummary } from '@mcustudio/desktop-protocol'
import { listHostSessionSummaries } from '@mcustudio/runtime-pi'

export function sessionFileFor(agentDir: string, sessionId: string): string {
  const digest = createHash('sha256').update(sessionId, 'utf8').digest('hex').slice(0, 16)
  return join(agentDir, 'sessions', `${digest}.jsonl`)
}

/** Pi custom entry proving which Agent preset composed a session. */
export const AGENT_PRESET_METADATA = 'desktop.agent-preset'
const indexFile = (stateRoot: string) => join(stateRoot, 'config', 'sessions.json')
const markerFile = (stateRoot: string) => join(stateRoot, 'config', 'agent-presets-v1.json')
const timestamp = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
const validPresetId = (value: unknown): value is string => typeof value === 'string' && value !== '' && value.length <= 128

/** An index row can carry an invalid original preset value so writes never launder it. */
export interface CodingSessionIndexRow extends CodingSessionSummary {
  readonly agentPresetRaw?: unknown
}

/** The session index exists but cannot be trusted; never overwrite it with a synthesized default. */
export class SessionIndexError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionIndexError'
  }
}

export function codingSessionIndexExists(stateRoot: string): boolean {
  return existsSync(indexFile(stateRoot))
}

/**
 * Persist the fact that a preset-aware build has composed sessions in this
 * state root. Without it, a missing index is indistinguishable from a legacy
 * workspace that predates Agent presets.
 */
export function writeAgentPresetMarker(stateRoot: string): void {
  const file = markerFile(stateRoot)
  if (existsSync(file)) return
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.tmp`
  writeFileSync(temporary, `${JSON.stringify({ version: 1, createdAt: Date.now() }, null, 2)}\n`, 'utf8')
  renameSync(temporary, file)
}

type PresetEvidence =
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid'; readonly raw: unknown }
  | { readonly kind: 'saved'; readonly id: string }
  | { readonly kind: 'unreadable' }

/** Read only the last preset proof from a Pi log; this path is used when the index is gone. */
function presetEvidence(file: string): PresetEvidence {
  let lines: string[]
  try {
    lines = readFileSync(file, 'utf8').split(/\r?\n/u)
  } catch {
    return { kind: 'unreadable' }
  }
  try {
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index]?.trim()
      if (line === undefined || line === '') continue
      const entry = JSON.parse(line) as Record<string, unknown>
      if (entry === null || typeof entry !== 'object' || entry['type'] !== 'custom' || entry['customType'] !== AGENT_PRESET_METADATA) continue
      const data = entry['data']
      if (data === null || typeof data !== 'object' || Array.isArray(data)) return { kind: 'invalid', raw: data }
      const id = (data as Record<string, unknown>)['id']
      return validPresetId(id) ? { kind: 'saved', id } : { kind: 'invalid', raw: id }
    }
  } catch {
    return { kind: 'unreadable' }
  }
  return { kind: 'missing' }
}

function sessionLogs(stateRoot: string): string[] {
  try {
    return readdirSync(join(stateRoot, 'agent', 'sessions')).filter(name => name.endsWith('.jsonl'))
  } catch {
    return []
  }
}

function recoverSavedEntry(stateRoot: string, file: string, base: CodingSessionSummary): CodingSessionIndexRow {
  const evidence = presetEvidence(file)
  if (evidence.kind === 'saved') return { ...base, agentPreset: evidence.id }
  if (evidence.kind === 'invalid') return { ...base, agentPresetRaw: evidence.raw }
  if (evidence.kind === 'unreadable' || existsSync(markerFile(stateRoot))) {
    throw new SessionIndexError('saved Agent preset cannot be confirmed from the session log')
  }
  return base
}

export function prepareCodingStartupSession(stateRoot: string, id: string): CodingSessionIndexRow {
  const name = '当前会话'
  const file = sessionFileFor(join(stateRoot, 'agent'), id)
  if (existsSync(file)) return recoverSavedEntry(stateRoot, file, { id, name })
  const now = Date.now()
  return { id, name, blank: true, createdAt: now, updatedAt: now }
}

/**
 * A missing index is only recoverable for the requested session. A preset
 * proof in its Pi log restores the exact composition; otherwise a marker from
 * an earlier preset-aware run means the value cannot be confirmed safely.
 */
function missingIndexEntries(stateRoot: string, fallbackId?: string): CodingSessionIndexRow[] {
  const agentDir = join(stateRoot, 'agent')
  const id = fallbackId ?? 'desktop-session'
  const file = sessionFileFor(agentDir, id)
  const exists = existsSync(file)
  const logs = sessionLogs(stateRoot)
  if (logs.length > 0 && (!exists || logs.some(name => name !== basename(file)))) {
    throw new SessionIndexError('session index is missing; existing sessions cannot be mapped')
  }
  if (!exists) {
    if (existsSync(markerFile(stateRoot))) {
      throw new SessionIndexError('session index is missing; saved Agent preset cannot be confirmed')
    }
    return fallbackId === undefined ? [] : [{ id, name: '当前会话', createdAt: Date.now(), updatedAt: Date.now(), blank: true }]
  }
  const base: CodingSessionSummary = { id, name: '当前会话', ...(fallbackId === undefined ? {} : { createdAt: Date.now(), updatedAt: Date.now(), blank: true }) }
  return [recoverSavedEntry(stateRoot, file, base)]
}

export function readCodingSessionEntries(stateRoot: string, fallbackId?: string): CodingSessionIndexRow[] {
  const file = indexFile(stateRoot)
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new SessionIndexError(`session index is unreadable: ${error instanceof Error ? error.message : String(error)}`)
    }
    return missingIndexEntries(stateRoot, fallbackId)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new SessionIndexError('session index is not valid JSON')
  }
  if (!Array.isArray(parsed)) throw new SessionIndexError('session index is not an array')
  const seen = new Set<string>()
  const entries = parsed.flatMap((entry: unknown): CodingSessionIndexRow[] => {
    if (entry === null || typeof entry !== 'object') throw new SessionIndexError('session index contains a non-object row')
    const row = entry as Record<string, unknown>
    if (typeof row['id'] !== 'string' || row['id'] === '' || row['id'].length > 256
      || typeof row['name'] !== 'string' || row['name'] === '' || row['name'].length > 256) {
      throw new SessionIndexError('session index contains an invalid id or name')
    }
    if (seen.has(row['id'])) throw new SessionIndexError('session index contains duplicate session ids')
    seen.add(row['id'])
    const createdAt = timestamp(row['createdAt'])
    const updatedAt = timestamp(row['updatedAt'])
    const preset = row['agentPreset']
    return [{ id: row['id'], name: row['name'], ...(createdAt === undefined ? {} : { createdAt }),
      ...(updatedAt === undefined ? {} : { updatedAt }), ...(typeof row['blank'] === 'boolean' ? { blank: row['blank'] } : {}),
      ...(row['titleSource'] === 'auto' || row['titleSource'] === 'user' ? { titleSource: row['titleSource'] } : {}),
      ...(Object.hasOwn(row, 'agentPreset') && validPresetId(preset) ? { agentPreset: preset }
        : Object.hasOwn(row, 'agentPreset') ? { agentPresetRaw: preset } : {}) }]
  })
  return entries
}

export function renameSavedCodingSession(stateRoot: string, sessionId: string, name: string): boolean {
  const rows = readCodingSessionEntries(stateRoot)
  if (!rows.some(row => row.id === sessionId)) return false
  persistCodingSessions(stateRoot, rows.map(row => row.id === sessionId ? { ...row, name, titleSource: 'user' } : row))
  return true
}

export function persistCodingSessions(stateRoot: string, sessions: readonly CodingSessionIndexRow[]): void {
  const file = indexFile(stateRoot)
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.tmp`
  const rows = sessions.map((entry) => {
    const { agentPresetRaw, agentPresetBroken: _broken, ...rest } = entry
    return Object.hasOwn(entry, 'agentPresetRaw') ? { ...rest, agentPreset: agentPresetRaw } : rest
  })
  const content = `${JSON.stringify(rows, null, 2)}\n`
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
export async function readCodingSessionCatalog(stateRoot: string, fallbackId?: string, startupEntry?: CodingSessionIndexRow): Promise<CodingSessionIndexRow[]> {
  const entries = readCodingSessionEntries(stateRoot, fallbackId)
  if (startupEntry !== undefined && !entries.some(row => row.id === startupEntry.id)) entries.push(startupEntry)
  if (entries.length === 0) return []
  const agentDir = join(stateRoot, 'agent')
  // A damaged/locked log directory must not erase otherwise valid index rows.
  const info = new Map<string, Awaited<ReturnType<typeof listHostSessionSummaries>>[number]>()
  try {
    for (const row of await listHostSessionSummaries(join(agentDir, 'sessions'))) info.set(resolve(row.file), row)
  } catch { /* Keep the index timestamps/blank flags when Pi cannot summarize the logs. */ }
  const stats = statSync(existsSync(indexFile(stateRoot)) ? indexFile(stateRoot)
    : existsSync(stateRoot) ? stateRoot : dirname(stateRoot))
  const fallback = timestamp(stats.birthtimeMs > 0 ? Math.trunc(stats.birthtimeMs) : Math.trunc(stats.mtimeMs))!
  return entries.map(entry => {
    const log = info.get(sessionFileFor(agentDir, entry.id))
    const createdAt = timestamp(log?.createdAt) ?? entry.createdAt ?? fallback
    return { ...entry, createdAt, updatedAt: timestamp(log?.updatedAt) ?? entry.updatedAt ?? createdAt,
      blank: log?.blank ?? entry.blank ?? !existsSync(sessionFileFor(agentDir, entry.id)) }
  })
}
