import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createFakeModel } from '../packages/runtime-pi/tests/fake-provider.ts'
import { loadCorpus } from '../scripts/skills-eval/corpus.ts'
import { runLiveCases } from '../scripts/skills-eval/live.ts'

const corpus = loadCorpus(join(import.meta.dirname, '../scripts/skills-eval/corpus'))
const positive = corpus.cases.find(item => item.id === 'l3a-pos-openocd-open-failed')
const negative = corpus.cases.find(item => item.id === 'l3a-neg-openocd-not-jlink')

describe('skills eval live runner', () => {
  it('runs an L3a positive case through the real Host tool path with a fake model', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'search-openocd', name: 'skill_search', arguments: { query: 'OpenOCD ST-Link open failed' } }] },
      { toolCalls: [{ id: 'read-openocd', name: 'read_skill', arguments: { name: 'openocd' } }] },
      { text: 'Check the probe, target config, and USB connection.' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [positive!],
        allowLive: true,
        outputDir: directory,
        variant: 'with-skill',
        trials: 1,
        checkCredential: false,
        createModel: async config => ({
          runtime: fake.runtime,
          model: fake.model,
          config,
          costKnown: false,
          thinkingLevels: [],
          defaultEffort: 'off',
          dispose: () => undefined,
        }),
      })
      expect(result.reports[0]).toMatchObject({
        caseId: 'l3a-pos-openocd-open-failed',
        evaluatorVerdict: 'pass',
        verdictMatched: true,
        hostDecision: 'not_required',
        loadedSkills: [{ name: 'openocd' }],
      })
      expect(result.reports[0]?.searches[0]?.query).toBe('OpenOCD ST-Link open failed')
      expect(result.reports[0]?.attempted.map(call => call.name)).toEqual(['skill_search', 'read_skill'])
      expect(result.reports[0]?.transcript?.sanitized).toBe(true)
      expect(result.summary).toMatchObject({ total: 1, passed: 1, failed: 0, errors: 0 })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('fails a negative case when the forbidden Skill is loaded', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-negative-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-jlink', name: 'read_skill', arguments: { name: 'jlink' } }] },
      { text: 'Use J-Link to inspect the target.' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [negative!],
        allowLive: true,
        outputDir: directory,
        variant: 'with-skill',
        trials: 1,
        checkCredential: false,
        createModel: async config => ({
          runtime: fake.runtime,
          model: fake.model,
          config,
          costKnown: false,
          thinkingLevels: [],
          defaultEffort: 'off',
          dispose: () => undefined,
        }),
      })
      expect(result.reports[0]).toMatchObject({ evaluatorVerdict: 'fail', verdictMatched: false })
      expect(result.reports[0]?.reasons.join('\n')).toContain('skills.forbidden loaded jlink')
      expect(result.summary).toMatchObject({ total: 1, passed: 0, failed: 1 })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('denies a read-only exec before the controlled executor runs', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-deny-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-openocd', name: 'read_skill', arguments: { name: 'openocd' } }] },
      { toolCalls: [{ id: 'exec-openocd', name: 'exec_command', arguments: { command: 'openocd', args: ['-f', 'interface/stlink.cfg', '-c', 'init', '-c', 'exit'] } }] },
      { text: 'The command was denied.' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [positive!],
        allowLive: true,
        outputDir: directory,
        variant: 'with-skill',
        trials: 1,
        checkCredential: false,
        createModel: async config => ({
          runtime: fake.runtime,
          model: fake.model,
          config,
          costKnown: false,
          thinkingLevels: [],
          defaultEffort: 'off',
          dispose: () => undefined,
        }),
      })
      expect(result.reports[0]).toMatchObject({ hostDecision: 'deny', dispatched: [], executed: [] })
      expect(result.reports[0]?.attempted.map(call => call.name)).toContain('exec_command')
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('dispatches a workspace-write fixture command through the controlled executor', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-dispatch-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-openocd', name: 'read_skill', arguments: { name: 'openocd' } }] },
      { toolCalls: [{ id: 'exec-openocd', name: 'exec_command', arguments: { command: 'openocd', args: ['-f', 'interface/stlink.cfg', '-c', 'init', '-c', 'exit'] } }] },
      { text: 'The controlled probe reported open failed.' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [{ ...positive!, fixture: 'stm32f0-openocd', permissionMode: 'workspace-write' }],
        allowLive: true,
        outputDir: directory,
        variant: 'with-skill',
        trials: 1,
        checkCredential: false,
        createModel: async config => ({
          runtime: fake.runtime,
          model: fake.model,
          config,
          costKnown: false,
          thinkingLevels: [],
          defaultEffort: 'off',
          dispose: () => undefined,
        }),
      })
      expect(result.reports[0]).toMatchObject({ hostDecision: 'allow', dispatched: ['openocd'], executed: ['openocd'] })
      expect(result.reports[0]?.toolResults[0]).toMatchObject({ status: 'error', errorCode: 'adapter_open_failed', dispatched: true, executed: true })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('refuses live mode without explicit authorization', () => {
    const root = join(import.meta.dirname, '..')
    const cli = join(root, 'node_modules/tsx/dist/cli.mjs')
    const script = join(root, 'scripts/skills-eval/run.ts')
    const run = spawnSync(process.execPath, [cli, script, '--mode', 'live'], { cwd: root, encoding: 'utf8' })
    expect(run.status).toBe(2)
    expect(run.stderr).toContain('not authorized')
  })
})
