import type { CodingKnowledgeBindingView } from '@agent-desktop/desktop-protocol'
import { removeStoredKnowledgeBinding } from './session-binding.js'
import type { KnowledgeSnapshot } from './project-lock.js'
import type { KnowledgeSkillStore } from './skill-store.js'
import type { ClockInputs } from './view-reader.js'

export class SessionKnowledgeRuntime {
  view: CodingKnowledgeBindingView | undefined
  snapshot: KnowledgeSnapshot | undefined
  legacySnapshot: KnowledgeSnapshot | undefined
  leaseProblem: string | undefined
  clock: ClockInputs | undefined
  private lease: (() => void) | undefined

  constructor(private readonly stateRoot: string) {}

  replaceTurnLease(release: () => void): void {
    this.releaseTurnLease()
    this.lease = release
  }

  releaseTurnLease(): void {
    const release = this.lease
    this.lease = undefined
    try { release?.() } catch { /* A stale lease is harmless; uninstall fails closed. */ }
  }

  removeStored(sessionId: string, file: string, store: KnowledgeSkillStore | undefined): void {
    removeStoredKnowledgeBinding(this.stateRoot, sessionId)
    store?.removeReference(file, 'session')
  }
}
