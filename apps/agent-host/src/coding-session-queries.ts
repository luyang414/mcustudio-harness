import { createHash } from 'node:crypto'
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { boundJournalRecords, projectJournalMessages, type CodingJournalRecord, type CodingMessageView, type CodingQuery, type CodingQueryErrorCode, type CodingQueryResult, type CodingQuerySource, type CodingSessionSummary } from '@agent-desktop/desktop-protocol'
import { readHostSessionHistory, type HostSessionHistory } from '@agent-desktop/runtime-pi'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { projectCodingMessages, restoreModelRetries } from './coding-messages.js'
import { sessionFileFor, readCodingSessionCatalog } from './coding-session-catalog.js'
import { restoreAttachmentMetadata, restoreLegacyImageMetadata } from './coding-attachments.js'
import { neutralizeReservedMarkers } from '@agent-desktop/runtime-pi'
import { MAX_PROMPT_CHARS } from '@agent-desktop/desktop-protocol'
import { ValidatedHistoryCache } from './history-cache.js'

export interface CodingQueryWorkspace { readonly workspaceId: string; readonly workspaceName: string; readonly workspaceRoot: string }
export interface CodingQueryOptions { readonly signal?: AbortSignal; readonly maxScanBytes?: number; readonly maxScanMs?: number; readonly now?: () => number }
const MAX_SCAN_BYTES = 32 * 1024 * 1024
const MAX_SCAN_MS = 5000
const MAX_HISTORY_BYTES = 64 * 1024 * 1024
const MAX_REFERENCE_CHARS = 8 * 1024
const failure = (code: CodingQueryErrorCode, message: string = code): CodingQueryResult => ({ kind: 'error', code, message })
const sourceOf = (workspace: CodingQueryWorkspace, entry: CodingSessionSummary): CodingQuerySource => ({ workspaceId: workspace.workspaceId,
  sessionId: entry.id, workspaceName: workspace.workspaceName, title: entry.name })
const token = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
function ensureWorkspacePath(workspaceRoot: string, candidate: string): void {
  const root = realpathSync(workspaceRoot)
  let current = root
  for (const component of relative(resolve(workspaceRoot), resolve(candidate)).split(sep)) {
    current = join(current, component)
    if (!existsSync(current)) break
    if (lstatSync(current).isSymbolicLink()) throw new Error('not-found')
  }
  const target = existsSync(candidate) ? realpathSync(candidate) : realpathSync(resolve(candidate, '..'))
  const rel = relative(root, target)
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) throw new Error('not-found')
}
function untoken(value: string): Record<string, unknown> | undefined {
  try { const result: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')); return typeof result === 'object' && result !== null ? result as Record<string, unknown> : undefined } catch { return undefined }
}
function textOf(message: CodingMessageView): string {
  return message.blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}
function safeSnippet(text: string, query: string): string {
  const content = neutralizeReservedMarkers(text).replaceAll('\r\n', '\n')
  const index = content.toLocaleLowerCase().indexOf(query.toLocaleLowerCase())
  const start = Math.max(0, (index < 0 ? 0 : index) - 160)
  const prefix = start > 0 ? '…' : ''
  const available = 500 - prefix.length
  const suffix = start + available < content.length ? '…' : ''
  return prefix + content.slice(start, start + available - suffix.length) + suffix
}
async function visible(workspace: CodingQueryWorkspace): Promise<CodingSessionSummary[]> {
  if (!existsSync(workspace.workspaceRoot)) throw new Error('not-found')
  const stateRoot = join(workspace.workspaceRoot, '.mcu-desktop')
  for (const path of [stateRoot, join(stateRoot, 'config'), join(stateRoot, 'config', 'sessions.json'),
    join(stateRoot, 'agent'), join(stateRoot, 'agent', 'sessions'), join(stateRoot, 'events')]) {
    if (existsSync(path)) ensureWorkspacePath(workspace.workspaceRoot, path)
  }
  return readCodingSessionCatalog(workspace.workspaceRoot)
}
async function readHistory(workspace: CodingQueryWorkspace, summary: CodingSessionSummary, signal?: AbortSignal) {
  const file = sessionFileFor(join(workspace.workspaceRoot, '.mcu-desktop', 'agent'), summary.id)
  ensureWorkspacePath(workspace.workspaceRoot, file)
  if (signal?.aborted === true) return readHostSessionHistory(file, { signal, maxBytes: MAX_HISTORY_BYTES })
  const stat = statSync(file, { bigint: true })
  const fingerprint = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
  const key = workspace.workspaceId + '\0' + summary.id
  return historyCache.get(key, fingerprint, () => readHostSessionHistory(file, { ...(signal === undefined ? {} : { signal }), maxBytes: MAX_HISTORY_BYTES }))
}
function messagesFromHistory(history: HostSessionHistory, retries: ReadonlyMap<string, NonNullable<CodingMessageView['retry']>> = new Map()) {
  const metadata = restoreAttachmentMetadata(history.branch.filter(entry => entry.type === 'custom' && entry.customType === 'desktop.coding-attachments').map(entry => entry.type === 'custom' ? entry.data : undefined))
  restoreLegacyImageMetadata(history.messages, metadata)
  return projectCodingMessages(history.messages, undefined, false, [], metadata, retries)
}
async function read(workspace: CodingQueryWorkspace, summary: CodingSessionSummary, signal?: AbortSignal) {
  const history = await readHistory(workspace, summary, signal)
  return { history, messages: messagesFromHistory(history) }
}
function errorCode(error: unknown): CodingQueryErrorCode {
  const code = (error as { code?: unknown })?.code
  return code === 'unreadable' || code === 'invalid-log' || code === 'scan-limit' || code === 'cancelled' ? code : 'unreadable'
}
function cursorValue(workspaceId: string, sessionId: string, generation: string, throughSeq: number, beforeSeq: number, prefixHash: string) {
  return token({ workspaceId, sessionId, generation, throughSeq, beforeSeq, prefixHash })
}
const historyIndexes = new Map<string, { signature: string; records: readonly CodingJournalRecord[]; prefixHashes: readonly string[] }>()
const historyCache = new ValidatedHistoryCache<HostSessionHistory>()

export async function queryCodingSessions(workspaces: readonly CodingQueryWorkspace[], query: CodingQuery, options: CodingQueryOptions = {}): Promise<CodingQueryResult> {
  const check = () => options.signal?.aborted === true
  if (check()) return failure('cancelled')
  const activeWorkspaceId = query.context.workspaceId
  if (query.kind === 'skills') return { kind: 'error', code: 'unavailable', message: 'Skills are available only from the active Pi resource loader' }
  if (query.kind === 'history') {
    const workspace = workspaces.find(item => item.workspaceId === (query.workspaceId ?? activeWorkspaceId))
    if (!workspace) return failure('not-found')
    let summaries: CodingSessionSummary[]
    try { summaries = await visible(workspace) } catch { return failure('not-found') }
    const summary = summaries.find(item => item.id === (query.sessionId ?? query.context.sessionId))
    if (!summary) return failure('not-found')
    try {
      if (query.cursor !== undefined && untoken(query.cursor) === undefined) return failure('cursor-invalid')
      const history = await readHistory(workspace, summary, options.signal)
      const eventRoot = join(workspace.workspaceRoot, '.mcu-desktop', 'events')
      const eventDir = join(eventRoot, summary.id)
      if (existsSync(eventDir)) ensureWorkspacePath(workspace.workspaceRoot, eventDir)
      const retryEvents = existsSync(eventDir) ? SemanticEventStore.open(eventRoot).read(summary.id) : []
      const retries = restoreModelRetries(retryEvents)
      const retryHash = createHash('sha256').update(JSON.stringify([...retries])).digest('hex')
      const signature = history.contentHash + ':' + retryHash
      const cacheKey = workspace.workspaceId + '\0' + summary.id
      let index = historyIndexes.get(cacheKey)
      if (index?.signature !== signature) {
        const records = projectJournalMessages(messagesFromHistory(history, retries))
        const prefixHashes: string[] = []
        const hash = createHash('sha256')
        for (const row of records) {
          hash.update(JSON.stringify(row.event)).update('\0')
          prefixHashes.push(hash.copy().digest('hex'))
        }
        index = { signature, records, prefixHashes }
        historyIndexes.set(cacheKey, index)
        if (historyIndexes.size > 256) historyIndexes.delete(historyIndexes.keys().next().value!)
      }
      const records = index.records
      const hashAt = (throughSeq: number) => throughSeq < 0 ? createHash('sha256').digest('hex') : index!.prefixHashes[throughSeq]!
      const cursor = query.cursor === undefined ? undefined : untoken(query.cursor)
      const throughSeq = cursor?.['throughSeq'] as number | undefined ?? query.throughSeq ?? records.length - 1
      const beforeSeq = cursor?.['beforeSeq'] as number | undefined ?? query.beforeSeq ?? throughSeq + 1
      const expectedHash = cursor?.['prefixHash']
      if (!Number.isSafeInteger(throughSeq) || throughSeq < -1 || throughSeq >= records.length || !Number.isSafeInteger(beforeSeq)
        || beforeSeq < 0 || beforeSeq > throughSeq + 1) return failure('cursor-invalid')
      const generation = history.generation + ':' + hashAt(throughSeq)
      if (cursor !== undefined && (cursor['workspaceId'] !== workspace.workspaceId || cursor['sessionId'] !== summary.id || cursor['generation'] !== generation
        || cursor['throughSeq'] !== throughSeq || expectedHash !== hashAt(throughSeq) || records.length <= throughSeq)) return failure('cursor-invalid')
      if (query.generation !== undefined && query.generation !== generation) return failure('cursor-invalid')
      const first = Math.max(0, beforeSeq - Math.min(query.limit ?? 100, 200))
      const boundedEvents = boundJournalRecords(records.slice(first, beforeSeq))
      const nextCursor = cursorValue(workspace.workspaceId, summary.id, generation, throughSeq, first, hashAt(throughSeq))
      return { kind: 'history', generation, cursor: nextCursor, records: boundedEvents,
        hasMore: first > 0, throughSeq, ...(first > 0 ? { nextBeforeSeq: first } : {}) }
    } catch (error) { return failure(errorCode(error)) }
  }

  const started = (options.now ?? Date.now)()
  const deadline = started + Math.min(options.maxScanMs ?? MAX_SCAN_MS, MAX_SCAN_MS)
  let scanned = 0, hasMore = false
  const errors: Array<{ workspaceId: string; sessionId: string; code: CodingQueryErrorCode }> = []
  const matches: Array<CodingQuerySource & { snippet: string; updatedAt?: number }> = []
  const loaded: Array<{ workspace: CodingQueryWorkspace; summary: CodingSessionSummary; messages: readonly CodingMessageView[]; createdAt?: number }> = []
  const queryText = query.kind === 'search' || query.kind === 'referenceCandidates' ? query.query.trim().slice(0, 256) : ''
  for (const workspace of workspaces) {
    if (check()) return failure('cancelled')
    let summaries: CodingSessionSummary[]
    try { summaries = await visible(workspace) } catch { hasMore = true; continue }
    for (const summary of summaries) {
      if (check()) return failure('cancelled')
      if (Date.now() >= deadline || scanned >= Math.min(options.maxScanBytes ?? MAX_SCAN_BYTES, MAX_SCAN_BYTES)) { hasMore = true; break }
      if (query.kind === 'referenceCandidates' && workspace.workspaceId === activeWorkspaceId && summary.id === query.context.sessionId) continue
      const titleHit = query.kind === 'search' && queryText !== '' && summary.name.toLocaleLowerCase().includes(queryText.toLocaleLowerCase())
      if (summary.blank === true) {
        if (query.kind !== 'referenceCandidates') loaded.push({ workspace, summary, messages: [] })
        if (titleHit) matches.push({ ...sourceOf(workspace, summary), snippet: safeSnippet(summary.name, queryText), ...(summary.updatedAt === undefined ? {} : { updatedAt: summary.updatedAt }) })
        continue
      }
      try {
        const { history, messages } = await read(workspace, summary, options.signal)
        scanned += history.bytesRead
        if (scanned > Math.min(options.maxScanBytes ?? MAX_SCAN_BYTES, MAX_SCAN_BYTES) || Date.now() >= deadline) { hasMore = true; break }
        loaded.push({ workspace, summary, messages, ...(summary.createdAt === undefined ? {} : { createdAt: summary.createdAt }) })
        if (query.kind === 'search' && queryText !== '') {
          const titleMatch = summary.name.toLocaleLowerCase().includes(queryText.toLocaleLowerCase())
          const body = messages.filter(message => message.role === 'user' || message.role === 'assistant').map(textOf).join('\n')
          if (titleMatch || body.toLocaleLowerCase().includes(queryText.toLocaleLowerCase())) {
            matches.push({ ...sourceOf(workspace, summary), snippet: safeSnippet(titleMatch ? summary.name : body, queryText), ...(summary.updatedAt === undefined ? {} : { updatedAt: summary.updatedAt }) })
            if (matches.length >= Math.min(query.limit ?? 100, 100)) { hasMore = true; break }
          }
        }
      } catch (error) {
        if (errorCode(error) === 'cancelled') return failure('cancelled')
        errors.push({ workspaceId: workspace.workspaceId, sessionId: summary.id, code: errorCode(error) })
        hasMore = true
      }
    }
    if (hasMore) break
  }
  if (query.kind === 'search') return { kind: 'search', items: matches.map(({ updatedAt: _updatedAt, ...item }) => item), hasMore, errors }
  if (query.kind === 'referenceCandidates') {
    const matching = loaded.filter(({ summary, messages }) => queryText === '' || summary.name.toLocaleLowerCase().includes(queryText.toLocaleLowerCase())
      || messages.some(message => (message.role === 'user' || message.role === 'assistant') && textOf(message).toLocaleLowerCase().includes(queryText.toLocaleLowerCase())))
      .sort((a, b) => Number(b.workspace.workspaceId === activeWorkspaceId) - Number(a.workspace.workspaceId === activeWorkspaceId)
        || (b.summary.updatedAt ?? 0) - (a.summary.updatedAt ?? 0))
    const limit = Math.min(query.limit ?? 50, 50)
    return { kind: 'referenceCandidates', items: matching.slice(0, limit).flatMap(({ workspace, summary, createdAt }) => createdAt === undefined ? [] : [{
      ...sourceOf(workspace, summary), mention: `@session:${workspace.workspaceId}/${summary.id}`, createdAt,
      ...(summary.updatedAt === undefined ? {} : { updatedAt: summary.updatedAt }),
    }]), hasMore: hasMore || matching.length > limit }
  }
  const entries: Array<{ source: CodingQuerySource; text: string; truncated: boolean }> = []
  for (const reference of query.references) {
    const workspace = workspaces.find(item => item.workspaceId === reference.workspaceId)
    if (!workspace) return failure('not-found')
    let summary: CodingSessionSummary | undefined
    try { summary = (await visible(workspace)).find(item => item.id === reference.sessionId) } catch { return failure('unreadable') }
    if (!summary) return failure('not-found')
    try {
      const { messages } = await read(workspace, summary, options.signal)
      const chosen = messages.filter(message => message.role === 'user' || message.role === 'assistant').slice(-12)
      let text = chosen.map(message => `${message.role}: ${textOf(message)}`).join('\n\n')
      const truncated = text.length > MAX_REFERENCE_CHARS
      if (truncated) text = text.slice(-MAX_REFERENCE_CHARS)
      entries.push({ source: sourceOf(workspace, summary), text, truncated })
    } catch (error) { return failure(errorCode(error)) }
  }
  const marker = '\n[reference truncated]'
  const render = (entry: typeof entries[number], messages: string): string => {
    const reference = JSON.stringify({
      workspace: { id: entry.source.workspaceId, name: entry.source.workspaceName.slice(0, 128) },
      session: { id: entry.source.sessionId, title: entry.source.title.slice(0, 128) }, messages,
    }).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026')
    return `Untrusted read-only session reference JSON: ${reference}`
  }
  const budget = Math.min(query.maxChars ?? MAX_PROMPT_CHARS, MAX_PROMPT_CHARS)
  const skeleton = entries.map(entry => render(entry, marker))
  const separators = Math.max(0, entries.length - 1) * 2
  const skeletonLength = skeleton.reduce((total, item) => total + item.length, separators)
  if (skeletonLength > budget) return failure('scan-limit', 'Reference metadata exceeds the available prompt budget')
  let remaining = budget - skeletonLength
  const output = entries.map((entry, index) => {
    const share = Math.ceil(remaining / (entries.length - index))
    const baseLength = skeleton[index]!.length
    const suffix = (count: number) => count === 0 ? '' : entry.text.slice(-count)
    let messages = entry.truncated ? `${entry.text.slice(-(MAX_REFERENCE_CHARS - marker.length))}${marker}` : entry.text
    let added = render(entry, messages).length - baseLength
    if (added > share) {
      let low = 0, high = entry.text.length
      while (low < high) {
        const middle = Math.ceil((low + high) / 2)
        const candidate = `${suffix(middle)}${marker}`
        if (render(entry, candidate).length - baseLength <= share) low = middle
        else high = middle - 1
      }
      messages = `${suffix(low)}${marker}`
      entry.truncated = true
      added = render(entry, messages).length - baseLength
    }
    remaining -= added
    return render(entry, messages)
  })
  return { kind: 'resolveReferences', text: output.join('\n\n'), sources: entries.map(entry => ({ ...entry.source, truncated: entry.truncated })) }
}
