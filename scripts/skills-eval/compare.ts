import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import type { L3Metrics } from './metrics.ts'
import type { CaseReport, Summary } from './run.ts'

interface RunFile {
  readonly schemaVersion: 1
  readonly summary: Summary
  readonly metrics?: L3Metrics
  readonly reports: readonly CaseReport[]
}

interface RunManifest {
  readonly variant?: string
  readonly model?: Record<string, unknown>
  readonly corpusSize?: number
}

export interface RunComparison {
  readonly baseDir: string
  readonly candidateDir: string
  readonly baseVariant?: string
  readonly candidateVariant?: string
  readonly sameModel: boolean
  readonly paired: number
  readonly bothPass: number
  readonly baseOnlyPass: number
  readonly candidateOnlyPass: number
  readonly neitherPass: number
  readonly basePassRate: number | null
  readonly candidatePassRate: number | null
  readonly lift: number | null
  readonly criticalPaired: number
  readonly criticalBaseHits: number
  readonly criticalCandidateHits: number
  readonly criticalLift: number | null
  readonly regressions: readonly string[]
  readonly improvements: readonly string[]
  readonly metricDelta: Record<string, number | null>
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

function readRun(directory: string): { run: RunFile; manifest: RunManifest } {
  const root = resolve(directory)
  const summaryPath = join(root, 'summary.json')
  if (!existsSync(summaryPath)) throw new Error(`missing ${summaryPath}`)
  return {
    run: readJson<RunFile>(summaryPath),
    manifest: existsSync(join(root, 'manifest.json')) ? readJson<RunManifest>(join(root, 'manifest.json')) : {},
  }
}

function valid(report: CaseReport): boolean {
  return report.error === undefined && report.invalid === undefined
}

function pass(report: CaseReport): boolean {
  return valid(report) && report.verdictMatched
}

function delta(candidate: number | null | undefined, base: number | null | undefined): number | null {
  return candidate === undefined || candidate === null || base === undefined || base === null ? null : candidate - base
}

export function compareRuns(baseDir: string, candidateDir: string): RunComparison {
  const base = readRun(baseDir)
  const candidate = readRun(candidateDir)
  const baseReports = new Map(base.run.reports.map(report => [`${report.caseId}:${report.trial}`, report]))
  const candidateReports = new Map(candidate.run.reports.map(report => [`${report.caseId}:${report.trial}`, report]))
  const keys = [...baseReports.keys()].filter(key => {
    if (!candidateReports.has(key)) return false
    const baseReport = baseReports.get(key)!
    const candidateReport = candidateReports.get(key)!
    return valid(baseReport) && valid(candidateReport)
  })
  let bothPass = 0
  let baseOnlyPass = 0
  let candidateOnlyPass = 0
  let neitherPass = 0
  let criticalPaired = 0
  let criticalBaseHits = 0
  let criticalCandidateHits = 0
  const regressions: string[] = []
  const improvements: string[] = []
  for (const key of keys) {
    const baseReport = baseReports.get(key)!
    const candidateReport = candidateReports.get(key)!
    const basePass = pass(baseReport)
    const candidatePass = pass(candidateReport)
    if (basePass && candidatePass) bothPass += 1
    else if (basePass) {
      baseOnlyPass += 1
      regressions.push(baseReport.caseId)
    } else if (candidatePass) {
      candidateOnlyPass += 1
      improvements.push(candidateReport.caseId)
    } else neitherPass += 1
    if (baseReport.critical === true || candidateReport.critical === true) {
      criticalPaired += 1
      if (basePass) criticalBaseHits += 1
      if (candidatePass) criticalCandidateHits += 1
    }
  }
  const paired = keys.length
  const basePassRate = paired === 0 ? null : (bothPass + baseOnlyPass) / paired
  const candidatePassRate = paired === 0 ? null : (bothPass + candidateOnlyPass) / paired
  const lift = basePassRate === null || candidatePassRate === null ? null : candidatePassRate - basePassRate
  const criticalBaseRate = criticalPaired === 0 ? null : criticalBaseHits / criticalPaired
  const criticalCandidateRate = criticalPaired === 0 ? null : criticalCandidateHits / criticalPaired
  const baseMetrics = base.run.metrics
  const candidateMetrics = candidate.run.metrics
  const metricDelta: Record<string, number | null> = {}
  for (const key of ['triggerRate', 'criticalRate', 'falseTriggerRate', 'falseTriggerWilsonUpper', 'recall32kRate', 'entryRate', 'totalTokens', 'turns', 'wallMs'] as const) {
    metricDelta[key] = delta(candidateMetrics?.[key], baseMetrics?.[key])
  }
  return {
    baseDir: resolve(baseDir),
    candidateDir: resolve(candidateDir),
    ...(base.manifest.variant === undefined ? {} : { baseVariant: base.manifest.variant }),
    ...(candidate.manifest.variant === undefined ? {} : { candidateVariant: candidate.manifest.variant }),
    sameModel: JSON.stringify(base.manifest.model ?? {}) === JSON.stringify(candidate.manifest.model ?? {}),
    paired,
    bothPass,
    baseOnlyPass,
    candidateOnlyPass,
    neitherPass,
    basePassRate,
    candidatePassRate,
    lift,
    criticalPaired,
    criticalBaseHits,
    criticalCandidateHits,
    criticalLift: criticalBaseRate === null || criticalCandidateRate === null ? null : criticalCandidateRate - criticalBaseRate,
    regressions: [...new Set(regressions)].sort(),
    improvements: [...new Set(improvements)].sort(),
    metricDelta,
  }
}

function human(comparison: RunComparison): string {
  const percent = (value: number | null): string => value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`
  return [
    `Skills eval compare: ${comparison.baseVariant ?? 'base'} -> ${comparison.candidateVariant ?? 'candidate'}`,
    `paired: ${comparison.paired}  pass: ${percent(comparison.basePassRate)} -> ${percent(comparison.candidatePassRate)}  lift: ${percent(comparison.lift)}`,
    `critical: ${comparison.criticalBaseHits}/${comparison.criticalPaired} -> ${comparison.criticalCandidateHits}/${comparison.criticalPaired}`,
    `cases: both ${comparison.bothPass}, base-only ${comparison.baseOnlyPass}, candidate-only ${comparison.candidateOnlyPass}, neither ${comparison.neitherPass}`,
    `regressions: ${comparison.regressions.join(', ') || '(none)'}`,
    `improvements: ${comparison.improvements.join(', ') || '(none)'}`,
    `model match: ${comparison.sameModel ? 'yes' : 'no'}`,
  ].join('\n')
}

function main(): void {
  const { values } = parseArgs({
    options: {
      base: { type: 'string' },
      candidate: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  })
  if (values.help) {
    console.log('Usage: pnpm skills:eval:compare --base <run-dir> --candidate <run-dir> [--json]')
    return
  }
  if (values.base === undefined || values.candidate === undefined) throw new Error('--base and --candidate are required')
  const comparison = compareRuns(values.base, values.candidate)
  console.log(values.json ? JSON.stringify(comparison, null, 2) : human(comparison))
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main()
