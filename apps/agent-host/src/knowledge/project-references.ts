import { lstatSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { workspaceRealPath } from '@agent-desktop/agent-host/workspace-identity'
import { readProjectKnowledgeLock, type KnowledgeProjectLock } from './project-lock.js'
import type { KnowledgeReference, KnowledgeReferencePin, KnowledgeSkillStore } from './skill-store.js'

export function syncProjectKnowledgeReference(store: KnowledgeSkillStore, projectRoot: string, pendingSessionTarget?: string): KnowledgeProjectLock {
  let lock: KnowledgeProjectLock | undefined
  const root = workspaceRealPath(projectRoot)
  store.reconcileReference('project', join(root, 'mcustudio.json'), () => {
    lock = readProjectKnowledgeLock(root)
    return lock.sourceMissing === true || lock.status === 'invalid' ? undefined : lock.skills
  }, pendingSessionTarget)
  if (lock === undefined) throw new Error('Project knowledge lock could not be read')
  return lock
}

export function registeredProjectKnowledgeReferences(store: KnowledgeSkillStore): void {
  for (const row of store.references()) {
    if (row.kind !== 'project' || basename(row.target) !== 'mcustudio.json') continue
    const root = dirname(row.target)
    const real = workspaceRealPath(root)
    const registered = resolve(root)
    if (process.platform === 'win32' ? real.toLowerCase() !== registered.toLowerCase() : real !== registered) continue
    syncProjectKnowledgeReference(store, root)
  }
}

export interface OfflineProjectKnowledgeReference {
  readonly opId: string
  readonly projectRoot: string
  readonly pins: readonly KnowledgeReferencePin[]
}

function offlineProject(row: KnowledgeReference): OfflineProjectKnowledgeReference | undefined {
  if (row.kind !== 'project' || basename(row.target) !== 'mcustudio.json') return undefined
  const projectRoot = dirname(row.target)
  try {
    const item = lstatSync(projectRoot)
    if (item.isDirectory() || item.isSymbolicLink()) return undefined
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'ENODEV') return undefined
  }
  return { opId: row.opId, projectRoot, pins: row.pins }
}

export function offlineProjectKnowledgeReferences(store: KnowledgeSkillStore): readonly OfflineProjectKnowledgeReference[] {
  return store.references().flatMap(row => offlineProject(row) ?? [])
}

export function forgetOfflineProjectKnowledgeReference(
  store: KnowledgeSkillStore,
  opId: string,
  expected?: OfflineProjectKnowledgeReference,
): boolean {
  return store.forgetProjectReference(opId, row => {
    const latest = offlineProject(row)
    return latest !== undefined && (expected === undefined || JSON.stringify(latest) === JSON.stringify(expected))
  })
}
