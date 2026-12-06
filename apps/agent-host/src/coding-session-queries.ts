import { createHash } from 'node:crypto'
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { boundJournalRecords, journalRecordIdentity, journalRecordText, journalUserText, projectJournalMessages, RECORD_CONTENT_PAGE_CHARS, type CodingJournalRecord, type CodingMessageView, type CodingQuery, type CodingQueryErrorCode, type CodingQueryResult, type CodingQuerySource, type CodingSessionSummary } from '@mcustudio/desktop-protocol'
import { HistoryReadError, readHostSessionHistory, type HostSessionHistory } from '@mcustudio/runtime-pi'
import { SemanticEventStore } from '@mcustudio/event-store'
import { projectCodingMessages, restoreModelRetries } from './coding-messages.js'
import { sessionFileFor, readCodingSessionEntries } from './coding-session-catalog.js'
import { ATTACHMENT_METADATA, restoreAttachmentMetadata, restoreLegacyImageMetadata } from './coding-attachments.js'
import { neutralizeReservedMarkers } from '@mcustudio/runtime-pi'
import { MAX_PROMPT_CHARS } from '@mcustudio/desktop-protocol'
import { ValidatedHistoryCache } from './history-cache.js'
import { assertStateRootPath } from './state-root.js'
import { readTurnChangesMarkers, TURN_CHANGES_METADATA, turnChangesOwner } from './turn-changes-store.js'

export interface CodingQueryWorkspace { readonly workspaceId: string; readonly workspaceName: string; readonly workspaceRoot: string; readonly stateRoot: string }
const stateRootOf = (workspace: CodingQueryWorkspace): string => assertStateRootPath(workspace.stateRoot)
export interface CodingQueryOptions {
  readonly signal?: AbortSignal
  readonly maxScanBytes?: number
  readonly maxScanMs?: number
  readonly now?: () => number
}
const MAX_SCAN_BYTES = 32 * 1024 * 1024
const MAX_SCAN_MS = 5000
const MAX_HISTORY_BYTES = 64 * 1024 * 1024
const HISTORY_CACHE_BYTES = 32 * 1024 * 1024
const MAX_INDEX_BYTES = 1024 * 1024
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
  const stateRoot = stateRootOf(workspace)
  for (const path of [stateRoot, join(stateRoot, 'config'), join(stateRoot, 'config', 'sessions.json'),
    join(stateRoot, 'agent'), join(stateRoot, 'agent', 'sessions'), join(stateRoot, 'events')]) {
    if (existsSync(path)) ensureWorkspacePath(stateRoot, path)
  }
  const indexFile = join(stateRoot, 'config', 'sessions.json')
  if (existsSync(indexFile) && statSync(indexFile).size > MAX_INDEX_BYTES) throw new HistoryReadError('scan-limit')
  const entries = readCodingSessionEntries(stateRoot)
  const stat = statSync(existsSync(indexFile) ? indexFile : workspace.workspaceRoot)
  const fallback = Math.max(1, Math.trunc(stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs))
  return entries.map(entry => ({ ...entry, createdAt: entry.createdAt ?? fallback, updatedAt: entry.updatedAt ?? entry.createdAt ?? fallback,
    blank: lstatSync(sessionFileFor(join(stateRoot, 'agent'), entry.id), { throwIfNoEntry: false }) === undefined }))
}
async function readHistory(workspace: CodingQueryWorkspace, summary: CodingSessionSummary, signal: AbortSignal | undefined, maxBytes: number) {
  if (signal?.aborted === true) throw new HistoryReadError('cancelled')
  const stateRoot = stateRootOf(workspace)
  const file = sessionFileFor(join(stateRoot, 'agent'), summary.id)
  ensureWorkspacePath(stateRoot, file)
  const stat = statSync(file, { bigint: true })
  if (stat.size > BigInt(maxBytes)) throw new HistoryReadError('scan-limit')
  const fingerprint = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
  return historyCache.get(file, fingerprint, () => readHostSessionHistory(file, { ...(signal === undefined ? {} : { signal }), maxBytes }),
    history => history.bytesRead * 2 + history.branch.length * 256)
}
function messagesFromHistory(history: HostSessionHistory, retries: ReadonlyMap<string, NonNullable<CodingMessageView['retry']>> = new Map(), fullText = false) {
  const metadata = restoreAttachmentMetadata(history.branch.filter(entry => entry.type === 'custom' && entry.customType === ATTACHMENT_METADATA).map(entry => entry.type === 'custom' ? entry.data : undefined))
  restoreLegacyImageMetadata(history.messages, metadata)
  return projectCodingMessages(history.messages, undefined, false, [], metadata, retries, true, undefined, fullText)
}
function summaryFromHistory(summary: CodingSessionSummary, history: HostSessionHistory): CodingSessionSummary {
  const createdAt = history.createdAt !== undefined && Number.isSafeInteger(history.createdAt) && history.createdAt > 0 ? history.createdAt : summary.createdAt
  const updatedAt = history.messages.reduce<number | undefined>((latest, entry) => {
    if (entry.message.role !== 'user' && entry.message.role !== 'assistant') return latest
    const value = typeof entry.message.timestamp === 'number' ? entry.message.timestamp : Date.parse(entry.timestamp ?? '')
    return Number.isSafeInteger(value) && value > 0 ? Math.max(latest ?? 0, value) : latest
  }, undefined) ?? createdAt
  return { ...summary, ...(createdAt === undefined ? {} : { createdAt }), ...(updatedAt === undefined ? {} : { updatedAt }), blank: history.messages.length === 0 }
}
function errorCode(error: unknown): CodingQueryErrorCode {
  const code = (error as { code?: unknown })?.code
  return code === 'unreadable' || code === 'invalid-log' || code === 'scan-limit' || code === 'cancelled' ? code : 'unreadable'
}
function cursorValue(workspaceId: string, sessionId: string, generation: string, throughSeq: number, beforeSeq: number, prefixHash: string) {
  return token({ workspaceId, sessionId, generation, throughSeq, beforeSeq, prefixHash })
}
// Independent caps on estimated retained data; large histories can still be read uncached.
const historyIndexes = new ValidatedHistoryCache<{ records: readonly CodingJournalRecord[]; prefixHashes: readonly string[] }>(256, HISTORY_CACHE_BYTES)
const historyCache = new ValidatedHistoryCache<HostSessionHistory>(256, HISTORY_CACHE_BYTES)

export async function queryCodingSessions(workspaces: readonly CodingQueryWorkspace[], query: CodingQuery, options: CodingQueryOptions = {}): Promise<CodingQueryResult> {
  const check = () => options.signal?.aborted === true
  if (check()) return failure('cancelled')
  const activeWorkspaceId = query.context.workspaceId
  if (query.kind === 'skills') return { kind: 'error', code: 'unavailable', message: 'Skills are available only from the active Pi resource loader' }
  const now = options.now ?? Date.now
  const deadline = now() + Math.min(options.maxScanMs ?? MAX_SCAN_MS, MAX_SCAN_MS)
  const scanByteLimit = query.kind === 'history' || query.kind === 'recordContent' ? MAX_HISTORY_BYTES : MAX_SCAN_BYTES
  const maxScanBytes = Math.max(0, Math.trunc(Math.min(options.maxScanBytes ?? scanByteLimit, scanByteLimit)))
  let scanned = 0
  const checkBudget = () => {
    if (check()) throw new HistoryReadError('cancelled')
    if (now() >= deadline) throw new HistoryReadError('scan-limit')
  }
  const loadHistory = async (workspace: CodingQueryWorkspace, summary: CodingSessionSummary) => {
    checkBudget()
    const history = await readHistory(workspace, summary, options.signal, maxScanBytes - scanned)
    scanned += history.bytesRead
    checkBudget()
    return history
  }
  if (query.kind === 'history' || query.kind === 'recordContent') {
    const workspace = workspaces.find(item => item.workspaceId === (query.kind === 'history' ? query.workspaceId ?? activeWorkspaceId : activeWorkspaceId))
    if (!workspace) return failure('not-found')
    let summaries: CodingSessionSummary[]
    try { checkBudget(); summaries = await visible(workspace) } catch (error) { return failure(error instanceof HistoryReadError ? error.code : 'not-found') }
    const summary = summaries.find(item => item.id === (query.kind === 'history' ? query.sessionId ?? query.context.sessionId : query.context.sessionId))
    if (!summary) return failure('not-found')
    try {
      const cursor = query.kind !== 'history' || query.cursor === undefined ? undefined : untoken(query.cursor)
      if (query.kind === 'history' && query.cursor !== undefined && cursor === undefined) return failure('cursor-invalid')
      // Pi may not have created a file for a registered blank session yet.
      if (summary.blank === true && lstatSync(sessionFileFor(join(stateRootOf(workspace), 'agent'), summary.id), { throwIfNoEntry: false }) === undefined) {
        if (query.kind !== 'history') return failure('not-found')
        const prefix = createHash('sha256').digest('hex')
        const generation = `empty:${prefix}`
        const nextCursor = cursorValue(workspace.workspaceId, summary.id, generation, -1, 0, prefix)
        if ((query.generation !== undefined && query.generation !== generation)
          || (query.cursor !== undefined && query.cursor !== nextCursor)
          || (query.throughSeq !== undefined && query.throughSeq !== -1)
          || (query.beforeSeq !== undefined && query.beforeSeq !== 0)) return failure('cursor-invalid')
        return { kind: 'history', generation, cursor: nextCursor, records: [], hasMore: false, throughSeq: -1 }
      }
      const history = await loadHistory(workspace, summary)
      const eventRoot = join(stateRootOf(workspace), 'events')
      const eventDir = join(eventRoot, summary.id)
      if (existsSync(eventDir)) ensureWorkspacePath(stateRootOf(workspace), eventDir)
      const retryEvents = existsSync(eventDir) ? SemanticEventStore.open(eventRoot).read(summary.id) : []
      const retries = restoreModelRetries(retryEvents)
      const retryHash = createHash('sha256').update(JSON.stringify([...retries])).digest('hex')
      const owner = turnChangesOwner(workspace.workspaceId, workspace.workspaceRoot)
      const signature = history.contentHash + ':' + retryHash + ':' + owner
      const cacheKey = stateRootOf(workspace) + '\0' + summary.id
      let index = historyIndexes.find(cacheKey, signature)
      if (index === undefined) {
        const markers = history.branch.flatMap(entry => entry.type === 'custom' && entry.customType === TURN_CHANGES_METADATA ? [entry.data] : [])
        const changes = readTurnChangesMarkers(markers, owner, summary.id)
        const records = projectJournalMessages(messagesFromHistory(history, retries, true),
          undefined, { changesByTurnId: new Set(changes.keys()) })
        const prefixHashes: string[] = []
        const hash = createHash('sha256')
        let weight = 0
        for (const row of records) {
          const event = JSON.stringify(row.event)
          hash.update(event).update('\0')
          weight += event.length * 2 + 256
          prefixHashes.push(hash.copy().digest('hex'))
        }
        index = { records, prefixHashes }
        historyIndexes.store(cacheKey, signature, index, weight)
      }
      const records = index.records
      if (query.kind === 'recordContent') {
        const record = records[query.seq]
        if (record === undefined) return failure('not-found')
        if (journalRecordIdentity(record) !== query.recordId) return failure('cursor-invalid')
        const text = query.userTextOnly === true ? journalUserText(record) : journalRecordText(record)
        if (text === undefined) return failure('invalid-query')
        const revision = createHash('sha256').update(query.recordId).update('\0').update(text).digest('hex')
        const offset = query.offset ?? 0, limit = query.limit ?? RECORD_CONTENT_PAGE_CHARS
        if (query.revision !== undefined && query.revision !== revision) return failure('cursor-invalid')
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length || !Number.isSafeInteger(limit) || limit < 1 || limit > RECORD_CONTENT_PAGE_CHARS
          || offset > 0 && query.revision === undefined) return failure('invalid-query')
        const splitsPair = (at: number) => at > 0 && at < text.length && /[\uD800-\uDBFF]/u.test(text[at - 1]!) && /[\uDC00-\uDFFF]/u.test(text[at]!)
        if (splitsPair(offset)) return failure('invalid-query')
        let end = Math.min(text.length, offset + limit)
        if (splitsPair(end)) end--
        if (end === offset && offset < text.length) return failure('invalid-query', 'Page limit cannot hold the next character')
        const hasMore = end < text.length
        checkBudget()
        return { kind: 'recordContent', seq: query.seq, recordId: query.recordId, revision, text: text.slice(offset, end), offset, totalChars: text.length, hasMore,
          ...(hasMore ? { nextOffset: end } : {}) }
      }
      const hashAt = (throughSeq: number) => throughSeq < 0 ? createHash('sha256').digest('hex') : index!.prefixHashes[throughSeq]!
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

  let hasMore = false
  let scanLimited = false
  let readErrors = false
  const errors: Array<{ workspaceId: string; sessionId: string; code: CodingQueryErrorCode }> = []
  const matches: Array<CodingQuerySource & { snippet: string; updatedAt?: number }> = []
  const loaded: Array<{ workspace: CodingQueryWorkspace; summary: CodingSessionSummary; createdAt?: number }> = []
  const queryText = query.kind === 'search' || query.kind === 'referenceCandidates' ? query.query.trim().slice(0, 256) : ''
  const matchLimit = query.kind === 'search' ? Math.min(query.limit ?? 100, 100) : 0
  if (query.kind === 'search' && queryText === '') return { kind: 'search', items: [], hasMore: false, errors: [], scanLimited, readErrors }
  scan: for (const workspace of query.kind === 'resolveReferences' ? [] : workspaces) {
    if (check()) return failure('cancelled')
    let summaries: CodingSessionSummary[]
    try { checkBudget(); summaries = await visible(workspace) }
    catch (error) {
      const code = errorCode(error)
      if (code === 'cancelled') return failure('cancelled')
      if (code === 'scan-limit') scanLimited = true
      else readErrors = true
      if (now() >= deadline) break
      continue
    }
    for (const summary of summaries) {
      if (check()) return failure('cancelled')
      if (now() >= deadline || scanned >= maxScanBytes) { scanLimited = true; break scan }
      if (query.kind === 'referenceCandidates' && workspace.workspaceId === activeWorkspaceId && summary.id === query.context.sessionId) continue
      const titleHit = query.kind === 'search' && queryText !== '' && summary.name.toLocaleLowerCase().includes(queryText.toLocaleLowerCase())
      if (summary.blank === true) {
        if (titleHit) {
          if (matches.length >= matchLimit) { hasMore = true; break scan }
          matches.push({ ...sourceOf(workspace, summary), snippet: safeSnippet(summary.name, queryText), ...(summary.updatedAt === undefined ? {} : { updatedAt: summary.updatedAt }) })
        }
        continue
      }
      try {
        const history = await loadHistory(workspace, summary)
        const messages = messagesFromHistory(history, undefined, false)
        const restoredSummary = summaryFromHistory(summary, history)
        if (query.kind === 'referenceCandidates') {
          if (restoredSummary.blank !== true && (queryText === '' || summary.name.toLocaleLowerCase().includes(queryText.toLocaleLowerCase())
            || messages.some(message => textOf(message).toLocaleLowerCase().includes(queryText.toLocaleLowerCase())))) {
            loaded.push({ workspace, summary: restoredSummary, ...(restoredSummary.createdAt === undefined ? {} : { createdAt: restoredSummary.createdAt }) })
          }
        }
        if (query.kind === 'search') {
          const body = messages.filter(message => message.role === 'user' || message.role === 'assistant').map(textOf).join('\n')
          if (titleHit || body.toLocaleLowerCase().includes(queryText.toLocaleLowerCase())) {
            if (matches.length >= matchLimit) { hasMore = true; break scan }
            matches.push({ ...sourceOf(workspace, restoredSummary), snippet: safeSnippet(titleHit ? summary.name : body, queryText), ...(restoredSummary.updatedAt === undefined ? {} : { updatedAt: restoredSummary.updatedAt }) })
          }
        }
      } catch (error) {
        const code = errorCode(error)
        if (code === 'cancelled') return failure('cancelled')
        if (errors.length < 100) errors.push({ workspaceId: workspace.workspaceId, sessionId: summary.id, code })
        if (code === 'scan-limit') scanLimited = true
        else readErrors = true
      }
    }
  }
  if (query.kind === 'search') return { kind: 'search', items: matches.map(({ updatedAt: _updatedAt, ...item }) => item), hasMore: hasMore || scanLimited || readErrors, errors, scanLimited, readErrors }
  if (query.kind === 'referenceCandidates') {
    const matching = loaded.sort((a, b) => Number(b.workspace.workspaceId === activeWorkspaceId) - Number(a.workspace.workspaceId === activeWorkspaceId)
        || (b.summary.updatedAt ?? 0) - (a.summary.updatedAt ?? 0))
    const limit = Math.min(query.limit ?? 50, 50)
    return { kind: 'referenceCandidates', items: matching.slice(0, limit).flatMap(({ workspace, summary, createdAt }) => createdAt === undefined ? [] : [{
      ...sourceOf(workspace, summary), mention: `@session:${workspace.workspaceId}/${summary.id}`, createdAt,
      ...(summary.updatedAt === undefined ? {} : { updatedAt: summary.updatedAt }),
    }]), hasMore: scanLimited || readErrors || matching.length > limit }
  }
  const entries: Array<{ source: CodingQuerySource; text: string; truncated: boolean }> = []
  for (const reference of query.references) {
    const workspace = workspaces.find(item => item.workspaceId === reference.workspaceId)
    if (!workspace) return failure('not-found')
    let summary: CodingSessionSummary | undefined
    try { checkBudget(); summary = (await visible(workspace)).find(item => item.id === reference.sessionId) } catch (error) { return failure(errorCode(error)) }
    if (!summary) return failure('not-found')
    try {
      const messages = messagesFromHistory(await loadHistory(workspace, summary), undefined, false)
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
