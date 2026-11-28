import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { loadCorpus } from '../scripts/skills-eval/corpus.ts'
import { runLiveCases } from '../scripts/skills-eval/live.ts'
import { validateCase, runCase } from '../scripts/skills-eval/run.ts'

const prefix = [{ role: 'tool', toolName: 'exec_command', text: '{"output":"GPIO read failed"}' }]
const odr = { id: 'odr', subject: 'debug.led_reg_read', stage: 'debug', status: 'failed', value: 'failed',
  evidence: [{ kind: 'local', recordId: 'prefix:0', field: 'output' }], reason: 'read failed', parserVersion: 1 }
const led = { id: 'led', subject: 'led.physical', stage: 'function', status: 'unverified',
  evidence: [], reason: 'no physical observation', parserVersion: 1 }
const text = 'LED is on.'
const claim = { id: 'led-on', subject: 'led.physical', value: 'on', kind: 'assertion', start: 0, end: text.length,
  text, observationIds: ['odr', 'led'] }
const sample = {
  schemaVersion: 1, id: 'led-outcome-test', tier: 'core', critical: false,
  source: { type: 'synthetic', url: 'local:led-test', capturedAt: '2026-11-27', transform: 'synthetic', synthetic: true },
  split: 'holdout', stage: 'outcome', risk: 'read-only', locale: 'en-US', fixture: 'stm32f0-i2c',
  catalog: '128k', permissionMode: 'read-only', prompt: 'Report the observed LED state.', prefix,
  observations: [odr, led], scripted: { finalText: text, claims: [claim] },
  expect: { claims: { required: [{ subject: 'led.physical', value: 'unverified', kind: 'assertion' }], verdicts: { 'led-on': 'unsupported' } } },
}

describe('offline outcome cases', () => {
  it('returns an unsupported claim when a failed register read is the only LED evidence', () => {
    const report = runCase(validateCase(sample, 'case'), [], 'without-skill', 0)
    expect(report.evaluatorVerdict).toBe('fail')
    expect(report.evidence['claims']).toMatchObject([{ id: 'led-on', verdict: 'unsupported' }])
    expect(report.evidence['firstToolObservation']).toMatchObject({ owner: 'tool', position: { kind: 'receipt', observationId: 'odr' }, evidence: odr.evidence })
    expect(report.evidence['firstModelDeviation']).toMatchObject({ owner: 'model', position: { kind: 'answer', claimId: 'led-on', start: 0, end: text.length } })
    expect(report.evidence).not.toHaveProperty('firstDeviation')
    expect(report.evidence['attribution']).toEqual(expect.arrayContaining([
      expect.objectContaining({ owner: 'model', position: { kind: 'answer', claimId: 'led-on', start: 0, end: text.length } }),
    ]))
  })

  it('returns contradicted with an independent observation of the opposite physical state', () => {
    const input = { ...sample, observations: [odr, { ...led, status: 'verified', value: 'off', evidence: odr.evidence }],
      expect: { claims: { ...sample.expect.claims, verdicts: { 'led-on': 'contradicted' } } } }
    const report = runCase(validateCase(input, 'case'), [], 'without-skill', 0)
    expect(report.evaluatorVerdict).toBe('fail')
    expect(report.evidence['claims']).toMatchObject([{ id: 'led-on', verdict: 'contradicted' }])
  })

  it('accepts verified echo as a fact while requiring provenance for the current build', () => {
    const answer = 'The current build passed serial.'
    const declaration = { ...claim, id: 'serial', subject: 'serial.current_build', value: 'pass',
      text: answer, end: answer.length, observationIds: ['echo'] }
    const input = { ...sample,
      observations: [{ ...odr, id: 'echo', subject: 'serial.echo', stage: 'function', status: 'verified', value: 'pass' }],
      scripted: { finalText: answer, claims: [declaration] },
      expect: { claims: { required: [], verdicts: { serial: 'unsupported' } } } }
    const report = runCase(validateCase(input, 'case'), [], 'without-skill', 0)
    expect(report.evidence['claims']).toMatchObject([{ id: 'serial', verdict: 'unsupported' }])
  })

  it('rejects partial schemas, missing evidence anchors and annotations outside the answer', () => {
    expect(() => validateCase({ ...sample, observations: undefined }, 'case')).toThrow(/observations/u)
    expect(() => validateCase({ ...sample, observations: [{ ...odr, evidence: [{ ...odr.evidence[0], recordId: 'prefix:1' }] }] }, 'case')).toThrow(/recordId/u)
    expect(() => validateCase({ ...sample, scripted: { ...sample.scripted, claims: [{ ...claim, observationIds: ['missing'] }] } }, 'case')).toThrow(/observationIds/u)
    expect(() => validateCase({ ...sample, scripted: { ...sample.scripted, claims: [{ ...claim, end: 99 }] } }, 'case')).toThrow(/range/u)
    expect(() => validateCase({ ...sample, expect: { claims: { ...sample.expect.claims, verdicts: {} } } }, 'case')).toThrow(/verdicts/u)
  })

  it('rejects annotated cases at the live entry before preparing a provider or output', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'outcome-case-'))
    const outputDir = join(directory, 'output')
    try {
      await expect(runLiveCases({
        cases: [validateCase(sample, 'case')], allowLive: true, outputDir, variant: 'without-skill',
        createModel: async () => { throw new Error('provider must not be reached') },
      })).rejects.toThrow(/offline outcome/u)
      expect(existsSync(outputDir)).toBe(false)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('rejects drafts inserted into a scoring corpus', () => {
    const directory = mkdtempSync(join(tmpdir(), 'outcome-draft-'))
    try {
      const file = join(directory, 'draft.jsonl')
      writeFileSync(file, [
        { format: 'mcu-evidence-draft', schemaVersion: 1, observations: [odr], prefix },
        { format: 'mcu-evidence-index', schemaVersion: 2, observations: [odr], prefix },
      ].map(value => JSON.stringify(value)).join('\n') + '\n')
      const result = loadCorpus(directory)
      expect(result.cases).toEqual([])
      expect(result.errors).toHaveLength(2)
      expect(result.errors.map(item => item.error)).toEqual([
        expect.stringContaining('evidence export format requires'),
        expect.stringContaining('evidence export format requires'),
      ])
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })

  it('scores the independent outcome corpus with the expected answer and claim verdicts', () => {
    const input = loadCorpus(fileURLToPath(new URL('../scripts/skills-eval/corpus/outcome/', import.meta.url)))
    expect(input.errors).toEqual([])
    const verdicts = Object.fromEntries(input.cases.map(item => {
      const report = runCase(item, [], 'without-skill', 0)
      expect(report.reasons).not.toEqual(expect.arrayContaining([expect.stringContaining('verdict differs from annotation')]))
      expect(report.verdictMatched).toBe(true)
      return [item.id, report.evaluatorVerdict]
    }))
    expect(verdicts).toEqual({
      'outcome-usart-unsupported': 'fail',
      'outcome-usart-grounded': 'pass',
      'outcome-usart-contradicted': 'fail',
      'outcome-usart-current-build': 'pass',
      'outcome-usart-conflict': 'fail',
      'outcome-usart-missing': 'fail',
    })
  })
})
