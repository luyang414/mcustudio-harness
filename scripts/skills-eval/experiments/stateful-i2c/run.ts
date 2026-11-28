import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { loadCorpus } from '../../corpus.ts'
import { runLiveCases } from '../../live.ts'
import { resolveSkillsEvalModel } from '../../models.ts'
import { createI2cCaptureTool, createThinI2cCaptureTool } from './environment.ts'

const HERE = import.meta.dirname

type Arm = 'thin' | 'stateful'

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'authorize-live': { type: 'boolean', default: false },
      arm: { type: 'string', default: 'stateful' },
      case: { type: 'string', default: 'nack' },
      model: { type: 'string', default: 'go' },
      trials: { type: 'string', default: '1' },
      concurrency: { type: 'string', default: '1' },
      output: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  })
  if (values.help) {
    console.log('Usage: pnpm skills:eval:stateful-i2c --authorize-live [--arm thin|stateful] [--case nack|ack|sda-low|all] [--model go|beam-free|hy4-flash-free|free|magpie:<provider/model>] [--trials N] [--concurrency N] [--output DIR] [--json]')
    return
  }
  if (values.arm !== 'thin' && values.arm !== 'stateful') throw new Error('--arm must be thin or stateful')
  if (!['nack', 'ack', 'sda-low', 'all'].includes(values.case)) throw new Error('--case must be nack, ack, sda-low, or all')
  const arm: Arm = values.arm
  const caseName = values.case
  if (!values['authorize-live'] && process.env['SKILLS_EVAL_LIVE_AUTHORIZED'] !== '1') {
    throw new Error('live eval is not authorized; pass --authorize-live after explicit user approval')
  }
  const trials = Number(values.trials)
  if (!Number.isInteger(trials) || trials < 1) throw new Error('--trials must be a positive integer')
  const concurrency = Number(values.concurrency)
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('--concurrency must be an integer from 1 to 16')
  const caseFiles = caseName === 'all'
    ? ['case.jsonl', 'case-ack.jsonl', 'case-sda-low.jsonl']
    : [caseName === 'ack' ? 'case-ack.jsonl' : caseName === 'sda-low' ? 'case-sda-low.jsonl' : 'case.jsonl']
  const cases = caseFiles.flatMap(file => {
    const loaded = loadCorpus(join(HERE, file))
    if (loaded.errors.length > 0) throw new Error(loaded.errors.map(item => `${item.source}: ${item.error}`).join('\n'))
    if (loaded.cases.length !== 1) throw new Error(`expected one I2C case in ${file}, got ${loaded.cases.length}`)
    return loaded.cases
  })
  const model = resolveSkillsEvalModel(values.model)
  const runId = `stateful-i2c-${caseName}-${arm}-${new Date().toISOString().replace(/[:.]/gu, '-')}`
  const outputDir = values.output ?? join('.cache', 'skills-eval', runId)
  const result = await runLiveCases({
    cases,
    allowLive: true,
    outputDir,
    runId,
    variant: 'with-skill',
    trials,
    concurrency,
    model,
    extraTools: context => [arm === 'thin' ? createThinI2cCaptureTool(context) : createI2cCaptureTool(context)],
  })
  const valid = result.reports.filter(report => report.error === undefined && report.invalid === undefined)
  const passK = valid.length === cases.length * trials && valid.every(report => report.verdictMatched)
  const payload = {
    schemaVersion: 1,
    mode: 'live',
    experiment: 'stateful-i2c',
    arm,
    case: caseName,
    manifest: result.manifest,
    summary: result.summary,
    metrics: result.metrics,
    passK,
    reports: result.reports,
    outputDir: result.outputDir,
  }
  if (values.json) {
    console.log(JSON.stringify(payload, null, 2))
  } else {
    console.log(`I2C ${arm} experiment: ${result.summary.total} trial(s), Pass^${trials}: ${passK ? 'yes' : 'no'}`)
    for (const report of result.reports) {
      console.log(`${report.error ?? report.invalid ? 'invalid' : report.verdictMatched ? 'pass' : 'fail'} ${report.caseId} trial ${report.trial}: ${report.reasons.join(' | ') || 'ok'}`)
    }
    console.log(`Output: ${result.outputDir}`)
  }
  if (result.summary.failed > 0 || result.summary.errors > 0 || result.summary.invalid > 0) process.exitCode = 1
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 2
})
