import type { BudgetUsage, CommandObservation, VerificationContext } from '../src/index.ts'

export interface ContextSeed {
  files?: Record<string, string>
  changed?: string[]
  commands?: Record<string, CommandObservation>
  budget?: BudgetUsage
  modelClaim?: { completionReported: boolean; text?: string }
  now?: number
}

export function makeContext(seed: ContextSeed = {}): VerificationContext {
  const files = seed.files ?? {}
  const changed = seed.changed ?? []
  return {
    readFile: (path) => files[path],
    hasChanged: (path) => changed.includes(path),
    changedFiles: changed,
    commandResult: (id) => seed.commands?.[id],
    budgetUsage: seed.budget ?? {},
    ...(seed.modelClaim === undefined ? {} : { modelClaim: seed.modelClaim }),
    now: () => seed.now ?? 1_700_000_000_000,
  }
}
