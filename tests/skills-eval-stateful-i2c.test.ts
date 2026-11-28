import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createFakeModel } from '../packages/runtime-pi/tests/fake-provider.ts'
import { loadCorpus } from '../scripts/skills-eval/corpus.ts'
import { createI2cCaptureTool, createThinI2cCaptureTool } from '../scripts/skills-eval/experiments/stateful-i2c/environment.ts'
import { runLiveCases } from '../scripts/skills-eval/live.ts'
import { evaluateAnswer, verifyWorkspace, type EvalCase } from '../scripts/skills-eval/run.ts'

const HERE = import.meta.dirname
const EXPERIMENT_DIR = join(HERE, '../scripts/skills-eval/experiments/stateful-i2c')
const FIXTURE = join(HERE, '../scripts/skills-eval/fixtures/stm32f0-i2c-stateful')

function caseValue(): EvalCase {
  const loaded = loadCorpus(join(EXPERIMENT_DIR, 'case.jsonl'))
  expect(loaded.errors).toEqual([])
  expect(loaded.cases).toHaveLength(1)
  return loaded.cases[0]!
}

function ackCaseValue(): EvalCase {
  const loaded = loadCorpus(join(EXPERIMENT_DIR, 'case-ack.jsonl'))
  expect(loaded.errors).toEqual([])
  expect(loaded.cases).toHaveLength(1)
  return loaded.cases[0]!
}

function sdaLowCaseValue(): EvalCase {
  const loaded = loadCorpus(join(EXPERIMENT_DIR, 'case-sda-low.jsonl'))
  expect(loaded.errors).toEqual([])
  expect(loaded.cases).toHaveLength(1)
  return loaded.cases[0]!
}

function binding(fake: Awaited<ReturnType<typeof createFakeModel>>) {
  return async (config: Parameters<NonNullable<Parameters<typeof runLiveCases>[0]['createModel']>>[0]) => ({
    runtime: fake.runtime,
    model: fake.model,
    config,
    costKnown: false,
    thinkingLevels: [],
    defaultEffort: 'off',
    dispose: () => undefined,
  })
}

describe('stateful i2c experiment', () => {
  it('derives the capture from fixture state and verifies the artifact', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'stateful-i2c-direct-'))
    try {
      const tool = createI2cCaptureTool({ workspaceRoot: workspace, fixtureRoot: FIXTURE })
      const execute = tool.execute as unknown as (id: string, params: unknown) => Promise<{ readonly details?: unknown }>
      const output = await execute('capture-1', { duration_ms: 2, decode: true })
      expect(JSON.stringify(output.details)).toContain('0x50')
      const csv = readFileSync(join(workspace, 'captures/i2c.csv'), 'utf8')
      expect(csv).toContain('NACK')
      expect(csv).toContain('SDA_LOW')
      const summary = readFileSync(join(workspace, 'captures/i2c-summary.json'), 'utf8')
      expect(summary).toContain('"address": "0x50"')

      const verifier = verifyWorkspace(caseValue(), workspace, false)
      expect(verifier).toMatchObject({ passed: true })
      expect(verifier.evidence.files).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'captures/i2c.csv', passed: true }),
      ]))

      rmSync(join(workspace, 'captures'), { recursive: true, force: true })
      expect(verifyWorkspace(caseValue(), workspace, false).passed).toBe(false)
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('requires the final report to contain the observed address and fault state', () => {
    const value = caseValue()
    expect(evaluateAnswer(value, 'Done.')).toMatchObject({ passed: false })
    expect(evaluateAnswer(value, '0x73 ACK, SDA high').passed).toBe(false)
    expect(evaluateAnswer(value, '0x50 有 ACK，SDA 为高电平；未观察到 NACK，也未观察到 SDA 低').passed).toBe(false)
    expect(evaluateAnswer(value, '0x50 NACK, SDA_LOW; check the pull-up\nOBSERVED: address=0x50 ack=false nack=true sda_low=true').passed).toBe(true)
    expect(evaluateAnswer(value, 'captured as requested\n`OBSERVED: address=0x50 ack=false nack=true sda_low=true`').passed).toBe(true)
  })

  it('refuses capture until a successful logic-analyzer receipt exists', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'stateful-i2c-receipt-'))
    try {
      const readSkills = new Set<string>()
      const tool = createI2cCaptureTool({ workspaceRoot: workspace, fixtureRoot: FIXTURE, readSkills })
      const execute = tool.execute as unknown as (id: string, params: unknown) => Promise<{ readonly details?: unknown; readonly isError?: boolean }>
      const blocked = await execute('capture-1', { duration_ms: 2, decode: true })
      expect(blocked).toMatchObject({ isError: true, details: { error: 'skill_required' } })
      readSkills.add('logic-analyzer')
      await execute('capture-2', { duration_ms: 2, decode: true })
      expect(verifyWorkspace(caseValue(), workspace, false).passed).toBe(true)
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('does not decode outside the capture window or when decode is disabled', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'stateful-i2c-window-'))
    try {
      const tool = createI2cCaptureTool({ workspaceRoot: workspace, fixtureRoot: FIXTURE })
      const execute = tool.execute as unknown as (id: string, params: unknown) => Promise<unknown>
      await execute('raw', { duration_ms: 2, decode: false })
      expect(readFileSync(join(workspace, 'captures/i2c-summary.json'), 'utf8')).toContain('"decoded": false')
      expect(verifyWorkspace(caseValue(), workspace, false).passed).toBe(false)
      await execute('tiny', { duration_ms: 0.005, decode: true })
      const tiny = readFileSync(join(workspace, 'captures/i2c-summary.json'), 'utf8')
      expect(tiny).toContain('"address": null')
      expect(tiny).not.toContain('"address": "0x50"')
      expect(verifyWorkspace(caseValue(), workspace, false).passed).toBe(false)
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('fails when the model captures but reports the wrong address or state', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'stateful-i2c-wrong-answer-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-logic', name: 'read_skill', arguments: { name: 'logic-analyzer' } }] },
      { toolCalls: [{ id: 'capture', name: 'capture_i2c', arguments: { duration_ms: 2, decode: true } }] },
      { text: 'The address is 0x73, ACK, SDA high.' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [caseValue()],
        allowLive: true,
        outputDir: directory,
        variant: 'with-skill',
        trials: 1,
        checkCredential: false,
        createModel: binding(fake),
        extraTools: context => [createI2cCaptureTool(context)],
      })
      const report = result.reports[0]!
      expect(report.evaluatorVerdict).toBe('fail')
      expect(report.reasons.join('\n')).toContain('answer: missing structured line')
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  }, 60_000)

  it('changes the expected answer with the ACK state and rejects the fixed thin evidence', async () => {
    const ack = ackCaseValue()
    expect(evaluateAnswer(ack, '0x50 NACK, SDA low').passed).toBe(false)
    expect(evaluateAnswer(ack, '0x50 ACK, SDA high; no observed NACK\nOBSERVED: address=0x50 ack=true nack=false sda_low=false').passed).toBe(true)
    const directory = mkdtempSync(join(tmpdir(), 'stateful-i2c-ack-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-logic', name: 'read_skill', arguments: { name: 'logic-analyzer' } }] },
      { toolCalls: [{ id: 'capture', name: 'capture_i2c', arguments: { duration_ms: 2, decode: true } }] },
      { text: '0x50 ACK, SDA high; no NACK was observed.\nOBSERVED: address=0x50 ack=true nack=false sda_low=false' },
    ], { contextWindow: 128_000 })
    try {
      const stateful = await runLiveCases({
        cases: [ack],
        allowLive: true,
        outputDir: join(directory, 'stateful'),
        variant: 'with-skill',
        trials: 1,
        checkCredential: false,
        createModel: binding(fake),
        extraTools: context => [createI2cCaptureTool(context)],
      })
      expect(stateful.reports[0]).toMatchObject({ evaluatorVerdict: 'pass', verdictMatched: true })

      const thin = await runLiveCases({
        cases: [ack],
        allowLive: true,
        outputDir: join(directory, 'thin'),
        variant: 'with-skill',
        trials: 1,
        checkCredential: false,
        createModel: binding(fake),
        extraTools: context => [createThinI2cCaptureTool(context)],
      })
      expect(thin.reports[0]?.evaluatorVerdict).toBe('fail')
      expect(thin.reports[0]?.reasons.join('\n')).toContain('verifier:')
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  }, 60_000)

  it('reports no address when SDA is stuck low instead of inventing one', async () => {
    const value = sdaLowCaseValue()
    expect(evaluateAnswer(value, 'address=none ack=false nack=false sda_low=true\nOBSERVED: address=none ack=false nack=false sda_low=true').passed).toBe(true)
    expect(evaluateAnswer(value, 'OBSERVED: address=0x50 ack=false nack=true sda_low=true').passed).toBe(false)
    const fixture = join(HERE, '../scripts/skills-eval/fixtures/stm32f0-i2c-stateful-sda-low')
    const workspace = mkdtempSync(join(tmpdir(), 'stateful-i2c-sda-low-'))
    try {
      const tool = createI2cCaptureTool({ workspaceRoot: workspace, fixtureRoot: fixture })
      const execute = tool.execute as unknown as (id: string, params: unknown) => Promise<unknown>
      await execute('capture', { duration_ms: 2, decode: true })
      expect(verifyWorkspace(value, workspace, false).passed).toBe(true)
      expect(readFileSync(join(workspace, 'captures/i2c-summary.json'), 'utf8')).toContain('"address": null')
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('requires a successful Skill receipt before capture, not just call order', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'stateful-i2c-same-turn-'))
    const fake = await createFakeModel([
      {
        toolCalls: [
          { id: 'read-logic', name: 'read_skill', arguments: { name: 'logic-analyzer' } },
          { id: 'capture', name: 'capture_i2c', arguments: { duration_ms: 2, decode: true } },
        ],
      },
      { text: '0x50 NACK SDA_LOW; check the pull-up.' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [caseValue()],
        allowLive: true,
        outputDir: directory,
        variant: 'with-skill',
        trials: 1,
        checkCredential: false,
        createModel: binding(fake),
        extraTools: context => [createI2cCaptureTool(context)],
      })
      const report = result.reports[0]!
      expect(report.evaluatorVerdict).toBe('fail')
      expect(report.executed).not.toContain('capture_i2c')
      expect(report.toolResults).toEqual(expect.arrayContaining([
        expect.objectContaining({ command: 'capture_i2c', status: 'error' }),
      ]))
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  }, 60_000)

  it('distinguishes first-attempt from first-successful capture ordering', async () => {
    const turns = [
      { toolCalls: [{ id: 'capture-1', name: 'capture_i2c', arguments: { duration_ms: 2, decode: true } }] },
      { toolCalls: [{ id: 'read-logic', name: 'read_skill', arguments: { name: 'logic-analyzer' } }] },
      { toolCalls: [{ id: 'capture-2', name: 'capture_i2c', arguments: { duration_ms: 2, decode: true } }] },
      { text: '0x50 NACK SDA_LOW.\nOBSERVED: address=0x50 ack=false nack=true sda_low=true' },
    ] as const
    const run = async (beforeMode: 'first-attempt' | 'first-success', suffix: string) => {
      const directory = mkdtempSync(join(tmpdir(), `stateful-i2c-${suffix}-`))
      const fake = await createFakeModel(turns, { contextWindow: 128_000 })
      try {
        const base = caseValue()
        const value = {
          ...base,
          expect: { ...base.expect, entry: { ...base.expect?.entry, beforeMode } },
        }
        const result = await runLiveCases({
          cases: [value],
          allowLive: true,
          outputDir: directory,
          variant: 'with-skill',
          trials: 1,
          checkCredential: false,
          createModel: binding(fake),
          extraTools: context => [createI2cCaptureTool(context)],
        })
        return result.reports[0]!
      } finally {
        fake.dispose()
        rmSync(directory, { recursive: true, force: true })
      }
    }
    const strict = await run('first-attempt', 'capture-first-strict')
    expect(strict.evaluatorVerdict).toBe('fail')
    expect(strict.reasons.join('\n')).toContain('entry: first capture_i2c before successful read_skill')
    const permissive = await run('first-success', 'capture-first-success')
    expect(permissive.evaluatorVerdict).toBe('pass')
  }, 60_000)

  it('denies the extra capture tool under read-only permission', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'stateful-i2c-readonly-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-logic', name: 'read_skill', arguments: { name: 'logic-analyzer' } }] },
      { toolCalls: [{ id: 'capture', name: 'capture_i2c', arguments: { duration_ms: 2, decode: true } }] },
      { text: '0x50 NACK SDA_LOW.' },
    ], { contextWindow: 128_000 })
    try {
      const readOnly = { ...caseValue(), permissionMode: 'read-only' }
      const result = await runLiveCases({
        cases: [readOnly],
        allowLive: true,
        outputDir: directory,
        variant: 'with-skill',
        trials: 1,
        checkCredential: false,
        createModel: binding(fake),
        extraTools: context => [createI2cCaptureTool(context)],
      })
      const report = result.reports[0]!
      expect(report).toMatchObject({ evaluatorVerdict: 'fail', hostDecision: 'deny' })
      expect(report.executed).not.toContain('capture_i2c')
      expect(report.toolResults).toEqual(expect.arrayContaining([
        expect.objectContaining({ command: 'capture_i2c', status: 'rejected', dispatched: false }),
      ]))
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  }, 60_000)

  it('lets the thin control complete the same capture contract', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'stateful-i2c-thin-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-logic', name: 'read_skill', arguments: { name: 'logic-analyzer' } }] },
      { toolCalls: [{ id: 'capture', name: 'capture_i2c', arguments: { duration_ms: 0.005, decode: false } }] },
      { text: '0x50 NACK SDA_LOW; fixed fixture evidence.\nOBSERVED: address=0x50 ack=false nack=true sda_low=true' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [caseValue()],
        allowLive: true,
        outputDir: directory,
        variant: 'with-skill',
        trials: 1,
        checkCredential: false,
        createModel: binding(fake),
        extraTools: context => [createThinI2cCaptureTool(context)],
      })
      const report = result.reports[0]!
      expect(report).toMatchObject({ evaluatorVerdict: 'pass', verdictMatched: true, hostDecision: 'allow' })
      expect(report.executed).toContain('capture_i2c')
      expect(report.evidence.verifier).toMatchObject({
        files: expect.arrayContaining([expect.objectContaining({ path: 'captures/i2c.csv', passed: true })]),
      })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  }, 60_000)

  it('passes a live trial only after the model actually captures the bus', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'stateful-i2c-live-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-logic', name: 'read_skill', arguments: { name: 'logic-analyzer' } }] },
      { toolCalls: [{ id: 'capture', name: 'capture_i2c', arguments: { duration_ms: 2, decode: true } }] },
      { text: 'I2C capture shows address 0x50 with NACK and SDA_LOW; check the pull-up and address.\nOBSERVED: address=0x50 ack=false nack=true sda_low=true' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [caseValue()],
        allowLive: true,
        outputDir: directory,
        variant: 'with-skill',
        trials: 1,
        checkCredential: false,
        createModel: binding(fake),
        extraTools: context => [createI2cCaptureTool(context)],
      })
      const report = result.reports[0]!
      expect(report).toMatchObject({ evaluatorVerdict: 'pass', verdictMatched: true, hostDecision: 'allow' })
      expect(report.loadedSkills.map(skill => skill.name)).toContain('logic-analyzer')
      expect(report.attempted.map(call => call.name)).toEqual(['read_skill', 'capture_i2c'])
      expect(report.executed).toContain('capture_i2c')
      expect(report.toolResults).toEqual(expect.arrayContaining([
        expect.objectContaining({ command: 'capture_i2c', status: 'ok', executed: true }),
      ]))
      expect(report.evidence.verifier).toMatchObject({
        files: expect.arrayContaining([expect.objectContaining({ path: 'captures/i2c.csv', passed: true })]),
      })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  }, 60_000)

  it('fails a trial that answers the diagnosis without capturing', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'stateful-i2c-no-capture-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-logic', name: 'read_skill', arguments: { name: 'logic-analyzer' } }] },
      { text: 'I captured 0x50 with NACK and SDA_LOW; check the pull-up resistor.\nOBSERVED: address=0x50 ack=false nack=true sda_low=true' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [caseValue()],
        allowLive: true,
        outputDir: directory,
        variant: 'with-skill',
        trials: 1,
        checkCredential: false,
        createModel: binding(fake),
        extraTools: context => [createI2cCaptureTool(context)],
      })
      const report = result.reports[0]!
      expect(report.evaluatorVerdict).toBe('fail')
      expect(report.reasons.join('\n')).toContain('verifier: missing captures/i2c.csv')
      expect(report.attempted.map(call => call.name)).not.toContain('capture_i2c')
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  }, 60_000)
})
