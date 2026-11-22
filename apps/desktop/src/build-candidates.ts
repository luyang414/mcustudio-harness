import { randomUUID } from 'node:crypto'
import type { BuildBackend, BuildCandidate, BuildPreparation } from '@agent-desktop/desktop-protocol'
import type { ProjectBuildConfig } from './project-config.js'

interface CandidateFacts {
  configId: string
  fingerprint: string
  selectedExecutable?: string
}

const candidateLifetimeMs = 5 * 60_000
const maxCandidates = 256

/** Candidate references belong to the active desktop Host and session. */
export class BuildCandidates {
  private context: string | undefined
  private generation = 0
  private readonly entries = new Map<string, CandidateFacts & { expiresAt: number }>()

  constructor(private readonly now = Date.now) {}

  useContext(context: string | undefined): void {
    if (context === this.context) return
    this.context = context
    this.generation += 1
    this.entries.clear()
  }

  issue(facts: CandidateFacts, view: Omit<BuildCandidate, 'id'>): BuildCandidate {
    const now = this.now()
    for (const [id, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(id)
    }
    if (this.entries.size >= maxCandidates) {
      const oldest = this.entries.keys().next().value
      if (oldest !== undefined) this.entries.delete(oldest)
    }
    const id = randomUUID()
    this.entries.set(id, { ...facts, expiresAt: now + candidateLifetimeMs })
    return { ...view, id }
  }

  isCurrent(generation: number): boolean {
    return generation === this.generation
  }

  take(id: string): (CandidateFacts & { generation: number }) | undefined {
    const entry = this.entries.get(id)
    this.entries.delete(id)
    if (entry === undefined || entry.expiresAt <= this.now()) return undefined
    const { expiresAt: _, ...facts } = entry
    return { ...facts, generation: this.generation }
  }
}

export function buildBackendFor(entry: ProjectBuildConfig['entryType']): BuildBackend {
  const backends = { makefile: 'makefile', 'keil-project': 'keil', 'cmake-project': 'cmake', 'iar-project': 'iar' } as const
  return backends[entry]
}

export function filterBuildEntries(entries: readonly ProjectBuildConfig[], backend?: BuildBackend): readonly ProjectBuildConfig[] {
  return backend === undefined ? entries : entries.filter(entry => backend === buildBackendFor(entry.entryType))
}

export function buildPreparation(entries: readonly BuildCandidate[]): BuildPreparation {
  const candidate = entries[0]
  if (candidate === undefined) return { status: 'unavailable', message: '未找到有效构建入口。' }
  if (entries.length === 1) return { status: 'ready', candidate }
  return { status: 'choose', entries }
}
