#!/usr/bin/env tsx
/**
 * Deterministic prompt-bundle baseline (SP-14).
 *
 * Prints, for every supported prompt variant, the content-hash bundle version plus
 * prompt character/tool counts. Writes the same report to `.cache/prompt-eval/`.
 * This runs fully offline and never calls a model; it is the structural baseline
 * that a live evaluation can be compared against.
 *
 * Usage:
 *   pnpm exec tsx scripts/evaluate-system-prompt.ts
 *   pnpm exec tsx scripts/evaluate-system-prompt.ts --baseline <report.json>
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildCodingSystemPrompt } from '../apps/agent-host/src/coding-system-prompt.ts'
import { promptBundleVersion } from '../apps/agent-host/src/prompt-version.ts'
import { createCodingTools } from '../packages/agent-host/src/index.ts'
import { ApprovalLedger } from '../packages/runtime-pi/src/index.ts'
import { systemPromptEvalCategories, systemPromptEvaluationTasks } from './lib/system-prompt-evaluation-fixture.ts'

interface Variant {
  readonly key: string
  readonly mode: 'read-only' | 'workspace-write' | 'danger-full-access'
  readonly plan: boolean
  readonly subagents: boolean
  readonly knowledge: boolean
}

const variants: readonly Variant[] = [
  { key: 'read-only', mode: 'read-only', plan: false, subagents: false, knowledge: false },
  { key: 'workspace-write', mode: 'workspace-write', plan: false, subagents: false, knowledge: false },
  { key: 'workspace-write+plan', mode: 'workspace-write', plan: true, subagents: false, knowledge: false },
  { key: 'danger-full-access', mode: 'danger-full-access', plan: false, subagents: false, knowledge: false },
  { key: 'workspace-write+subagents', mode: 'workspace-write', plan: false, subagents: true, knowledge: false },
  { key: 'workspace-write+knowledge', mode: 'workspace-write', plan: false, subagents: false, knowledge: true },
]

interface Row {
  readonly key: string
  readonly bundle: string
  readonly system_chars: number
  readonly tool_count: number
  readonly tool_chars: number
  readonly est_tokens: number
}

function approximateTokens(text: string): number {
  // Rough estimate only: ~4 characters per token for English policy text.
  return Math.ceil(text.length / 4)
}

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const root = mkdtempSync(join(tmpdir(), 'prompt-eval-'))

try {
  const rows: Row[] = variants.map((variant) => {
    const systemPrompt = buildCodingSystemPrompt(variant.mode, variant.plan, variant.subagents, variant.knowledge)
    const tools = createCodingTools({ workspaceRoot: root, ledger: new ApprovalLedger(), mode: variant.mode, planMode: variant.plan })
      .map(tool => ({ name: tool.name, description: tool.description, parameters: tool.parameters }))
    const toolText = JSON.stringify(tools)
    return {
      key: variant.key,
      bundle: promptBundleVersion({ systemPrompt, tools }),
      system_chars: systemPrompt.length,
      tool_count: tools.length,
      tool_chars: toolText.length,
      est_tokens: approximateTokens(systemPrompt) + approximateTokens(toolText),
    }
  })

  const coveredCategories = [...new Set(systemPromptEvaluationTasks.map(task => task.category))]
  const missingCategories = systemPromptEvalCategories.filter(category => !coveredCategories.includes(category))
  if (missingCategories.length > 0) {
    throw new Error(`prompt evaluation set is missing categories: ${missingCategories.join(', ')}`)
  }
  const evaluation = {
    task_count: systemPromptEvaluationTasks.length,
    categories: coveredCategories,
    tasks: systemPromptEvaluationTasks.map(task => ({ id: task.id, category: task.category, prompt: task.prompt })),
  }

  const report = { format: 'mcustudio-prompt-eval/0.1', generated_at: new Date().toISOString(), variants: rows, evaluation }
  const outDir = join(repoRoot, '.cache', 'prompt-eval')
  mkdirSync(outDir, { recursive: true })
  const outFile = join(outDir, 'latest.json')
  writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8')

  console.log(JSON.stringify(report, null, 2))
  console.log(`\nevaluation tasks: ${evaluation.task_count} across ${evaluation.categories.length} categories`)
  console.log(`written ${outFile}`)

  const baselineFlag = process.argv.indexOf('--baseline')
  if (baselineFlag >= 0) {
    const baselinePath = process.argv[baselineFlag + 1]
    if (baselinePath === undefined) {
      console.error('--baseline needs a report path')
      process.exitCode = 2
    } else {
      const baseline = JSON.parse(readFileSync(resolve(baselinePath), 'utf8')) as { variants: Row[] }
      const previous = new Map(baseline.variants.map(row => [row.key, row]))
      const changed = rows.filter(row => previous.get(row.key)?.bundle !== row.bundle)
      const tokenDelta = rows.reduce((sum, row) => sum + (row.est_tokens - (previous.get(row.key)?.est_tokens ?? row.est_tokens)), 0)
      console.log(`changed variants: ${changed.map(row => row.key).join(', ') || 'none'}`)
      console.log(`token delta: ${tokenDelta}`)
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
