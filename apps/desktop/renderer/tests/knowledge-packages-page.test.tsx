import { describe, expect, it } from 'vitest'
import { missingKnowledgePackagePart, visibleKnowledgePackages } from '../src/mcu/KnowledgePackagesPage'
import type { KnowledgeCatalogRelease, KnowledgeSkillView } from '../../src/knowledge-skills-contract'

const release: KnowledgeCatalogRelease = {
  skillId: 'kb-mcu-puya-py32f072e', version: '0.1.23', contentFingerprint: 'test', title: '普冉 PY32F072E',
  vendor: 'puya', series: 'PY32F072E', parts: ['PY32F072R1BT7-E'], capabilities: ['tim'], bytes: 8, license: 'Fixture',
}
const installed: KnowledgeSkillView = {
  ...release, target: { vendor: release.vendor, series: release.series, parts: release.parts },
  installedAt: '', pinned: false,
}

describe('knowledge package list', () => {
  it.each(['puya', '普冉', 'py32f072e', 'py32f072r1bt7-e'])('finds installed and downloadable versions by %s', query => {
    const rows = visibleKnowledgePackages([installed], [release, { ...release, version: '0.1.24' }], query, false)
    expect(rows.map(row => [row.version, row.installed !== undefined])).toEqual([['0.1.23', true], ['0.1.24', false]])
  })

  it('retains local rows in the installed tab and flags a conflicting catalog identity', () => {
    const conflict = { ...release, contentFingerprint: 'different' }
    expect(visibleKnowledgePackages([installed], [conflict], '', false)).toMatchObject([
      { version: '0.1.23', installed }, { version: '0.1.23', conflict: true },
    ])
    expect(visibleKnowledgePackages([installed], [], '', true)).toHaveLength(1)
    expect(visibleKnowledgePackages([installed], [], 'unrelated', true)).toEqual([])
  })

  it('links only a valid part carried by a project tool result', () => {
    expect(missingKnowledgePackagePart({ projectPackagePart: 'PY32F072R1BT7-E' })).toBe('PY32F072R1BT7-E')
    expect(missingKnowledgePackagePart({ projectPackagePart: '../outside' })).toBeUndefined()
  })
})
