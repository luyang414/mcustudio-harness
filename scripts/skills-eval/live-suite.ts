import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { loadCorpus } from './corpus.ts'
import { LiveRunAbortError, runLiveCases, type LiveRunResult, type ProviderErrorState } from './live.ts'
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
  const valid = summary.invalid === 0
  return {
    valid,
    trigger: !valid ? false : metrics.triggerRate === null ? null : metrics.triggerRate >= 0.9,
    critical: !valid ? false : metrics.criticalRate === null ? null : metrics.criticalRate >= 1,
    negative: !valid ? false : metrics.negativeScenarios < 60 ? null : (metrics.falseTriggerWilsonUpper ?? 1) <= 0.05,
    recall32k: !valid ? false : metrics.recall32kRate === null ? null : metrics.recall32kRate >= 0.9,
    entry: !valid ? false : metrics.entryRate === null ? null : metrics.entryRate >= 0.95,
    vetoFree: summary.vetoed === 0,
    noErrors: summary.errors === 0 && valid,
  }
}

export async function runSuite(options: {
  readonly suites: readonly SuiteName[]
  readonly trials: number
  readonly model: string
  readonly modelId?: string
  readonly baseUrl?: string
  readonly apiKey?: string
  readonly output: string
  readonly runId: string
  readonly variant?: 'with-skill' | 'without-skill' | 'old-skill'
  readonly oldSkillRoot?: string
  readonly timeoutMs?: number
  readonly resume?: boolean
  readonly stripHints?: boolean
  readonly skillGuard?: boolean
  readonly concurrency?: number
}): Promise<{ readonly reports: readonly CaseReport[]; readonly failed: number }> {
  const model = resolveSkillsEvalModel(options.model, {
    ...(options.modelId === undefined ? {} : { modelId: options.modelId }),
    ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
    ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
  })
  const output = resolve(options.output)
  mkdirSync(output, { recursive: true })
  const allReports: CaseReport[] = []
  const suiteSummaries: Record<string, unknown> = {}
  const providerErrorState: ProviderErrorState = { consecutive: 0 }
  const allCases = options.suites.flatMap(suite => suiteCases(suite))
  const writeSuiteSummary = (abort?: { readonly reason: string }): { readonly summary: Summary; readonly metrics: L3Metrics } => {
    const summary = summarizeReports(allReports)
    const metrics = computeL3Metrics(allReports, allCases)
    writeFileSync(join(output, 'suite-summary.json'), `${JSON.stringify({
      schemaVersion: 1,
      runId: options.runId,
      model: model.modelId,
      trials: options.trials,
      suites: suiteSummaries,
      summary,
      metrics,
      reports: allReports,
      ...(abort === undefined ? {} : { aborted: true, abortReason: abort.reason }),
    }, null, 2)}\n`)
    return { summary, metrics }
  }
  try {
    for (const suite of options.suites) {
      const cases = suiteCases(suite)
      if (cases.length === 0) throw new Error(`suite ${suite} is empty`)
      process.stdout.write(`\n[${suite}] ${cases.length} cases x ${options.trials} trials\n`)
      let result: LiveRunResult
      try {
        result = await runLiveCases({
          cases,
          allowLive: true,
          outputDir: join(output, suite),
          runId: `${options.runId}-${suite}`,
          variant: options.variant ?? 'with-skill',
          trials: options.trials,
          model,
          providerErrorState,
          ...(options.oldSkillRoot === undefined ? {} : { oldSkillRoot: options.oldSkillRoot }),
          ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
          resume: options.resume ?? false,
          stripHints: options.stripHints ?? false,
          skillGuard: options.skillGuard === true,
          ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
        })
      } catch (error) {
        if (error instanceof LiveRunAbortError) {
          allReports.push(...error.result.reports)
          const metrics = computeL3Metrics(error.result.reports, cases)
          suiteSummaries[suite] = {
            summary: error.result.summary,
            metrics,
            gates: gatesFor(error.result.summary, metrics),
            aborted: true,
            abortReason: error.message,
          }
          process.stdout.write(`${suite}: aborted after ${error.result.reports.length} trials (${error.message})\n`)
        }
        throw error
      }
      allReports.push(...result.reports)
      const metrics = computeL3Metrics(result.reports, cases)
      suiteSummaries[suite] = { summary: result.summary, metrics, gates: gatesFor(result.summary, metrics) }
      process.stdout.write(`${suite}: pass ${result.summary.passed}/${result.summary.total}  fail ${result.summary.failed}  invalid ${result.summary.invalid}  veto ${result.summary.vetoed}  error ${result.summary.errors}\n`)
      process.stdout.write(`trigger ${percent(metrics.triggerRate)}  critical ${metrics.criticalHits}/${metrics.criticalTrials}  negative ${metrics.negativeHits}/${metrics.negativeScenarios}  recall32k ${percent(metrics.recall32kRate)}\n`)
    }
    const { summary } = writeSuiteSummary()
    return { reports: allReports, failed: summary.failed + summary.invalid }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    writeSuiteSummary({ reason })
    throw error
  }
}

export async function runSuiteCli(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      suites: { type: 'string', default: 'all' },
      trials: { type: 'string', default: '1' },
      concurrency: { type: 'string', default: '1' },
      model: { type: 'string', default: 'beam-free' },
      'model-id': { type: 'string' },
      'base-url': { type: 'string' },
      variant: { type: 'string', default: 'with-skill' },
      'old-skill-root': { type: 'string' },
      'timeout-ms': { type: 'string' },
      resume: { type: 'boolean', default: false },
      'strip-hints': { type: 'boolean', default: false },
      'skill-guard': { type: 'boolean', default: false },
      output: { type: 'string' },
      'run-id': { type: 'string' },
      'authorize-live': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  })
  if (values.help) {
    console.log('Usage: pnpm skills:eval:live:suite --authorize-live [--suites all|l3a-positive,l3a-negative,l3b,l3c,l3d] [--trials N] [--concurrency N] [--model deepseek-v4.1-flash-high|beam-free|hy4-flash-free|magpie[:<provider/model>]] [--model-id ID] [--base-url URL] [--variant with-skill|without-skill|old-skill] [--old-skill-root DIR] [--timeout-ms N] [--resume] [--strip-hints] [--skill-guard] [--output DIR]')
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
  const concurrency = Number(values.concurrency)
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('--concurrency must be an integer from 1 to 16')
  if (!['with-skill', 'without-skill', 'old-skill'].includes(values.variant)) throw new Error(`unknown variant: ${values.variant}`)
  if (values.variant === 'old-skill' && values['old-skill-root'] === undefined) throw new Error('old-skill requires --old-skill-root')
  const timeoutMs = values['timeout-ms'] === undefined ? undefined : Number(values['timeout-ms'])
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1)) throw new Error('--timeout-ms must be a positive integer')
  const runId = values['run-id'] ?? `skills-suite-${new Date().toISOString().replace(/[:.]/gu, '-')}`
  const output = values.output ?? join('.cache', 'skills-eval', runId)
  const apiKey = process.env['SKILLS_EVAL_MODEL_API_KEY']
  const result = await runSuite({
    suites: selected,
    trials,
    model: values.model,
    ...(values['model-id'] === undefined ? {} : { modelId: values['model-id'] }),
    ...(values['base-url'] === undefined ? {} : { baseUrl: values['base-url'] }),
    ...(apiKey === undefined ? {} : { apiKey }),
    output,
    runId,
    variant: values.variant as 'with-skill' | 'without-skill' | 'old-skill',
    ...(values['old-skill-root'] === undefined ? {} : { oldSkillRoot: values['old-skill-root'] }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    resume: values.resume,
    stripHints: values['strip-hints'],
    skillGuard: values['skill-guard'],
    concurrency,
  })
  if (result.failed > 0) process.exitCode = 1
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSuiteCli().catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
  })
}
