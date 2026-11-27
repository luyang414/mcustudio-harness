import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { gatesFor } from './live-suite.ts'
import type { L3Metrics } from './metrics.ts'
import type { Summary } from './run.ts'

const DEFAULT_ROOT = join('.cache', 'skills-eval')
const CORE_SUITES = new Set(['l3a-positive', 'l3a-negative', 'l3b', 'l3c', 'l3d'])

interface ManifestFile {
  readonly mode?: string
  readonly runId?: string
  readonly generatedAt?: string
  readonly variant?: string
  readonly trials?: number
  readonly corpusSize?: number
  readonly status?: string
  readonly model?: { readonly modelId?: string; readonly providerId?: string }
  readonly skillRoot?: string
  readonly runnerHash?: string
}

interface SummaryFile {
  readonly summary?: Summary
  readonly metrics?: L3Metrics
}

export interface ProgressRun {
  readonly modelId: string
  readonly suite: string
  readonly variant: string
  readonly trials: number
  readonly expected: number
  readonly done: number
  readonly passed: number
  readonly failed: number
  readonly vetoed: number
  readonly invalid: number
  readonly status: string
  readonly gates: Record<string, boolean | null> | null
  readonly path: string
  readonly generatedAt?: string
  readonly runId?: string
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function walk(root: string, depth: number, visit: (directory: string) => void): void {
  if (depth > 8) return
  visit(root)
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name === '.git') continue
    walk(join(root, entry.name), depth + 1, visit)
  }
}

function reportFiles(directory: string): readonly string[] {
  const reports = join(directory, 'reports')
  return existsSync(reports) ? readdirSync(reports).filter(file => file.endsWith('.json')) : []
}

function countReports(directory: string): number {
  return reportFiles(directory).length
}

interface ReportStats {
  readonly passed: number
  readonly failed: number
  readonly vetoed: number
  readonly invalid: number
  readonly empty: boolean
}

function reportStats(directory: string): ReportStats {
  const files = reportFiles(directory)
  let passed = 0
  let failed = 0
  let vetoed = 0
  let invalid = 0
  let empty = files.length > 0
  for (const file of files) {
    const report = recordOf(readJson(join(directory, 'reports', file)))
    const metrics = recordOf(report['metrics'])
    const evidence = recordOf(report['evidence'])
    const zero = (number(metrics['totalTokens']) ?? 0) === 0
      && (typeof evidence['finalText'] !== 'string' || evidence['finalText'] === '')
    if (!zero) empty = false
    if (report['invalid'] !== undefined || report['error'] !== undefined || zero) {
      invalid += 1
    } else if (report['evaluatorVerdict'] === 'pass') {
      passed += 1
    } else {
      failed += 1
      if (report['evaluatorVerdict'] === 'veto') vetoed += 1
    }
  }
  return { passed, failed, vetoed, invalid, empty }
}

function runAt(directory: string): ProgressRun | undefined {
  const manifestPath = join(directory, 'manifest.json')
  const summaryPath = join(directory, 'summary.json')
  const hasManifest = existsSync(manifestPath)
  const hasSummary = existsSync(summaryPath)
  const reportCount = countReports(directory)
  if (!hasManifest && !hasSummary && reportCount === 0) return undefined

  const manifest = hasManifest ? recordOf(readJson(manifestPath)) as ManifestFile : {}
  const summaryFile = hasSummary ? recordOf(readJson(summaryPath)) as SummaryFile : {}
  const summary = summaryFile.summary
  const metrics = summaryFile.metrics
  const trials = number(manifest.trials) ?? 1
  const corpusSize = number(manifest.corpusSize) ?? number(summary?.total) ?? reportCount
  const expected = corpusSize * trials
  const done = summary === undefined ? reportCount : summary.total
  const stats = reportStats(directory)
  const empty = stats.empty
  const invalid = empty ? done : (number(summary?.invalid) ?? stats.invalid)
  const passed = empty ? 0 : (summary?.passed ?? stats.passed)
  const failed = empty ? 0 : (summary?.failed ?? stats.failed)
  const vetoed = empty ? 0 : (summary?.vetoed ?? stats.vetoed)
  const model = manifest.model
  return {
    modelId: typeof model?.modelId === 'string' && model.modelId !== '' ? model.modelId : 'unknown',
    suite: basename(directory),
    variant: typeof manifest.variant === 'string' ? manifest.variant : 'unknown',
    trials,
    expected,
    done,
    passed,
    failed,
    vetoed,
    invalid: invalid + (empty ? 0 : (number(summary?.errors) ?? 0)),
    status: empty ? 'invalid-legacy' : typeof manifest.status === 'string' ? manifest.status : hasSummary ? 'legacy' : 'partial',
    gates: !empty && summary !== undefined && metrics !== undefined
      ? gatesFor({ ...summary, invalid: summary.invalid ?? 0 }, metrics)
      : null,
    path: directory,
    ...(typeof manifest.generatedAt === 'string' ? { generatedAt: manifest.generatedAt } : {}),
    ...(typeof manifest.runId === 'string' ? { runId: manifest.runId } : {}),
  }
}

export function collectProgress(root = DEFAULT_ROOT): { readonly root: string; readonly runs: readonly ProgressRun[] } {
  const absolute = resolve(root)
  if (!existsSync(absolute)) return { root: absolute, runs: [] }
  const directories = new Set<string>()
  walk(absolute, 0, directory => {
    if (existsSync(join(directory, 'manifest.json')) || existsSync(join(directory, 'summary.json'))) {
      directories.add(directory)
    } else if (basename(directory) === 'reports' && countReports(dirname(directory)) > 0) {
      directories.add(dirname(directory))
    }
  })
  const runs = [...directories].flatMap(directory => {
    const run = runAt(directory)
    return run === undefined ? [] : [run]
  }).sort((a, b) => a.modelId.localeCompare(b.modelId)
    || a.suite.localeCompare(b.suite)
    || a.variant.localeCompare(b.variant)
    || a.trials - b.trials
    || a.path.localeCompare(b.path))
  return { root: absolute, runs }
}

/** One active run per model/suite/variant; older attempts remain available with --all. */
export function latestRuns(runs: readonly ProgressRun[]): readonly ProgressRun[] {
  const latest = new Map<string, ProgressRun>()
  for (const run of runs) {
    const key = `${run.modelId}\u0000${run.suite}\u0000${run.variant}`
    const current = latest.get(key)
    const newer = current === undefined
      || (run.generatedAt ?? '') > (current.generatedAt ?? '')
      || ((run.generatedAt ?? '') === (current.generatedAt ?? '') && run.done > current.done)
    if (newer) latest.set(key, run)
  }
  return [...latest.values()].sort((a, b) => a.modelId.localeCompare(b.modelId)
    || a.suite.localeCompare(b.suite)
    || a.variant.localeCompare(b.variant))
}

function gateText(gates: Record<string, boolean | null> | null): string {
  if (gates === null) return '-'
  const mark = (value: boolean | null | undefined): string => value === null || value === undefined ? '?' : value ? 'Y' : 'N'
  return `trigger=${mark(gates['trigger'])} critical=${mark(gates['critical'])} negative=${mark(gates['negative'])} entry=${mark(gates['entry'])} veto=${mark(gates['vetoFree'])}`
}

export function formatProgress(run: ProgressRun, root: string): string {
  const relativePath = relative(root, run.path).replaceAll('\\', '/')
  return `${run.modelId.padEnd(24)} ${run.suite.padEnd(14)} ${run.variant.padEnd(13)} trials=${String(run.trials).padEnd(2)} `
    + `${run.done}/${run.expected} pass=${run.passed} fail=${run.failed} veto=${run.vetoed} invalid=${run.invalid} `
    + `${run.status.padEnd(9)} ${gateText(run.gates)} ${relativePath}`
}

export function progressCli(argv: readonly string[] = process.argv.slice(2)): void {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      root: { type: 'string', default: DEFAULT_ROOT },
      model: { type: 'string' },
      all: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  })
  if (values.help) {
    console.log('Usage: pnpm skills:eval:progress [--root DIR] [--model MODEL] [--all] [--json]')
    return
  }
  const result = collectProgress(values.root)
  const selected = values.all ? result.runs : latestRuns(result.runs)
  const core = selected.filter(run => CORE_SUITES.has(run.suite) && (values.all || run.modelId !== 'unknown'))
  const runs = values.model === undefined ? core : core.filter(run => run.modelId === values.model)
  if (values.json) {
    console.log(JSON.stringify({ schemaVersion: 1, root: result.root, runs }, null, 2))
    return
  }
  if (runs.length === 0) {
    console.log(`No live runs under ${result.root}`)
    return
  }
  console.log(`Live progress under ${result.root}`)
  for (const run of runs) console.log(formatProgress(run, result.root))
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    progressCli()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
