#!/usr/bin/env tsx
/** Offline paired summary. Static fact checks cannot grant the quality gate. */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { summarizeDelegation } from './lib/subagent-evaluation.ts'

interface EvaluationRun {
  id: string; task: string; group: string; variant: 'baseline' | 'candidate'; repetition: number
  fixtureHash: string; conditions: unknown; completed: boolean; wallMs: number
  accounting: ReturnType<typeof summarizeDelegation>; sourceUnchanged: boolean
  factChecks: readonly { label: string; matched: boolean }[]
}

function aggregate(values: readonly number[]) {
  if (values.length === 0 || values.some(value => !Number.isFinite(value) || value < 0)) throw new Error('invalid measurements')
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return { min: sorted[0]!, median: sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2, max: sorted.at(-1)! }
}

function metrics(runs: readonly EvaluationRun[]) {
  const tokens = runs.map(run => run.accounting.combined.totalTokens)
  const tools = runs.map(run => run.accounting.combined.toolCalls)
  return {
    runs: runs.length, completed: runs.filter(run => run.completed).length,
    wallMs: aggregate(runs.map(run => run.wallMs)),
    ...(tokens.every(value => typeof value === 'number') ? { totalTokens: aggregate(tokens as number[]) } : {}),
    ...(tools.every(value => typeof value === 'number') ? { toolCalls: aggregate(tools as number[]) } : {}),
    modelAttempts: aggregate(runs.map(run => run.accounting.combined.modelAttempts)),
    delegations: aggregate(runs.map(run => run.accounting.delegations)),
  }
}

export function summarizeEvaluationRuns(runs: readonly EvaluationRun[]) {
  if (runs.length === 0) throw new Error('no results')
  const first = runs[0]!
  const fixed = JSON.stringify(first.conditions)
  const seen = new Set<string>()
  for (const run of runs) {
    if (run.fixtureHash !== first.fixtureHash || JSON.stringify(run.conditions) !== fixed) throw new Error('fixed conditions differ')
    const key = JSON.stringify([run.task, run.repetition, run.variant])
    if (seen.has(key)) throw new Error('duplicate run')
    seen.add(key)
  }
  const tasks = [...new Set(runs.map(run => run.task))].map(task => {
    const matching = runs.filter(run => run.task === task)
    const baseline = matching.filter(run => run.variant === 'baseline')
    const candidate = matching.filter(run => run.variant === 'candidate')
    if (baseline.length === 0 || baseline.length !== candidate.length
      || baseline.some(run => !candidate.some(other => other.repetition === run.repetition))) throw new Error('incomplete paired repetitions')
    return { task, group: matching[0]!.group, pairedRepetitions: baseline.length, baseline: metrics(baseline), candidate: metrics(candidate) }
  })
  return {
    fixtureHash: first.fixtureHash, conditions: first.conditions, runs: runs.length,
    qualityGate: 'not-evaluated' as const, tasks,
    sourceChanges: runs.filter(run => !run.sourceUnchanged).map(run => run.id),
    incomplete: runs.filter(run => !run.completed || !run.accounting.combined.complete).map(run => run.id),
    factCheckMisses: runs.flatMap(run => run.factChecks.filter(check => !check.matched).map(check => ({ id: run.id, label: check.label }))),
    reviewRequired: runs.map(run => ({ id: run.id, quality: 'pending', delegation: 'pending', notes: '' })),
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const directory = process.argv[2]
    if (directory === undefined) throw new Error('usage: summarize-subagent-evaluation.ts <run-directory>')
    const runs = readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry =>
      JSON.parse(readFileSync(join(directory, entry.name, 'result.json'), 'utf8')) as EvaluationRun)
    const summary = summarizeEvaluationRuns(runs)
    writeFileSync(join(directory, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
    process.stdout.write(`${summary.runs} runs, ${summary.tasks.length} paired tasks; quality requires independent report review.\n`)
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
