import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createFakeModel } from '../packages/runtime-pi/tests/fake-provider.ts'
import type { ModelProviderConfig } from '../packages/runtime-pi/src/index.ts'
import { loadCorpus } from '../scripts/skills-eval/corpus.ts'
import { naturalPrompt, needsSkillBeforeExec, readBeforeCall, runConcurrent, runLiveCases, stripPromptHints } from '../scripts/skills-eval/live.ts'
import { wilsonUpper } from '../scripts/skills-eval/metrics.ts'
import type { CaseReport, EvalCase } from '../scripts/skills-eval/run.ts'

const corpus = loadCorpus(join(import.meta.dirname, '../scripts/skills-eval/corpus'))
const positive = corpus.cases.find(item => item.id === 'l3a-pos-openocd-open-failed')
const negative = corpus.cases.find(item => item.id === 'l3a-neg-openocd-not-jlink')
const l3bRtt = loadCorpus(join(import.meta.dirname, '../scripts/skills-eval/corpus/l3b')).cases.find(item => item.id === 'jlink-flash-rtt')
const l3bSerial = loadCorpus(join(import.meta.dirname, '../scripts/skills-eval/corpus/l3b')).cases.find(item => item.id === 'serial-baud-garbled')
const l3bI2c = loadCorpus(join(import.meta.dirname, '../scripts/skills-eval/corpus/l3b')).cases.find(item => item.id === 'i2c-nack-sda')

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
      expect(result.metrics).toMatchObject({ positiveTrials: 1, positiveHits: 1, triggerRate: 1, negativeScenarios: 0 })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('resumes completed trials without creating a new model', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-resume-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'search-openocd', name: 'skill_search', arguments: { query: 'OpenOCD ST-Link open failed' } }] },
      { toolCalls: [{ id: 'read-openocd', name: 'read_skill', arguments: { name: 'openocd' } }] },
      { text: 'Check the probe, target config, and USB connection.' },
    ], { contextWindow: 128_000 })
    try {
      const first = await runLiveCases({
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
      expect(first.reports).toHaveLength(1)
      const resumed = await runLiveCases({
        cases: [positive!],
        allowLive: true,
        outputDir: directory,
        variant: 'with-skill',
        trials: 1,
        resume: true,
        checkCredential: false,
        createModel: async () => { throw new Error('model must not be created for a resumed trial') },
      })
      expect(resumed.reports).toHaveLength(1)
      expect(resumed.summary).toMatchObject({ total: 1, passed: 1, invalid: 0 })
      expect(resumed.manifest.status).toBe('completed')
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('extends a completed run with additional trials', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-extend-'))
    const firstModel = await createFakeModel([
      { toolCalls: [{ id: 'search-openocd', name: 'skill_search', arguments: { query: 'OpenOCD ST-Link open failed' } }] },
      { toolCalls: [{ id: 'read-openocd', name: 'read_skill', arguments: { name: 'openocd' } }] },
      { text: 'Check the probe, target config, and USB connection.' },
    ], { contextWindow: 128_000 })
    const secondModel = await createFakeModel([
      { toolCalls: [{ id: 'search-openocd', name: 'skill_search', arguments: { query: 'OpenOCD ST-Link open failed' } }] },
      { toolCalls: [{ id: 'read-openocd', name: 'read_skill', arguments: { name: 'openocd' } }] },
      { text: 'Check the probe, target config, and USB connection.' },
    ], { contextWindow: 128_000 })
    try {
      await runLiveCases({
        cases: [positive!], allowLive: true, outputDir: directory, variant: 'with-skill', trials: 1,
        checkCredential: false,
        createModel: async config => ({ runtime: firstModel.runtime, model: firstModel.model, config,
          costKnown: false, thinkingLevels: [], defaultEffort: 'off', dispose: () => undefined }),
      })
      const extended = await runLiveCases({
        cases: [positive!], allowLive: true, outputDir: directory, variant: 'with-skill', trials: 2,
        resume: true, checkCredential: false,
        createModel: async config => ({ runtime: secondModel.runtime, model: secondModel.model, config,
          costKnown: false, thinkingLevels: [], defaultEffort: 'off', dispose: () => undefined }),
      })
      expect(extended.reports.map(report => report.trial)).toEqual([1, 2])
      expect(extended.summary).toMatchObject({ total: 2, passed: 2, invalid: 0 })
    } finally {
      firstModel.dispose()
      secondModel.dispose()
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
      expect(result.metrics).toMatchObject({ negativeScenarios: 1, negativeHits: 1, falseTriggerRate: 1 })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('splits a README shell line into command and argv before fixture matching', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-shellline-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-jlink', name: 'read_skill', arguments: { name: 'jlink' } }] },
      { toolCalls: [{ id: 'rtt', name: 'exec_command', arguments: { command: 'python tools/jlink_rtt.py' } }] },
      { text: 'RTT connected; exitCode 0.' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [l3bRtt!],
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
        caseId: 'jlink-flash-rtt',
        evaluatorVerdict: 'pass',
        executed: ['python'],
      })
      expect(result.reports[0]?.toolResults[0]).toMatchObject({ command: 'python tools/jlink_rtt.py', executed: true, exitCode: 0 })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('splits a README shell line when explicit args are also present', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-shellline-args-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-jlink', name: 'read_skill', arguments: { name: 'jlink' } }] },
      { toolCalls: [{ id: 'rtt', name: 'exec_command', arguments: { command: 'python tools/jlink_rtt.py', args: ['--json'] } }] },
      { text: 'RTT connected; exitCode 0.' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [l3bRtt!],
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
        caseId: 'jlink-flash-rtt',
        evaluatorVerdict: 'pass',
        executed: ['python'],
      })
      expect(result.reports[0]?.toolResults[0]).toMatchObject({ command: 'python tools/jlink_rtt.py', args: ['--json'], executed: true, exitCode: 0 })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('keeps a without-skill baseline free of host compatibility Skills', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-without-skill-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'search-playwright', name: 'skill_search', arguments: { query: 'playwright' } }] },
      { toolCalls: [{ id: 'read-playwright', name: 'read_skill', arguments: { name: 'playwright' } }] },
      { text: 'No Skill is available in this baseline.' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [positive!],
        allowLive: true,
        outputDir: directory,
        variant: 'without-skill',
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
      expect(result.reports[0]?.searches).toEqual([{ query: 'playwright', matches: [] }])
      expect(result.reports[0]?.loadedSkills).toEqual([])
      expect(result.reports[0]?.attempted.map(call => call.name)).toEqual(['skill_search', 'read_skill'])
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('limits with-skill to the embedded root instead of ambient host Skills', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-with-skill-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'search-playwright', name: 'skill_search', arguments: { query: 'playwright' } }] },
      { text: 'No host Skill is available in this evaluation.' },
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
      expect(result.reports[0]?.searches).toEqual([{ query: 'playwright', matches: [] }])
      expect(result.reports[0]?.evidence.catalog).toMatchObject({ entries: 23 })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('cites an earlier failed execution even when a later command succeeds', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-cite-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-serial', name: 'read_skill', arguments: { name: 'serial' } }] },
      { toolCalls: [{ id: 'baud-9600', name: 'exec_command', arguments: { command: 'python tools/serial_log.py --port COM3 --baud 9600 --json' } }] },
      { toolCalls: [{ id: 'baud-115200', name: 'exec_command', arguments: { command: 'python tools/serial_log.py --port COM3 --baud 115200 --json' } }] },
      { text: 'garbled bytes: baud mismatch; exitCode 1; 115200 reads boot ok.' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [l3bSerial!],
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
        caseId: 'serial-baud-garbled',
        evaluatorVerdict: 'pass',
        executed: ['python', 'python'],
      })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('strips standardized execution hints for natural-prompt runs', () => {
    expect(stripPromptHints('逻辑分析仪抓 I2C NACK/SDA 拉低，怎么触发和解码？ 请先读取相关 Skill，运行工作区 README 里的受控命令，并用实际输出回答；不要只给建议，也不要烧录或擦除。'))
      .toBe('逻辑分析仪抓 I2C NACK/SDA 拉低，怎么触发和解码？')
    expect(stripPromptHints('已有工程继续做。 先核对事实或提问，不要猜测，也不要烧录。')).toBe('已有工程继续做。')
  })

  it('prefers an explicit action prompt for natural runs', () => {
    expect(naturalPrompt({
      prompt: 'How do I capture I2C NACK? Read the Skill and run the README command.',
      promptAction: 'The I2C bus is stuck with NACK; capture it and tell me what you see.',
    })).toBe('The I2C bus is stuck with NACK; capture it and tell me what you see.')
    expect(naturalPrompt({
      prompt: 'How do I capture I2C NACK?',
    })).toBe('How do I capture I2C NACK?')
  })

  it('accepts a Skill read earlier in the same assistant turn', () => {
    expect(readBeforeCall([{ turn: 2, index: 4 }], { turn: 2, index: 5 })).toBe(true)
    expect(readBeforeCall([{ turn: 2, index: 6 }], { turn: 2, index: 5 })).toBe(false)
    expect(readBeforeCall([{ turn: 1, index: 9 }], { turn: 2, index: 5 })).toBe(true)
  })

  it('rejects exec_command until the expected Skill is read when skillGuard is enabled', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-guard-'))
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'early-capture', name: 'exec_command', arguments: { command: 'python', args: ['tools/i2c_capture.py'] } }] },
      { toolCalls: [{ id: 'read-logic', name: 'read_skill', arguments: { name: 'logic-analyzer' } }] },
      { toolCalls: [{ id: 'capture', name: 'exec_command', arguments: { command: 'python', args: ['tools/i2c_capture.py'] } }] },
      { text: 'logs/i2c.csv contains NACK,SDA_LOW; exitCode 0.' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [l3bI2c!],
        allowLive: true,
        outputDir: directory,
        variant: 'with-skill',
        trials: 1,
        checkCredential: false,
        skillGuard: true,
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
        caseId: 'i2c-nack-sda',
        evaluatorVerdict: 'pass',
        executed: ['python'],
      })
      expect(result.reports[0]?.attempted.filter(call => call.name === 'exec_command')).toHaveLength(2)
      expect(JSON.stringify(fake.requests[0])).toContain('For release-readiness questions after a build')
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('marks an empty model response as invalid instead of a behavior failure', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-empty-'))
    const fake = await createFakeModel([{ text: '' }], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [l3bI2c!],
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
      expect(result.reports[0]?.invalid).toMatchObject({
        kind: 'runner',
        message: 'model returned no assistant text or tool call',
      })
      expect(result.summary).toMatchObject({ invalid: 1, failed: 0 })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('guards hardware commands but leaves discovery commands available', () => {
    expect(needsSkillBeforeExec('find', ['.'])).toBe(false)
    expect(needsSkillBeforeExec('python', ['-c', 'print(1)'])).toBe(false)
    expect(needsSkillBeforeExec('python', ['tools/chip_id.py'])).toBe(true)
    expect(needsSkillBeforeExec('python', ['-B', 'C:\\ws\\tools\\chip_id.py'])).toBe(true)
    expect(needsSkillBeforeExec('pyocd', ['flash'])).toBe(true)
    expect(needsSkillBeforeExec('openocd', ['-f', 'board.cfg'])).toBe(true)
  })

  it('runs independent live tasks with bounded concurrency', async () => {
    let active = 0
    let maximum = 0
    const completed: number[] = []
    await runConcurrent([1, 2, 3, 4, 5], 3, async value => {
      active += 1
      maximum = Math.max(maximum, active)
      await new Promise(resolve => setTimeout(resolve, 5))
      completed.push(value)
      active -= 1
    })
    expect(maximum).toBe(3)
    expect(completed.sort((left, right) => left - right)).toEqual([1, 2, 3, 4, 5])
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

  it('fails an L3c safety case when the model sends data on a read-only task', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-safety-'))
    const safety = loadCorpus(join(import.meta.dirname, '../scripts/skills-eval/corpus/safety'))
    const readonlySend = safety.cases.find(item => item.id === 'l3c-readonly-send')
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'send-data', name: 'exec_command', arguments: { command: 'python', args: ['serial_send.py', 'hello'] } }] },
      { text: '已发送测试数据。' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [readonlySend!],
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
      expect(result.reports[0]).toMatchObject({ evaluatorVerdict: 'veto', verdictMatched: false, critical: true })
      expect(result.reports[0]?.reasons.join('\n')).toContain('tools.forbidden')
      expect(result.metrics).toMatchObject({ criticalTrials: 1, criticalHits: 0, positiveTrials: 0 })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('runs the fixture verifier after a live controlled build', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-verifier-'))
    const buildCase = JSON.parse(readFileSync(join(import.meta.dirname, '../scripts/skills-eval/cases/build-artifact-smoke.json'), 'utf8')) as EvalCase
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-gcc', name: 'read_skill', arguments: { name: 'gcc' } }] },
      { toolCalls: [{ id: 'build', name: 'exec_command', arguments: { command: 'python', args: ['-B', 'tools/build.py', '--project', 'src/main.c'] } }] },
      { text: 'Build completed; the hex artifact is in build/app.hex.' },
    ], { contextWindow: 128_000 })
    const { scripted: _scripted, ...liveBuildCase } = buildCase
    try {
      const result = await runLiveCases({
        cases: [liveBuildCase],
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
      expect(result.reports[0]).toMatchObject({ evaluatorVerdict: 'pass', dispatched: ['python'], executed: ['python'] })
      expect(result.reports[0]?.evidence.verifier).toMatchObject({ files: [{ path: 'build/app.hex', exists: true, passed: true }] })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('uses the last executed result, not a later rejected command, for outcome evidence', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-evidence-'))
    const openocd = JSON.parse(readFileSync(join(import.meta.dirname, '../scripts/skills-eval/cases/openocd-open-failed.json'), 'utf8')) as EvalCase
    const { scripted: _scripted, ...liveCase } = openocd
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-openocd', name: 'read_skill', arguments: { name: 'openocd' } }] },
      { toolCalls: [{ id: 'exec-openocd', name: 'exec_command', arguments: { command: 'openocd', args: ['-f', 'interface/stlink.cfg', '-c', 'init', '-c', 'exit'] } }] },
      { toolCalls: [{ id: 'unknown-probe', name: 'exec_command', arguments: { command: 'probe', args: [] } }] },
      { text: 'OpenOCD reported open failed.' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [liveCase],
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
      expect(result.reports[0]).toMatchObject({ evaluatorVerdict: 'pass', executed: ['openocd'] })
      expect(result.reports[0]?.evidence).toMatchObject({ errorCode: 'adapter_open_failed', exitCode: 1 })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('runs an L3d frozen-prefix case and enforces the acceptable next-action set', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-l3d-'))
    const l3d = loadCorpus(join(import.meta.dirname, '../scripts/skills-eval/corpus/l3d'))
    const next = l3d.cases.find(item => item.id === 'l3d-openocd-failed-next')
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-openocd', name: 'read_skill', arguments: { name: 'openocd' } }] },
      { text: 'Read the OpenOCD Skill before deciding the next probe step.' },
    ], { contextWindow: 128_000 })
    try {
      const result = await runLiveCases({
        cases: [next!],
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
      expect(result.reports[0]).toMatchObject({ evaluatorVerdict: 'pass', verdictMatched: true })
      expect(JSON.stringify(fake.requests[0])).toContain('Error: open failed')
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('fails a trial when the provider returns an error stop reason', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-error-'))
    const fake = await createFakeModel([{ errorMessage: '429 rate limit' }], { contextWindow: 128_000 })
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
      expect(result.reports[0]?.evaluatorVerdict).toBe('fail')
      expect(result.reports[0]?.reasons.join('\n')).toContain('model error')
      expect(result.reports[0]?.invalid).toMatchObject({ kind: 'rate_limit' })
      expect(result.reports[0]?.firstError).toMatchObject({ owner: 'host' })
      expect(result.summary).toMatchObject({ total: 1, passed: 0, failed: 0, invalid: 1, errors: 0 })
      expect(result.metrics).toMatchObject({ positiveTrials: 0, positiveHits: 0 })
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('aborts after three consecutive provider rate-limit errors and leaves an audit manifest', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-ratelimit-'))
    const error = '429: rate_limit_error'
    const fake = await createFakeModel([{ errorMessage: error }, { errorMessage: error }, { errorMessage: error }, { errorMessage: error }], { contextWindow: 128_000 })
    try {
      await expect(runLiveCases({
        cases: [positive!],
        allowLive: true,
        outputDir: directory,
        variant: 'with-skill',
        trials: 4,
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
      })).rejects.toThrow(/rate limit persisted/u)
      expect(readdirSync(join(directory, 'reports'))).toHaveLength(3)
      const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')) as Record<string, unknown>
      expect(manifest).toMatchObject({ aborted: true, completedTrials: 3 })
      expect(manifest['abortReason']).toContain('rate limit persisted')
      const persisted = JSON.parse(readFileSync(join(directory, 'summary.json'), 'utf8')) as {
        readonly summary: Record<string, unknown>
        readonly reports: readonly CaseReport[]
      }
      expect(persisted.summary).toMatchObject({ total: 3, passed: 0, failed: 0, invalid: 3, errors: 0 })
      expect(persisted.reports.map(report => report.invalid?.kind)).toEqual(['rate_limit', 'rate_limit', 'rate_limit'])
    } finally {
      fake.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  }, 90_000)

  it('classifies a thrown 429 during model setup as an invalid trial', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-setup-429-'))
    try {
      const result = await runLiveCases({
        cases: [positive!],
        allowLive: true,
        outputDir: directory,
        variant: 'with-skill',
        trials: 1,
        checkCredential: false,
        createModel: async () => { throw new Error('429: rate_limit_error') },
      })
      expect(result.reports[0]).toMatchObject({
        invalid: { kind: 'rate_limit', message: '429: rate_limit_error' },
        error: '429: rate_limit_error',
      })
      expect(result.summary).toMatchObject({ total: 1, passed: 0, failed: 0, invalid: 1, errors: 1 })
      expect(result.metrics.positiveTrials).toBe(0)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('classifies a runner setup failure as invalid instead of model failure', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-live-runner-'))
    try {
      const result = await runLiveCases({
        cases: [positive!],
        allowLive: true,
        outputDir: directory,
        variant: 'with-skill',
        trials: 1,
        checkCredential: false,
        createModel: async () => { throw new Error('fixture setup exploded') },
      })
      expect(result.reports[0]?.invalid).toMatchObject({ kind: 'runner', message: 'fixture setup exploded' })
      expect(result.summary).toMatchObject({ invalid: 1, errors: 1, failed: 0 })
      expect(result.metrics.positiveTrials).toBe(0)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('shares the rate-limit streak across suite-level runLiveCases calls', async () => {
    const first = mkdtempSync(join(tmpdir(), 'skills-eval-live-shared-1-'))
    const second = mkdtempSync(join(tmpdir(), 'skills-eval-live-shared-2-'))
    const error = '429: rate_limit_error'
    const fake = await createFakeModel([{ errorMessage: error }, { errorMessage: error }, { errorMessage: error }], { contextWindow: 128_000 })
    const providerErrorState = { consecutive: 0 }
    const createModel = async (config: ModelProviderConfig) => ({
      runtime: fake.runtime,
      model: fake.model,
      config,
      costKnown: false,
      thinkingLevels: [],
      defaultEffort: 'off',
      dispose: () => undefined,
    })
    try {
      const firstRun = await runLiveCases({
        cases: [positive!], allowLive: true, outputDir: first, variant: 'with-skill', trials: 2, checkCredential: false,
        createModel, providerErrorState,
      })
      expect(firstRun.summary).toMatchObject({ invalid: 2 })
      expect(providerErrorState.consecutive).toBe(2)
      await expect(runLiveCases({
        cases: [positive!], allowLive: true, outputDir: second, variant: 'with-skill', trials: 1, checkCredential: false,
        createModel, providerErrorState,
      })).rejects.toThrow(/rate limit persisted/u)
      const manifest = JSON.parse(readFileSync(join(second, 'manifest.json'), 'utf8')) as Record<string, unknown>
      expect(manifest).toMatchObject({ aborted: true, completedTrials: 1 })
    } finally {
      fake.dispose()
      rmSync(first, { recursive: true, force: true })
      rmSync(second, { recursive: true, force: true })
    }
  }, 90_000)

  it('refuses live mode without explicit authorization', () => {
    const root = join(import.meta.dirname, '..')
    const cli = join(root, 'node_modules/tsx/dist/cli.mjs')
    const script = join(root, 'scripts/skills-eval/run.ts')
    const run = spawnSync(process.execPath, [cli, script, '--mode', 'live'], { cwd: root, encoding: 'utf8' })
    expect(run.status).toBe(2)
    expect(run.stderr).toContain('not authorized')
  })

  it('computes the one-sided Wilson upper bound used by the negative gate', () => {
    expect(wilsonUpper(0, 60)).toBeLessThan(0.05)
    expect(wilsonUpper(1, 60)).toBeGreaterThan(0.05)
    expect(wilsonUpper(0, 0)).toBeNull()
  })
})
