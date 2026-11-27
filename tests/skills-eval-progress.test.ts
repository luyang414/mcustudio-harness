import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collectProgress } from '../scripts/skills-eval/progress.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function run(root: string, model: string, suite: string, trials: number, total: number): string {
  const directory = join(root, 'models', model, suite)
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify({
    mode: 'live', runId: `${model}-${suite}`, model: { providerId: 'test', modelId: model },
    variant: 'with-skill', trials, corpusSize: total, status: 'running',
  }))
  writeFileSync(join(directory, 'summary.json'), JSON.stringify({
    schemaVersion: 1,
    summary: { total, passed: total - 1, failed: 1, vetoed: 0, expectedVetoed: 0, unexpectedVetoed: 0, errors: 0, invalid: 0 },
    reports: [],
  }))
  return directory
}

describe('skills eval progress', () => {
  it('groups completed and partial runs by model and suite', () => {
    const root = mkdtempSync(join(tmpdir(), 'skills-eval-progress-')); roots.push(root)
    run(root, 'hy4-flash-free', 'l3a-positive', 3, 30)
    run(root, 'beam-free', 'l3a-negative', 1, 60)
    const result = collectProgress(root)
    expect(result.runs).toHaveLength(2)
    expect(result.runs.map(row => [row.modelId, row.suite, row.trials, row.done, row.expected, row.status])).toEqual([
      ['beam-free', 'l3a-negative', 1, 60, 60, 'running'],
      ['hy4-flash-free', 'l3a-positive', 3, 30, 90, 'running'],
    ])
  })

  it('marks zero-token empty provider responses as invalid legacy', () => {
    const root = mkdtempSync(join(tmpdir(), 'skills-eval-progress-empty-')); roots.push(root)
    const directory = run(root, 'beam-free', 'l3a-negative', 1, 1)
    mkdirSync(join(directory, 'reports'), { recursive: true })
    writeFileSync(join(directory, 'reports', 'case-1.json'), JSON.stringify({
      caseId: 'case-1', trial: 1, evaluatorVerdict: 'pass',
      metrics: { totalTokens: 0 }, evidence: { finalText: '' },
    }))
    const result = collectProgress(root)
    expect(result.runs[0]).toMatchObject({ passed: 0, failed: 0, invalid: 1, status: 'invalid-legacy', gates: null })
  })

  it('treats a reports directory without summary or manifest as partial', () => {
    const root = mkdtempSync(join(tmpdir(), 'skills-eval-progress-partial-')); roots.push(root)
    const directory = join(root, 'legacy', 'l3b', 'reports')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'case-1.json'), JSON.stringify({ metrics: { totalTokens: 10 }, evidence: { finalText: 'answer' } }))
    const result = collectProgress(root)
    expect(result.runs).toHaveLength(1)
    expect(result.runs[0]).toMatchObject({ modelId: 'unknown', suite: 'l3b', trials: 1, done: 1, expected: 1, status: 'partial' })
  })
})
