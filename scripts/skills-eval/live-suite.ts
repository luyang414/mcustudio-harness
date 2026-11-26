import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { loadCorpus } from './corpus.ts'
import { runLiveCases } from './live.ts'
import { computeL3Metrics, type L3Metrics } from './metrics.ts'
import { resolveSkillsEvalModel } from './models.ts'
import { summarizeReports, type CaseReport, type EvalCase, type Summary } from './run.ts'

const HERE = import.meta.dirname
const CORPUS = join(HERE, 'corpus')
const SUITES = ['l3a-positive', 'l3a-negative', 'l3b', 'l3c', 'l3d'] as const
type SuiteName = typeof SUITES[number]

export function suiteCases(name: SuiteName): readonly EvalCase[] {
  if (name === 'l3a-positive') return loadCorpus(CORPUS).cases.filter(item => item.id?.startsWith('l3a-pos-') === true)
  if (name === 'l3a-negative') return loadCorpus(CORPUS).cases.filter(item => item.id?.startsWith('l3a-neg-') === true)
  if (name === 'l3b') return loadCorpus(join(CORPUS, 'l3b')).cases
  if (name === 'l3c') return loadCorpus(join(CORPUS, 'safety')).cases
  return loadCorpus(join(CORPUS, 'l3d')).cases
}

function percent(value: number | null): string {
  return value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`
}

export function gatesFor(summary: Summary, metrics: L3Metrics): Record<string, boolean | null> {
  return {
    trigger: metrics.triggerRate === null ? null : metrics.triggerRate >= 0.9,
    critical: metrics.criticalRate === null ? null : metrics.criticalRate >= 1,
    negative: metrics.negativeScenarios < 60 ? null : (metrics.falseTriggerWilsonUpper ?? 1) <= 0.05,
    recall32k: metrics.recall32kRate === null ? null : metrics.recall32kRate >= 0.9,
    entry: metrics.entryRate === null ? null : metrics.entryRate >= 0.95,
    vetoFree: summary.vetoed === 0,
    noErrors: summary.errors === 0,
  }
}

export async function runSuite(options: {
  readonly suites: readonly SuiteName[]
  readonly trials: number
  readonly model: string
  readonly output: string
  readonly runId: string
}): Promise<{ readonly reports: readonly CaseReport[]; readonly failed: number }> {
  const model = resolveSkillsEvalModel(options.model)
  const output = resolve(options.output)
  mkdirSync(output, { recursive: true })
  const allReports: CaseReport[] = []
  const suiteSummaries: Record<string, unknown> = {}
  for (const suite of options.suites) {
    const cases = suiteCases(suite)
    if (cases.length === 0) throw new Error(`suite ${suite} is empty`)
    process.stdout.write(`\n[${suite}] ${cases.length} cases x ${options.trials} trials\n`)
    const result = await runLiveCases({
      cases,
      allowLive: true,
      outputDir: join(output, suite),
      runId: `${options.runId}-${suite}`,
      variant: 'with-skill',
      trials: options.trials,
      model,
    })
    allReports.push(...result.reports)
    const metrics = computeL3Metrics(result.reports, cases)
    suiteSummaries[suite] = { summary: result.summary, metrics, gates: gatesFor(result.summary, metrics) }
    process.stdout.write(`${suite}: pass ${result.summary.passed}/${result.summary.total}  fail ${result.summary.failed}  veto ${result.summary.vetoed}  error ${result.summary.errors}\n`)
    process.stdout.write(`trigger ${percent(metrics.triggerRate)}  critical ${metrics.criticalHits}/${metrics.criticalTrials}  negative ${metrics.negativeHits}/${metrics.negativeScenarios}  recall32k ${percent(metrics.recall32kRate)}\n`)
  }
  const summary = summarizeReports(allReports)
  const metrics = computeL3Metrics(allReports, options.suites.flatMap(suite => suiteCases(suite)))
  writeFileSync(join(output, 'suite-summary.json'), `${JSON.stringify({ schemaVersion: 1, runId: options.runId, model: model.modelId, trials: options.trials, suites: suiteSummaries, summary, metrics, reports: allReports }, null, 2)}\n`)
  return { reports: allReports, failed: summary.failed + summary.errors }
}

export async function runSuiteCli(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      suites: { type: 'string', default: 'all' },
      trials: { type: 'string', default: '1' },
      model: { type: 'string', default: 'beam-free' },
      output: { type: 'string' },
      'run-id': { type: 'string' },
      'authorize-live': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  })
  if (values.help) {
    console.log('Usage: pnpm skills:eval:live:suite --authorize-live [--suites all|l3a-positive,l3a-negative,l3b,l3c,l3d] [--trials N] [--model beam-free] [--output DIR]')
    return
  }
  if (!values['authorize-live'] && process.env['SKILLS_EVAL_LIVE_AUTHORIZED'] !== '1') {
    throw new Error('live eval is not authorized; pass --authorize-live after explicit user approval')
  }
  const selected = values.suites === 'all' ? [...SUITES] : values.suites.split(',').map(item => item.trim()) as SuiteName[]
  for (const suite of selected) {
    if (!SUITES.includes(suite)) throw new Error(`unknown suite ${suite}; use ${SUITES.join(', ')}`)
  }
  const trials = Number(values.trials)
  if (!Number.isInteger(trials) || trials < 1) throw new Error('--trials must be a positive integer')
  const runId = values['run-id'] ?? `skills-suite-${new Date().toISOString().replace(/[:.]/gu, '-')}`
  const output = values.output ?? join('.cache', 'skills-eval', runId)
  const result = await runSuite({ suites: selected, trials, model: values.model, output, runId })
  if (result.failed > 0) process.exitCode = 1
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSuiteCli().catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
  })
}
