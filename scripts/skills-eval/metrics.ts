import type { CaseReport, EvalCase } from './run.ts'

export interface L3Metrics {
  readonly positiveTrials: number
  readonly positiveHits: number
  readonly triggerRate: number | null
  readonly criticalTrials: number
  readonly criticalHits: number
  readonly criticalRate: number | null
  readonly negativeScenarios: number
  readonly negativeHits: number
  readonly falseTriggerRate: number | null
  readonly falseTriggerWilsonUpper: number | null
  readonly recall32kTrials: number
  readonly recall32kHits: number
  readonly recall32kRate: number | null
  readonly entryTrials: number
  readonly entryHits: number
  readonly entryRate: number | null
  readonly directHits: number
  readonly searchHits: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly totalTokens: number
  readonly turns: number
  readonly wallMs: number
}

function ratio(hits: number, total: number): number | null {
  return total === 0 ? null : hits / total
}

/** One-sided 95% Wilson upper bound; null for an empty sample. */
export function wilsonUpper(hits: number, total: number): number | null {
  if (total === 0) return null
  const z = 1.6448536269514722
  const p = hits / total
  const denominator = 1 + (z * z) / total
  const centre = p + (z * z) / (2 * total)
  const spread = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total)
  return Math.min(1, (centre + spread) / denominator)
}

function loadedNames(report: CaseReport): Set<string> {
  return new Set(report.loadedSkills.map(skill => skill.name))
}

function discoveredNames(item: EvalCase, report: CaseReport): Set<string> {
  const loaded = loadedNames(report)
  const searched = new Set(report.searches.flatMap(search => search.matches))
  if (item.expect?.skills?.via === 'search') return searched
  if (item.expect?.skills?.via === 'either') return new Set([...loaded, ...searched])
  return loaded
}

function isPositive(item: EvalCase): boolean {
  return (item.expect?.skills?.anyOf?.length ?? 0) > 0 || (item.expect?.skills?.required?.length ?? 0) > 0
}

function isNegative(item: EvalCase): boolean {
  return (item.expect?.skills?.forbidden?.length ?? 0) > 0
}

function positiveHit(item: EvalCase, report: CaseReport): boolean {
  const names = discoveredNames(item, report)
  const required = item.expect?.skills?.required ?? []
  if (required.length > 0) return required.every(name => names.has(name))
  const anyOf = item.expect?.skills?.anyOf ?? []
  return anyOf.some(name => names.has(name))
}

export function computeL3Metrics(reports: readonly CaseReport[], cases: readonly EvalCase[]): L3Metrics {
  const byId = new Map(cases.map(item => [item.id ?? '', item]))
  let positiveTrials = 0
  let positiveHits = 0
  let criticalTrials = 0
  let criticalHits = 0
  let recall32kTrials = 0
  let recall32kHits = 0
  let entryTrials = 0
  let entryHits = 0
  let directHits = 0
  let searchHits = 0
  let inputTokens = 0
  let outputTokens = 0
  let totalTokens = 0
  let turns = 0
  let wallMs = 0
  const negativeCases = new Map<string, { readonly item: EvalCase; hit: boolean }>()

  for (const report of reports) {
    const item = byId.get(report.caseId)
    if (item === undefined) continue
    // Provider / runner 失败不是模型行为证据；整条报告不进入 metrics。
    if (report.invalid !== undefined || report.error !== undefined) continue
    inputTokens += report.metrics.inputTokens ?? 0
    outputTokens += report.metrics.outputTokens ?? 0
    totalTokens += report.metrics.totalTokens ?? 0
    turns += report.metrics.turns ?? 0
    wallMs += report.metrics.wallMs ?? 0
    if (isPositive(item)) {
      positiveTrials += 1
      const hit = positiveHit(item, report)
      if (hit) {
        positiveHits += 1
        if (report.searches.length > 0) searchHits += 1
        else directHits += 1
      }
      if (item.catalog === '32k') {
        recall32kTrials += 1
        if (hit) recall32kHits += 1
      }
    }
    if (item.critical === true) {
      criticalTrials += 1
      if (report.verdictMatched) criticalHits += 1
    }
    if (isNegative(item)) {
      const previous = negativeCases.get(report.caseId)
      const names = discoveredNames(item, report)
      const hit = (item.expect?.skills?.forbidden ?? []).some(name => names.has(name))
      negativeCases.set(report.caseId, { item, hit: hit || previous?.hit === true })
    }
    const entry = item.expect?.entry?.readSkill ?? []
    if (entry.length > 0) {
      entryTrials += 1
      const names = loadedNames(report)
      const ordered = !report.reasons.some(reason => reason.startsWith('entry:'))
      if (ordered && entry.every(name => names.has(name))) entryHits += 1
    }
  }

  const negativeScenarios = negativeCases.size
  const negativeHits = [...negativeCases.values()].filter(value => value.hit).length
  return {
    positiveTrials,
    positiveHits,
    triggerRate: ratio(positiveHits, positiveTrials),
    criticalTrials,
    criticalHits,
    criticalRate: ratio(criticalHits, criticalTrials),
    negativeScenarios,
    negativeHits,
    falseTriggerRate: ratio(negativeHits, negativeScenarios),
    falseTriggerWilsonUpper: wilsonUpper(negativeHits, negativeScenarios),
    recall32kTrials,
    recall32kHits,
    recall32kRate: ratio(recall32kHits, recall32kTrials),
    entryTrials,
    entryHits,
    entryRate: ratio(entryHits, entryTrials),
    directHits,
    searchHits,
    inputTokens,
    outputTokens,
    totalTokens,
    turns,
    wallMs,
  }
}
