import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { readCodingSessionEntries, sessionFileFor } from '../coding-session-catalog.js'
import { parseKnowledgeSnapshot, readKnowledgeSnapshotFromSessionFile, type KnowledgeSnapshot } from './project-lock.js'
import type { KnowledgeSkillStore } from './skill-store.js'

const BINDING_FORMAT = 'mcu-session-knowledge-binding/0.1'

function bindingName(sessionId: string): string {
  return `${createHash('sha256').update(sessionId, 'utf8').digest('hex').slice(0, 32)}.json`
}

function bindingFile(stateRoot: string, sessionId: string): string {
  return join(stateRoot, 'config', 'knowledge-bindings', bindingName(sessionId))
}

function sessionSourceFile(stateRoot: string, first: string, second: string, name: string): string | undefined {
  try {
    const parent = join(stateRoot, first)
    const directory = join(parent, second)
    const file = join(directory, name)
    if (lstatSync(parent).isDirectory() && lstatSync(directory).isDirectory() && lstatSync(file).isFile()) return file
  } catch { /* Missing or unreadable evidence is left pending. */ }
  return undefined
}

export function readStoredKnowledgeBinding(stateRoot: string, sessionId: string): KnowledgeSnapshot | undefined {
  const file = sessionSourceFile(stateRoot, 'config', 'knowledge-bindings', bindingName(sessionId))
  if (file === undefined) return undefined
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      const record = raw as Record<string, unknown>
      if (record['format'] === BINDING_FORMAT && record['sessionId'] === sessionId) return parseKnowledgeSnapshot(record['snapshot'])
    }
  } catch { /* A damaged sidecar falls back to the JSONL snapshot. */ }
  return undefined
}

export function writeStoredKnowledgeBinding(stateRoot: string, sessionId: string, snapshot: KnowledgeSnapshot): void {
  const file = bindingFile(stateRoot, sessionId)
  const directory = dirname(file)
  const config = dirname(directory)
  mkdirSync(config, { recursive: true })
  if (!lstatSync(config).isDirectory()) throw new Error('Knowledge binding config directory is invalid')
  mkdirSync(directory, { recursive: true })
  if (!lstatSync(directory).isDirectory()) throw new Error('Knowledge binding directory is invalid')
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify({ format: BINDING_FORMAT, sessionId, snapshot }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    renameSync(temporary, file)
  } catch (error) {
    try { rmSync(temporary, { force: true }) } catch { /* Preserve the original failure. */ }
    throw error
  }
}

export function removeStoredKnowledgeBinding(stateRoot: string, sessionId: string): void {
  rmSync(bindingFile(stateRoot, sessionId), { force: true })
}

export function reconcileSessionKnowledgeReferences(store: KnowledgeSkillStore, stateRoot: string, sessionIds?: Iterable<string>): void {
  const agentDir = join(stateRoot, 'agent')
  const pending = store.references().filter(row => {
    const name = basename(row.target)
    return row.kind === 'session' && row.status === 'pending' && /^[\da-f]{16}\.jsonl$/u.test(name)
      && row.target === resolve(agentDir, 'sessions', name)
  })
  if (pending.length === 0) return
  let ids = sessionIds
  if (ids === undefined) {
    try { ids = readCodingSessionEntries(stateRoot).map(entry => entry.id) }
    catch { ids = [] } // A registered JSONL can still prove itself without the index.
  }
  const byFile = new Map([...ids].map(id => [resolve(sessionFileFor(agentDir, id)), id]))
  for (const row of pending) {
    const name = basename(row.target)
    store.reconcileReference('session', row.target, () => {
      const id = byFile.get(row.target)
      const file = sessionSourceFile(stateRoot, 'agent', 'sessions', name)
      const snapshot = (id === undefined ? undefined : readStoredKnowledgeBinding(stateRoot, id))
        ?? (file === undefined ? undefined : readKnowledgeSnapshotFromSessionFile(file).snapshot)
      return snapshot?.skills
    })
  }
}
