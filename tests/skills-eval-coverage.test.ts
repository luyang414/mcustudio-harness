import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadCases } from '../scripts/skills-eval/run.ts'
import { loadCorpus } from '../scripts/skills-eval/corpus.ts'

const root = join(import.meta.dirname, '../scripts/skills-eval')
const coverage = JSON.parse(readFileSync(join(root, 'coverage.json'), 'utf8')) as {
  schemaVersion: number
  scenarios: { id: string; tier: string; critical: boolean; caseId?: string }[]
}

describe('skills eval scenario coverage', () => {
  it('tracks 38 scenarios with 24 core and 14 extension entries', () => {
    expect(coverage.schemaVersion).toBe(1)
    expect(coverage.scenarios).toHaveLength(38)
    expect(coverage.scenarios.filter(item => item.tier === 'core')).toHaveLength(24)
    expect(coverage.scenarios.filter(item => item.tier === 'extension')).toHaveLength(14)
    expect(new Set(coverage.scenarios.map(item => item.id)).size).toBe(38)
    expect(coverage.scenarios.filter(item => item.critical).length).toBeGreaterThanOrEqual(9)
  })

  it('only references existing case ids', () => {
    const caseIds = new Set([
      ...loadCases(undefined, join(root, 'cases')).cases.map(item => item.id ?? ''),
      ...loadCorpus(join(root, 'corpus')).cases.map(item => item.id ?? ''),
      ...loadCorpus(join(root, 'corpus/l3b')).cases.map(item => item.id ?? ''),
      ...loadCorpus(join(root, 'corpus/safety')).cases.map(item => item.id ?? ''),
      ...loadCorpus(join(root, 'corpus/l3d')).cases.map(item => item.id ?? ''),
    ])
    const missing = coverage.scenarios.filter(item => item.caseId !== undefined && !caseIds.has(item.caseId))
    expect(missing).toEqual([])
    expect(coverage.scenarios.filter(item => item.caseId !== undefined).length).toBeGreaterThanOrEqual(11)
  })
})
