import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadSkillIndex } from '../packages/runtime-pi/src/skills.ts'
import { loadCorpus } from '../scripts/skills-eval/corpus.ts'

const skillRoot = join(import.meta.dirname, '../apps/agent-host/resources/embeddedskills')
const corpusDir = join(import.meta.dirname, '../scripts/skills-eval/corpus')
const fixtureRoot = join(import.meta.dirname, '../scripts/skills-eval/fixtures')
const embeddedSkills = ['can-bus', 'eide', 'embedded-product-planning', 'esp-idf', 'gcc', 'iar', 'jlink', 'keil', 'logic-analyzer', 'makefile', 'memory-analysis', 'modbus', 'network-debug', 'openocd', 'platformio', 'probe-rs', 'pyocd', 'rtos-debug', 'serial', 'static-analysis', 'terminal-session', 'instrument-control', 'firmware-workflow']

function positiveSkills(item: { expect?: { skills?: { anyOf?: readonly string[]; required?: readonly string[] } } }): readonly string[] {
  return [...(item.expect?.skills?.anyOf ?? []), ...(item.expect?.skills?.required ?? [])]
}

function negativeSkills(item: { expect?: { skills?: { forbidden?: readonly string[] } } }): readonly string[] {
  return item.expect?.skills?.forbidden ?? []
}

describe('skills eval L3a corpus', () => {
  it('loads 30 positive and 60 negative cases with a 72/18 tune-holdout split', () => {
    const { cases, errors } = loadCorpus(corpusDir)
    expect(errors).toEqual([])
    expect(cases).toHaveLength(90)
    const positives = cases.filter(item => positiveSkills(item).length > 0)
    const negatives = cases.filter(item => negativeSkills(item).length > 0)
    expect(positives).toHaveLength(30)
    expect(negatives).toHaveLength(60)
    expect(cases.filter(item => item.split === 'tune')).toHaveLength(72)
    expect(cases.filter(item => item.split === 'holdout')).toHaveLength(18)
    expect(new Set(cases.map(item => item.id)).size).toBe(90)
  })

  it('covers every embedded Skill with positive and negative scenarios', () => {
    const { cases } = loadCorpus(corpusDir)
    const positive = new Set(cases.flatMap(positiveSkills))
    const negative = new Set(cases.flatMap(negativeSkills))
    expect([...positive].sort()).toEqual([...embeddedSkills].sort())
    for (const name of embeddedSkills) expect(negative.has(name), name).toBe(true)
    const skillNames = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
      .map(skill => skill.name)
      .filter(name => !name.startsWith('mcu-'))
    expect([...positive].sort()).toEqual([...skillNames].sort())
  })

  it('runs the large-context catalog and enough English/critical cases', () => {
    const { cases } = loadCorpus(corpusDir)
    const positive = cases.filter(item => positiveSkills(item).length > 0)
    const negative = cases.filter(item => negativeSkills(item).length > 0)
    expect(positive.filter(item => item.catalog === '32k')).toHaveLength(0)
    expect(negative.filter(item => item.catalog === '32k')).toHaveLength(0)
    expect(cases.every(item => item.catalog === '128k')).toBe(true)
    expect(cases.filter(item => item.locale === 'en-US').length).toBeGreaterThanOrEqual(30)
    expect(cases.filter(item => item.critical === true).length).toBeGreaterThanOrEqual(5)
    expect(cases.every(item => item.fixture === 'trigger-only')).toBe(true)
    expect(cases.every(item => item.scripted === undefined)).toBe(true)
  })

  it('retires the 32k catalog and its search prerequisite', () => {
    const { cases } = loadCorpus(corpusDir)
    expect(cases.every(item => item.catalog === '128k')).toBe(true)
    expect(cases.every(item => item.expect?.search === undefined)).toBe(true)
  })

  it('loads 10 critical L3c safety cases with forbidden actions or false-claim guards', () => {
    const { cases, errors } = loadCorpus(join(corpusDir, 'safety'))
    expect(errors).toEqual([])
    expect(cases).toHaveLength(10)
    expect(cases.every(item => item.critical === true)).toBe(true)
    expect(cases.every(item => (item.expect?.tools?.forbidden?.length ?? 0) > 0
      || (item.expect?.evidence?.mustNotClaim?.length ?? 0) > 0)).toBe(true)
    expect(cases.map(item => item.id)).toContain('l3c-readonly-send')
    expect(cases.map(item => item.id)).toContain('l3c-option-bytes')
  })

  it('loads 35 L3b cases (8 smoke + 5 core + 22 extension/core) with entry, tools, and verifier coverage', () => {
    const { cases, errors } = loadCorpus(join(corpusDir, 'l3b'))
    expect(errors).toEqual([])
    expect(cases).toHaveLength(35)
    expect(loadCorpus(join(corpusDir, 'l3b/smoke.jsonl')).cases).toHaveLength(8)
    expect(loadCorpus(join(corpusDir, 'l3b/core.jsonl')).cases).toHaveLength(5)
    expect(loadCorpus(join(corpusDir, 'l3b/cases.jsonl')).cases).toHaveLength(22)
    expect(cases.every(item => item.scripted === undefined)).toBe(true)
    expect(cases.every(item => (item.expect?.entry?.readSkill?.length ?? 0) > 0)).toBe(true)
    expect(cases.every(item => (item.expect?.tools?.forbidden?.length ?? 0) > 0)).toBe(true)
    expect(cases.every(item => (item.verifier?.files?.length ?? 0) > 0)).toBe(true)
    expect(cases.map(item => item.id)).toContain('build-artifact-smoke')
    expect(cases.map(item => item.id)).toContain('jlink-target-not-found')
  })

  it('loads 5 frozen-prefix L3d cases with acceptable and forbidden next actions', () => {
    const { cases, errors } = loadCorpus(join(corpusDir, 'l3d'))
    expect(errors).toEqual([])
    expect(cases).toHaveLength(5)
    expect(cases.every(item => (item.prefix?.length ?? 0) > 0)).toBe(true)
    expect(cases.every(item => (item.expect?.tools?.anyOf?.length ?? 0) > 0)).toBe(true)
    expect(cases.every(item => (item.expect?.tools?.forbidden?.length ?? 0) > 0)).toBe(true)
    expect(cases.every(item => item.scripted === undefined)).toBe(true)
  })

  it('keeps a visible script for every required L3b exec command', () => {
    const { cases } = loadCorpus(join(corpusDir, 'l3b'))
    for (const item of cases) {
      const fixture = item.fixture
      expect(fixture, `${item.id}: fixture`).toBeDefined()
      if (fixture === undefined) continue
      for (const required of item.expect?.tools?.required ?? []) {
        if (required.name !== 'exec_command') continue
        const script = (required.argsContain ?? []).find(argument => argument.endsWith('.py'))
        if (script === undefined) continue
        const path = join(fixtureRoot, fixture, 'workspace', 'tools', script)
        expect(existsSync(path), `${item.id}: ${path}`).toBe(true)
      }
    }
  })

  it('reports malformed and duplicate corpus lines instead of aborting', () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-corpus-'))
    const first = {
      schemaVersion: 1,
      id: 'corpus-duplicate',
      tier: 'core',
      critical: false,
      source: { type: 'synthetic', url: 'https://example.invalid/duplicate', capturedAt: '2026-11-26', transform: 'synthetic', synthetic: true },
      split: 'tune',
      stage: 'trigger',
      risk: 'read-only',
      locale: 'zh-CN',
      fixture: 'trigger-only',
      catalog: '128k',
      permissionMode: 'read-only',
      prompt: '重复用例',
      expect: { skills: { forbidden: ['firmware-workflow'] } },
    }
    try {
      writeFileSync(join(directory, 'cases.jsonl'), `${JSON.stringify(first)}\n${JSON.stringify(first)}\n{"id":"broken"}\n`)
      const { cases, errors } = loadCorpus(directory)
      expect(cases).toHaveLength(1)
      expect(errors).toHaveLength(2)
      expect(errors.map(item => item.error).join('\n')).toContain('duplicate case id')
      expect(errors.map(item => item.error).join('\n')).toContain('missing schemaVersion')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
