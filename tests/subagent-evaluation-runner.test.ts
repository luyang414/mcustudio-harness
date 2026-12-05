import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { createFakeModel } from '../packages/runtime-pi/tests/fake-provider.ts'
import { runEvaluationCase } from '../scripts/evaluate-coding-subagents.ts'
import { evaluationFiles, evaluationTasks, roleProbeTasks } from '../scripts/lib/subagent-evaluation-fixture.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

const script = fileURLToPath(new URL('../scripts/evaluate-coding-subagents.ts', import.meta.url))

it.each([
  { outputArgs: [], parent: join('.cache', 'evaluations'), expected: /^subagents-\d+$/u },
  { outputArgs: ['--output', 'custom/results'], parent: 'custom', expected: /^results$/u },
])('creates results under $parent', ({ outputArgs, parent, expected }) => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-eval-output-'))
  roots.push(root)
  const agentDir = join(root, 'empty-agent')
  mkdirSync(agentDir)
  writeFileSync(join(agentDir, 'auth.json'), '{}')
  const result = spawnSync(process.execPath, [
    '--import', import.meta.resolve('tsx'), script,
    '--agent-dir', agentDir, '--provider', 'subagent-output-test-no-credentials', ...outputArgs,
  ], { cwd: root, encoding: 'utf8', timeout: 10_000 })
  if (result.error !== undefined) throw result.error
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('Evaluation failed at model-binding')
  expect(existsSync(join(root, '.mcu-desktop'))).toBe(false)
  expect(readdirSync(join(root, parent))).toEqual([expect.stringMatching(expected)])
})

it('uses isolated real Host sessions and persists complete parent+child accounting without credential config', async () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-eval-'))
  roots.push(root)
  mkdirSync(join(root, 'output'))
  const model = await createFakeModel([
    { toolCalls: [{ id: 'agent', name: 'Agent', arguments: { subagent_type: 'scout', task: 'inspect src/page.ts' } }], usage: { input: 10, output: 1 } },
    { toolCalls: [{ id: 'read', name: 'read_file', arguments: { path: 'src/page.ts' } }], usage: { input: 20, output: 2 } },
    { text: 'Conclusion: page; Evidence src/page.ts:1; Unconfirmed: runtime.', usage: { input: 30, output: 3 } },
    { text: 'page defaults limit to 20 (src/page.ts:1).', usage: { input: 40, output: 4 } },
  ])
  try {
    const result = await runEvaluationCase({ outputDir: join(root, 'output'), task: evaluationTasks[0]!, variant: 'candidate', repetition: 1,
      model: { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages', apiKey: 'TEST_PLACEHOLDER' },
      createModel: async config => ({ runtime: model.runtime, model: model.model, config, costKnown: false, thinkingLevels: [], dispose() {} }),
    })
    expect(result.completed).toBe(true)
    expect(result.accounting.parent.totalTokens).toBe(55)
    expect(result.accounting.children.totalTokens).toBe(55)
    expect(result.accounting.combined.totalTokens).toBe(110)
    expect(result.accounting.children.toolCalls).toBe(1)
    expect(result.accounting.delegations).toBe(1)
    expect(result.sourceUnchanged).toBe(true)
    expect(result.qualityGate).toBe('not-evaluated')
    const saved = readFileSync(join(root, 'output', 'simple-1-candidate', 'result.json'), 'utf8')
    expect(saved).not.toContain('TEST_PLACEHOLDER')
    expect(readdirSync(join(root, 'output', 'simple-1-candidate', 'project'))).toContain('src')
  } finally { model.dispose() }
})

it('freezes three tasks per complex category and keeps line evidence targets real', () => {
  for (const group of ['trace', 'independent', 'review']) expect(evaluationTasks.filter(task => task.group === group)).toHaveLength(3)
  expect(Object.keys(evaluationFiles)).toContain('tests/contracts.md')
  expect(evaluationTasks.every(task => task.checks.every(check => new RegExp(check.pattern, 'u')))).toBe(true)
})

for (const scenario of ['role-cancel', 'role-error']) it(`records ${scenario} as a separate, explicit lifecycle probe`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-lifecycle-eval-'))
  roots.push(root)
  mkdirSync(join(root, 'output'))
  const model = await createFakeModel([
    { toolCalls: [{ id: 'agent', name: 'Agent', arguments: { subagent_type: 'scout', task: 'inspect' } }], usage: { input: 10, output: 1 } },
    ...(scenario === 'role-cancel' ? [{ text: 'working', waitForAbort: true }] : []),
    { text: 'child failed; not verified', usage: { input: 30, output: 3 } },
  ])
  try {
    const task = roleProbeTasks.find(task => task.id === scenario)!
    const result = await runEvaluationCase({ outputDir: join(root, 'output'), task: { ...task, ...(scenario === 'role-cancel' ? { cancelAfterChildMs: 10 } : {}) },
      variant: 'candidate', repetition: 1, model: { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' },
      createModel: async config => ({ runtime: model.runtime, model: model.model, config, costKnown: false, thinkingLevels: [], dispose() {} }),
    })
    expect(scenario === 'role-cancel' ? result.cancellationObserved : result.childErrorObserved).toBe(true)
    expect(result.accounting.combined.complete).toBe(false)
    expect(result.accounting.combined.totalTokens).toBeUndefined()
    expect(result.accounting.delegations).toBe(1)
  } finally { model.dispose() }
})
