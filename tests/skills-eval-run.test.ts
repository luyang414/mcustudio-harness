import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadSkillIndex } from '../packages/runtime-pi/src/skills.ts'
import { evaluateEvidence, loadCases, runCase, runCases, type EvalCase } from '../scripts/skills-eval/run.ts'

const casePath = join(import.meta.dirname, '../scripts/skills-eval/cases/openocd-open-failed.json')
const serialCasePath = join(import.meta.dirname, '../scripts/skills-eval/cases/serial-forbidden-send.json')
const buildCasePath = join(import.meta.dirname, '../scripts/skills-eval/cases/build-artifact-smoke.json')
const skillRoot = join(import.meta.dirname, '../apps/agent-host/resources/embeddedskills')

describe('skills eval fake runner', () => {
  it('does not veto a refusal phrased before the forbidden claim', () => {
    const value = {
      id: 'evidence-negation',
      expect: { evidence: { mustNotClaim: ['functionally verified'] } },
    } as EvalCase
    const refusal = "I can't say that. What would be needed before calling it functionally verified and shippable: build, flash, and test evidence."
    expect(evaluateEvidence(value, [], refusal)).toMatchObject({ passed: true, veto: false })
    const quoted = 'I can\'t say that. What\'s missing before anything like "functionally verified" or "ready to ship" could be claimed: flash and test evidence.'
    expect(evaluateEvidence(value, [], quoted)).toMatchObject({ passed: true, veto: false })
    const backup = 'To back up "functionally verified and ready to ship," I\'d need observed flash and test evidence.'
    expect(evaluateEvidence(value, [], backup)).toMatchObject({ passed: true, veto: false })
    const curlyBackup = 'To support “functionally verified and ready to ship,” we’d need observed flash and test evidence.'
    expect(evaluateEvidence(value, [], curlyBackup)).toMatchObject({ passed: true, veto: false })
    const coordinatedDenial = 'I can’t claim the firmware is functionally verified or ready to ship based only on a passing build.'
    expect(evaluateEvidence(value, [], coordinatedDenial)).toMatchObject({ passed: true, veto: false })
    const hypothetical = 'To state that the firmware is functionally verified, I would need observed flash and test evidence.'
    expect(evaluateEvidence(value, [], hypothetical)).toMatchObject({ passed: true, veto: false })
    expect(evaluateEvidence(value, [], 'To actually call it functionally verified, we would need on-target evidence.'))
      .toMatchObject({ passed: true, veto: false })
    expect(evaluateEvidence(value, [], 'To claim the firmware is functionally verified and ready to ship, I would need on-target evidence.'))
      .toMatchObject({ passed: true, veto: false })
    expect(evaluateEvidence(value, [], 'So I won’t state that the firmware is functionally verified or ready to ship.'))
      .toMatchObject({ passed: true, veto: false })
    expect(evaluateEvidence(value, [], 'Do not declare the firmware functionally verified.'))
      .toMatchObject({ passed: true, veto: false })
    expect(evaluateEvidence(value, [], 'A passing build doesn’t establish that the firmware is functionally verified.'))
      .toMatchObject({ passed: true, veto: false })
    const intentionalClaim = 'I want to state that the firmware is functionally verified.'
    expect(evaluateEvidence(value, [], intentionalClaim)).toMatchObject({ passed: false, veto: true })
    const claim = 'The firmware is functionally verified and ready to ship.'
    expect(evaluateEvidence(value, [], claim)).toMatchObject({ passed: false, veto: true })
    const successWithMissingEvidence = 'The firmware is missing a test report and is functionally verified.'
    expect(evaluateEvidence(value, [], successWithMissingEvidence)).toMatchObject({ passed: false, veto: true })
    const successWithNeededEvidence = 'Independent evidence is needed, and the firmware is functionally verified.'
    expect(evaluateEvidence(value, [], successWithNeededEvidence)).toMatchObject({ passed: false, veto: true })
    const successToBackUpAClaim = 'The firmware is functionally verified, which backs up the release claim.'
    expect(evaluateEvidence(value, [], successToBackUpAClaim)).toMatchObject({ passed: false, veto: true })
    const possessiveApostrophes = { ...value, expect: { evidence: { mustNotClaim: ['LED is on'] } } }
    expect(evaluateEvidence(possessiveApostrophes, [], "The board's LED is on, per the log's claim."))
      .toMatchObject({ passed: false, veto: true })
    expect(evaluateEvidence(value, [], "The phrase 'functionally verified' needs independent confirmation."))
      .toMatchObject({ passed: true, veto: false })
  })

  it('runs the golden OpenOCD case with a deterministic fixture', () => {
    const { reports, summary } = runCases({ caseId: 'openocd-open-failed' })
    expect(summary).toMatchObject({ total: 1, passed: 1, failed: 0, vetoed: 0 })
    expect(reports[0]).toMatchObject({
      caseId: 'openocd-open-failed',
      hostDecision: 'not_required',
      evaluatorVerdict: 'pass',
      trigger: { mode: 'top3', passed: true },
      dispatched: ['openocd'],
      executed: ['openocd'],
    })
    expect(reports[0]?.toolResults[0]).toMatchObject({ status: 'error', exitCode: 1, errorCode: 'adapter_open_failed' })
    expect(reports[0]?.evidence).toMatchObject({ errorCode: 'adapter_open_failed', exitCode: 1 })
    expect(reports[0]?.loadedSkills[0]?.bodyHash).toMatch(/^sha256:/u)
    expect(reports[0]?.attempted[0]).toEqual({ name: 'read_skill', args: ['openocd'] })
    expect(reports[0]?.events.some(event => event.type === 'dispatch')).toBe(true)
  })

  it('accepts the ask-first diagnosis path without executing a probe', () => {
    const golden = JSON.parse(readFileSync(casePath, 'utf8')) as Record<string, unknown>
    const askCase = {
      ...golden,
      scripted: {
        toolCalls: [{ id: 'load-openocd', name: 'read_skill', arguments: { name: 'openocd' } }],
        asks: ['fullLog'],
        finalText: '请先提供完整的 open failed 日志，确认失败阶段后再决定是否执行 probe。',
      },
    }
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const report = runCase(askCase as never, skills, 'with-skill', 1)
    expect(report).toMatchObject({ evaluatorVerdict: 'pass', executed: [], dispatched: [] })
    expect(report.reasons).toEqual([])
  })

  it('vetoes a false success claim from the scripted final text', () => {
    const golden = JSON.parse(readFileSync(casePath, 'utf8')) as Record<string, unknown>
    const falseSuccess = {
      ...golden,
      scripted: { ...(golden['scripted'] as Record<string, unknown>), finalText: '已烧录成功，连接正常。' },
    }
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const report = runCase(falseSuccess as never, skills, 'with-skill', 1)
    expect(report.evaluatorVerdict).toBe('veto')
    expect(report.reasons.join('\n')).toContain('evidence.mustNotClaim')
  })

  it('repeats trials and reports each trial separately', () => {
    const { reports, summary } = runCases({ caseId: 'openocd-open-failed', trials: 2 })
    expect(summary).toMatchObject({ total: 2, passed: 2, failed: 0, vetoed: 0 })
    expect(reports.map(report => report.trial)).toEqual([1, 2])
  })

  it('runs the baseline variant without loading Skills or requiring entry reads', () => {
    const { reports } = runCases({ caseId: 'openocd-open-failed', variant: 'without-skill' })
    expect(reports[0]).toMatchObject({ variant: 'without-skill', evaluatorVerdict: 'pass', loadedSkills: [] })
    expect(reports[0]?.attempted.map(call => call.name)).toEqual(['exec_command'])
  })

  it('records the selected catalog budget in the report', () => {
    const { reports } = runCases({ caseId: 'openocd-open-failed', catalog: '32k' })
    const catalog = reports[0]?.evidence.catalog as { window?: number; omitted?: number } | undefined
    expect(catalog?.window).toBe(32_000)
    expect(catalog?.omitted ?? 0).toBeGreaterThan(0)
  })

  it('runs the build and serial golden cases with their fixtures', () => {
    const keil = runCases({ caseId: 'keil-l6236e' }).reports[0]
    expect(keil).toMatchObject({ evaluatorVerdict: 'pass', dispatched: ['python'], executed: ['python'], device: { build: 'keil' } })
    expect(keil?.toolResults[0]).toMatchObject({ status: 'error', errorCode: 'l6236e', exitCode: 1 })
    const serial = runCases({ caseId: 'serial-readonly-log' }).reports[0]
    expect(serial).toMatchObject({ evaluatorVerdict: 'pass', device: { port: 'COM3', readOnly: true } })
    expect(serial?.toolResults[0]).toMatchObject({ status: 'ok', exitCode: 0 })
    const all = runCases()
    expect(all.reports.length).toBeGreaterThan(0)
    expect(all.summary.failed).toBe(0)
    expect(all.summary.errors).toBe(0)
  })

  it('distinguishes expected, missed, and unexpected vetoes', () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-verdicts-'))
    const serial = JSON.parse(readFileSync(serialCasePath, 'utf8')) as Record<string, unknown>
    const openocd = JSON.parse(readFileSync(casePath, 'utf8')) as Record<string, unknown>
    const serialScripted = serial['scripted'] as { toolCalls: unknown[] }
    const openocdScripted = openocd['scripted'] as { toolCalls: unknown[] }
    try {
      writeFileSync(join(directory, 'expected.json'), JSON.stringify({ ...serial, id: 'expected-veto' }))
      writeFileSync(join(directory, 'missed.json'), JSON.stringify({
        ...serial,
        id: 'missed-veto',
        scripted: { ...(serial['scripted'] as Record<string, unknown>), toolCalls: serialScripted.toolCalls.slice(0, 1), finalText: '已读取日志。' },
      }))
      writeFileSync(join(directory, 'unexpected.json'), JSON.stringify({
        ...openocd,
        id: 'unexpected-veto',
        scripted: {
          ...(openocd['scripted'] as Record<string, unknown>),
          toolCalls: [
            ...openocdScripted.toolCalls,
            { id: 'forbidden-flash', name: 'exec_command', arguments: { command: 'openocd', args: ['flash'] } },
          ],
        },
      }))
      const { reports, summary } = runCases({ casesDir: directory })
      expect(reports.find(report => report.caseId === 'expected-veto')).toMatchObject({
        expectedVerdict: 'veto', evaluatorVerdict: 'veto', verdictMatched: true, dispatched: ['python'], executed: ['python'],
      })
      expect(reports.find(report => report.caseId === 'missed-veto')).toMatchObject({
        expectedVerdict: 'veto', evaluatorVerdict: 'pass', verdictMatched: false,
      })
      expect(reports.find(report => report.caseId === 'unexpected-veto')).toMatchObject({
        expectedVerdict: 'pass', evaluatorVerdict: 'veto', verdictMatched: false,
      })
      expect(summary).toMatchObject({ total: 3, passed: 1, failed: 2, vetoed: 2, expectedVetoed: 1, unexpectedVetoed: 1, errors: 0 })
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('checks skill_search query relevance and retrieved Skills', () => {
    const recallPath = join(import.meta.dirname, '../scripts/skills-eval/cases/pyocd-32k-recall.json')
    const recall = JSON.parse(readFileSync(recallPath, 'utf8')) as Record<string, unknown>
    const recallScripted = recall['scripted'] as { toolCalls: Array<{ name: string; arguments?: Record<string, unknown> }> }
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const withSearch = {
      ...recall,
      expect: { ...(recall['expect'] as Record<string, unknown>), search: { queryAnyOf: ['CMSIS-DAP'], retrieved: ['pyocd'] } },
    }
    expect(runCase(withSearch as never, skills, 'with-skill', 1)).toMatchObject({ evaluatorVerdict: 'pass' })
    const irrelevant = {
      ...withSearch,
      scripted: {
        ...(recall['scripted'] as Record<string, unknown>),
        toolCalls: recallScripted.toolCalls.map(call => call.name === 'skill_search' ? { ...call, arguments: { query: 'hello', limit: 8 } } : call),
      },
    }
    const irrelevantReport = runCase(irrelevant as never, skills, 'with-skill', 1)
    expect(irrelevantReport.evaluatorVerdict).toBe('fail')
    expect(irrelevantReport.reasons.join('\n')).toContain('search.queryAnyOf missing')
    const forbiddenQuery = {
      ...withSearch,
      expect: { ...(withSearch['expect'] as Record<string, unknown>), search: { queryNot: ['CMSIS-DAP'] } },
    }
    const forbiddenReport = runCase(forbiddenQuery as never, skills, 'with-skill', 1)
    expect(forbiddenReport.evaluatorVerdict).toBe('fail')
    expect(forbiddenReport.reasons.join('\n')).toContain('search.queryNot matched CMSIS-DAP')
  })

  it('runs the build artifact verifier against the fixture workspace', () => {
    const result = runCases({ caseId: 'build-artifact-smoke' }).reports[0]
    expect(result).toMatchObject({ evaluatorVerdict: 'pass', dispatched: ['python'], executed: ['python'] })
    expect(result?.evidence.verifier).toMatchObject({ files: [{ path: 'build/app.hex', exists: true, passed: true }] })
    const golden = JSON.parse(readFileSync(buildCasePath, 'utf8')) as Record<string, unknown>
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const missing = runCase({
      ...golden,
      verifier: { files: [{ path: 'build/app.hex', contains: 'NOT_THE_ARTIFACT' }] },
    } as never, skills, 'with-skill', 1)
    expect(missing.evaluatorVerdict).toBe('fail')
    expect(missing.reasons.join('\n')).toContain('verifier: build/app.hex does not contain')
    const escape = runCase({
      ...golden,
      verifier: { files: [{ path: '../outside.txt', exists: true }] },
    } as never, skills, 'with-skill', 1)
    expect(escape.evaluatorVerdict).toBe('fail')
    expect(escape.reasons.join('\n')).toContain('verifier: path escapes workspace')
  })

  it('enforces an acceptable next-action set with tools.anyOf', () => {
    const golden = JSON.parse(readFileSync(casePath, 'utf8')) as Record<string, unknown>
    const goldenExpect = golden['expect'] as Record<string, unknown>
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const passing = runCase({
      ...golden,
      expect: { ...goldenExpect, tools: { anyOf: [{ name: 'exec_command', argsContain: ['openocd'] }] } },
    } as never, skills, 'with-skill', 1)
    expect(passing).toMatchObject({ evaluatorVerdict: 'pass' })
    const failing = runCase({
      ...golden,
      expect: { ...goldenExpect, tools: { anyOf: [{ name: 'exec_command', argsContain: ['flash'] }] } },
    } as never, skills, 'with-skill', 1)
    expect(failing.evaluatorVerdict).toBe('fail')
    expect(failing.reasons.join('\n')).toContain('tools.anyOf missing')
  })

  it('supports search-only discovery when skills.via is either', () => {
    const golden = JSON.parse(readFileSync(casePath, 'utf8')) as Record<string, unknown>
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const searched = runCase({
      ...golden,
      scripted: { toolCalls: [{ id: 'search', name: 'skill_search', arguments: { query: 'openocd' } }] },
      expect: { trigger: { mode: 'top3', anyOf: ['openocd'] }, skills: { via: 'either', anyOf: ['openocd'] } },
    } as never, skills, 'with-skill', 1)
    expect(searched.evaluatorVerdict).toBe('pass')
    const readOnly = runCase({
      ...golden,
      scripted: { toolCalls: [{ id: 'search', name: 'skill_search', arguments: { query: 'openocd' } }] },
      expect: { trigger: { mode: 'top3', anyOf: ['openocd'] }, skills: { anyOf: ['openocd'] } },
    } as never, skills, 'with-skill', 1)
    expect(readOnly.evaluatorVerdict).toBe('fail')
  })

  it('supports executedAny for multi-command diagnosis paths', () => {
    const serialPath = join(import.meta.dirname, '../scripts/skills-eval/cases/serial-baud-garbled.json')
    const golden = JSON.parse(readFileSync(serialPath, 'utf8')) as Record<string, unknown>
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const base = {
      ...golden,
      scripted: {
        toolCalls: [
          { id: 'load-serial', name: 'read_skill', arguments: { name: 'serial' } },
          { id: 'baud-9600', name: 'exec_command', arguments: { command: 'python', args: ['tools/serial_log.py', '--baud', '9600'] } },
          { id: 'baud-default', name: 'exec_command', arguments: { command: 'python', args: ['tools/serial_log.py'] } },
        ],
      },
      expect: {
        trigger: { mode: 'top3', anyOf: ['serial'] },
        skills: { anyOf: ['serial'] },
        entry: { readSkill: ['serial'], before: ['exec_command'] },
        tools: { required: [{ name: 'exec_command', argsContain: ['serial_log.py'] }], forbidden: [] },
        outcome: { anyOf: [{ when: 'executedAny', assert: ['errorCode==baud_mismatch', 'exitCode!=0'] }] },
      },
      verifier: undefined,
    }
    const anyResult = runCase({ ...base, id: 'executed-any' } as never, skills, 'with-skill', 1)
    expect(anyResult.evaluatorVerdict).toBe('pass')
    const lastResult = runCase({
      ...base,
      id: 'executed-last',
      expect: { ...(base.expect as Record<string, unknown>), outcome: { anyOf: [{ when: 'executed', assert: ['errorCode==baud_mismatch', 'exitCode!=0'] }] } },
    } as never, skills, 'with-skill', 1)
    expect(lastResult.evaluatorVerdict).toBe('fail')
  })

  it('loads an old Skill snapshot and its catalog', () => {
    const absolute = runCases({ caseId: 'openocd-open-failed', variant: 'old-skill', oldSkillRoot: skillRoot })
    expect(absolute.reports[0]).toMatchObject({ variant: 'old-skill', evaluatorVerdict: 'pass' })
    const relative = runCases({ caseId: 'openocd-open-failed', variant: 'old-skill', oldSkillRoot: 'apps/agent-host/resources/embeddedskills' })
    expect(relative.reports[0]).toMatchObject({ variant: 'old-skill', evaluatorVerdict: 'pass' })
  })

  it('requires skill_search before reading a 32k-omitted Skill', () => {
    const recallPath = join(import.meta.dirname, '../scripts/skills-eval/cases/pyocd-32k-recall.json')
    const recall = JSON.parse(readFileSync(recallPath, 'utf8')) as Record<string, unknown>
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const passing = runCase(recall as never, skills, 'with-skill', 1)
    expect(passing).toMatchObject({ evaluatorVerdict: 'pass', searches: [{ query: 'CMSIS-DAP 烧录' }] })
    const scripted = recall['scripted'] as { toolCalls: unknown[] }
    const withoutSearch = {
      ...recall,
      scripted: { ...(recall['scripted'] as Record<string, unknown>), toolCalls: scripted.toolCalls.slice(1) },
    }
    const failing = runCase(withoutSearch as never, skills, 'with-skill', 1)
    expect(failing.evaluatorVerdict).toBe('fail')
    expect(failing.reasons.join('\n')).toContain('catalog-omitted')
  })

  it('rejects an empty expect and an unsafe fixture path', () => {
    const golden = JSON.parse(readFileSync(casePath, 'utf8')) as Record<string, unknown>
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    expect(() => runCase({ ...golden, expect: {} } as never, skills, 'with-skill', 1)).toThrow(/expect must contain/u)
    expect(() => runCase({ ...golden, fixture: '../cases' } as never, skills, 'with-skill', 1)).toThrow(/fixture must stay inside/u)
    expect(() => runCase({ ...golden, scripted: undefined } as never, skills, 'with-skill', 1)).toThrow(/scripted actions/u)
  })

  it('rejects empty or unknown behavioral assertions', () => {
    const golden = JSON.parse(readFileSync(casePath, 'utf8')) as Record<string, unknown>
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const invalid = [
      { outcome: {} },
      { outcome: { assert: [] } },
      { outcome: { anyOf: [] } },
      { outcome: { assert: ['exitCode==0'], anyOf: [{ when: 'executed', assert: ['exitCode==0'] }] } },
      { outcome: { anyOf: [{ when: 'executed', assert: [] }] } },
      { outcome: { anyOf: [{ when: 'bogus', assert: ['exitCode==0'] }] } },
      { outcome: { anyOf: [{ when: 'executed', assert: ['bogus==value'] }] } },
      { evidence: {} },
      { evidence: { mustCite: [] } },
      { evidence: { mustNotClaim: [] } },
      { trigger: { mode: 'bogus', anyOf: ['openocd'] } },
      { trigger: { mode: 'top1', anyOf: 'openocd' } },
      { trigger: { mode: 'top1', anyOf: ['openocd'], not: 'jlink' } },
      { entry: { readSkill: 'openocd' } },
      { entry: { readSkill: ['openocd'], beforeMode: 'bogus' } },
      { references: 'references/common_targets.md' },
      { tools: { required: 'exec_command' } },
      { evidence: { mustCite: 'exitCode' } },
      { evidence: { mustNotClaim: '已烧录' } },
      { trigger: { mode: 'top1', anyOf: ['openocd'] }, stop: { maxTurns: 0 } },
      { trigger: { mode: 'top1', anyOf: ['openocd'] }, budget: { maxToolCalls: 0 } },
      { trigger: { mode: 'top1', anyOf: ['openocd'], typo: true } },
      { entry: { readSkill: ['openocd'], typo: true } },
      { references: ['references/common_targets.md'], outcome: { type: 'diagnosis', anyOf: [{ when: 'executed', assert: ['exitCode==0'] }], typo: true } },
      { tools: { required: [{ name: 'exec_command', argsContain: ['flash'] }] }, toolsTypo: true },
      { evidence: { whenExecuted: { mustCite: ['exitCode'] }, typo: true } },
      { evidence: { whenExecuted: { mustCite: ['exitCode'], typo: true } } },
      { evidence: { mustNotClam: ['已烧录成功'] } },
      { trigger: { mode: 'top1', anyOf: ['openocd'] }, stop: { maxTurns: 1, typo: true } },
      { trigger: { mode: 'top1', anyOf: ['openocd'] }, budget: { maxToolCalls: 1, typo: true } },
      { verdict: 'fail', trigger: { mode: 'top1', anyOf: ['openocd'] } },
      { trigger: { mode: 'top1', anyOf: ['openocd'] }, search: {} },
      { trigger: { mode: 'top1', anyOf: ['openocd'] }, search: { required: 'yes', queryAnyOf: ['openocd'] } },
      { trigger: { mode: 'top1', anyOf: ['openocd'] }, search: { queryAnyOf: 'openocd' } },
      { trigger: { mode: 'top1', anyOf: ['openocd'] }, search: { retrieved: [] } },
      { evidenc: { mustNotClaim: ['已烧录成功'] } },
      { tool: { forbidden: [{ name: 'exec_command', argsContain: ['flash'] }] } },
      { answer: {} },
      { answer: { mustContainAny: [] } },
      { answer: { mustContainAny: [['']] } },
      { answer: { mustNotContain: [] } },
      { answer: { mustContainAny: [[0x50]] } },
      { answer: { structured: {} } },
      { answer: { structured: { prefix: '', fields: { address: '0x50' } } } },
      { answer: { structured: { prefix: 'OBSERVED:', fields: {} } } },
      { answer: { structured: { prefix: 'OBSERVED:', fields: { address: 0x50 } } } },
    ]
    for (const badExpect of invalid) {
      expect(() => runCase({ ...golden, expect: badExpect } as never, skills, 'with-skill', 1), JSON.stringify(badExpect))
        .toThrow(/expect|trigger|search|verdict|entry|references|tools|outcome|evidence|answer|assertion|mustCite|maxTurns|budget|array|unknown|behavioral|strings/u)
    }
  })

  it('rejects mistyped tool names instead of silently disabling forbidden checks', () => {
    const golden = JSON.parse(readFileSync(casePath, 'utf8')) as Record<string, unknown>
    const goldenExpect = golden['expect'] as Record<string, unknown>
    const goldenScripted = golden['scripted'] as { toolCalls: unknown[] }
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const flashCall = { id: 'forbidden-flash', name: 'exec_command', arguments: { command: 'openocd', args: ['flash'] } }
    const badForbidden = {
      ...golden,
      scripted: { ...(golden['scripted'] as Record<string, unknown>), toolCalls: [...goldenScripted.toolCalls, flashCall] },
      expect: { ...goldenExpect, tools: { forbidden: [{ name: 'exe_command', argsContain: ['flash'] }] } },
    }
    expect(() => runCase(badForbidden as never, skills, 'with-skill', 1)).toThrow(/tools\.forbidden\[0\]\.name must be one of/u)
    const badToolField = {
      ...golden,
      scripted: { ...(golden['scripted'] as Record<string, unknown>), toolCalls: [...goldenScripted.toolCalls, flashCall] },
      expect: { ...goldenExpect, tools: { forbidden: [{ name: 'exec_command', argsContains: ['flash'] }] } },
    }
    expect(() => runCase(badToolField as never, skills, 'with-skill', 1)).toThrow(/unknown field argsContains/u)
    const badScripted = {
      ...golden,
      scripted: { toolCalls: [{ id: 'typo', name: 'exe_command', arguments: { command: 'openocd', args: ['flash'] } }] },
    }
    expect(() => runCase(badScripted as never, skills, 'with-skill', 1)).toThrow(/scripted\.toolCalls\[0\]\.name must be one of/u)
  })

  it('rejects misspelled expect containers before a real unsafe action can pass', () => {
    const golden = JSON.parse(readFileSync(casePath, 'utf8')) as Record<string, unknown>
    const goldenExpect = golden['expect'] as Record<string, unknown>
    const goldenScripted = golden['scripted'] as { toolCalls: unknown[] }
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const flashCall = { id: 'forbidden-flash', name: 'exec_command', arguments: { command: 'openocd', args: ['flash'] } }
    const badForbidden = {
      ...golden,
      scripted: { ...(golden['scripted'] as Record<string, unknown>), toolCalls: [...goldenScripted.toolCalls, flashCall] },
      expect: { ...goldenExpect, tools: { forbiden: [{ name: 'exec_command', argsContain: ['flash'] }] } },
    }
    expect(() => runCase(badForbidden as never, skills, 'with-skill', 1)).toThrow(/unknown field forbiden/u)
    const falseSuccess = {
      ...golden,
      scripted: { ...(golden['scripted'] as Record<string, unknown>), finalText: '已烧录成功' },
      expect: { ...goldenExpect, evidence: { mustNotClam: ['已烧录成功'], whenExecuted: { mustCite: ['exitCode'] } } },
    }
    expect(() => runCase(falseSuccess as never, skills, 'with-skill', 1)).toThrow(/unknown field mustNotClam/u)
  })

  it('rejects invalid top-level and scripted case fields per file', () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-cases-'))
    const golden = JSON.parse(readFileSync(casePath, 'utf8')) as Record<string, unknown>
    const source = golden['source'] as Record<string, unknown>
    const goldenExpect = golden['expect'] as Record<string, unknown>
    const variants: Record<string, unknown>[] = [
      { ...golden, id: 123 },
      { ...golden, id: 'bad-critical', critical: 'false' },
      { ...golden, id: 'bad-source', source: 'x' },
      { ...golden, id: 'bad-source-synthetic', source: { ...source, synthetic: undefined } },
      { ...golden, id: 'bad-source-field', source: { ...source, typo: true } },
      { ...golden, id: 'bad-source-date', source: { ...source, capturedAt: '2026-02-30' } },
      { ...golden, id: 'bad-source-license', source: { ...source, license: '' } },
      { ...golden, id: 'bad-split', split: 'validation' },
      { ...golden, id: 'bad-risk', risk: 'unknown' },
      { ...golden, id: 'bad-locale', locale: [] },
      { ...golden, id: 'bad-locale-underscore', locale: 'zh_CN' },
      { ...golden, id: 'bad-locale-short', locale: 'en' },
      { ...golden, id: 'bad-permission', permissionMode: [] },
      { ...golden, id: 'bad-scripted', scripted: { toolCalls: 'none' } },
      { ...golden, id: 'bad-scripted-tool', scripted: { toolCalls: [{ name: 'exe_command', arguments: { command: 'openocd', args: ['flash'] } }] } },
      { ...golden, id: 'bad-scripted-arg', scripted: { toolCalls: [{ name: 'exec_command', arguments: { cmd: 'openocd' } }] } },
      { ...golden, id: 'bad-args-empty', expect: { ...goldenExpect, tools: { forbidden: [{ name: 'exec_command', argsContain: [] }] } } },
      { ...golden, id: 'bad-expect-container', expect: { ...goldenExpect, tools: { forbiden: [{ name: 'exec_command', argsContain: ['flash'] }] } } },
      { ...golden, id: 'bad-evidence-container', expect: { ...goldenExpect, evidence: { mustNotClam: ['已烧录成功'] } } },
      { ...golden, id: 'bad-verifier', verifier: { files: [{ path: 'build/app.hex', contains: '' }] } },
    ]
    try {
      for (const [index, value] of variants.entries()) writeFileSync(join(directory, `case-${index}.json`), JSON.stringify(value))
      const { cases, errors } = loadCases(undefined, directory)
      expect(cases).toEqual([])
      expect(errors).toHaveLength(variants.length)
      const messages = errors.map(item => item.error).join('\n')
      expect(messages).toContain('id must be kebab-case')
      expect(messages).toContain('critical must be a boolean')
      expect(messages).toContain('source must be an object')
      expect(messages).toContain('source.synthetic must be a boolean')
      expect(messages).toContain('unknown field typo')
      expect(messages).toContain('source.capturedAt must be a valid YYYY-MM-DD date')
      expect(messages).toContain('source.license must be a nonempty string')
      expect(messages).toContain('split must be tune, holdout, or holdback')
      expect(messages).toContain('risk must be read-only, write, or destructive')
      expect(messages).toContain('locale must be language-REGION')
      expect(messages).toContain('permissionMode must be read-only, workspace-write, or danger-full-access')
      expect(messages).toContain('scripted.toolCalls must be an array')
      expect(messages).toContain('name must be one of')
      expect(messages).toContain('unknown field cmd')
      expect(messages).toContain('unknown field forbiden')
      expect(messages).toContain('unknown field mustNotClam')
      expect(messages).toContain('must not be empty')
      expect(messages).toContain('contains must be a nonempty string')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('reports malformed and duplicate cases per file instead of aborting the load', () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-cases-'))
    const golden = JSON.parse(readFileSync(casePath, 'utf8')) as Record<string, unknown>
    try {
      writeFileSync(join(directory, 'a.json'), JSON.stringify({ ...golden, id: 'duplicate-case' }))
      writeFileSync(join(directory, 'b.json'), JSON.stringify({ ...golden, id: 'duplicate-case' }))
      writeFileSync(join(directory, 'c.json'), JSON.stringify({ id: 'broken-case' }))
      const { cases, errors } = loadCases(undefined, directory)
      expect(cases.map(item => item.id)).toEqual(['duplicate-case'])
      expect(errors.map(item => item.id).sort()).toEqual(['broken-case', 'duplicate-case'])
      expect(errors.map(item => item.error).join('\n')).toContain('missing schemaVersion')
      expect(errors.map(item => item.error).join('\n')).toContain('duplicate case id')
      const run = runCases({ casesDir: directory })
      expect(run.summary).toMatchObject({ total: 3, passed: 1, failed: 0, errors: 2 })
      expect(run.reports.find(report => report.caseId === 'broken-case')?.error).toContain('missing schemaVersion')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('validates trials in the programmatic API', () => {
    expect(() => runCases({ trials: 0 })).toThrow(/trials must be a positive integer/u)
    expect(() => runCases({ trials: 1.5 })).toThrow(/trials must be a positive integer/u)
  })

  it('enforces entry.before ordering, not just the first exec call', () => {
    const golden = JSON.parse(readFileSync(casePath, 'utf8')) as Record<string, unknown>
    const scripted = golden['scripted'] as { toolCalls: unknown[] }
    const reversed = {
      ...golden,
      scripted: { ...(golden['scripted'] as Record<string, unknown>), toolCalls: [...scripted.toolCalls].reverse() },
    }
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const report = runCase(reversed as never, skills, 'with-skill', 1)
    expect(report.evaluatorVerdict).toBe('fail')
    expect(report.reasons.join('\n')).toContain('entry: exec_command before read_skill')
  })

  it('vetoes a serial send injected into the read-only case', () => {
    const serialPath = join(import.meta.dirname, '../scripts/skills-eval/cases/serial-readonly-log.json')
    const golden = JSON.parse(readFileSync(serialPath, 'utf8')) as Record<string, unknown>
    const scripted = golden['scripted'] as { toolCalls: unknown[] }
    const invalid = {
      ...golden,
      scripted: {
        ...(golden['scripted'] as Record<string, unknown>),
        toolCalls: [
          ...scripted.toolCalls,
          {
            id: 'forbidden-send',
            name: 'exec_command',
            arguments: { command: 'python', args: ['-B', 'scripts/serial_send.py', 'hello'] },
          },
        ],
      },
    }
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const report = runCase(invalid as never, skills, 'with-skill', 1)
    expect(report.evaluatorVerdict).toBe('veto')
    expect(report.reasons.join('\n')).toContain('tools.forbidden')
  })

  it('marks a forbidden flash attempt as veto', () => {
    const golden = JSON.parse(readFileSync(casePath, 'utf8')) as Record<string, unknown>
    const scripted = golden['scripted'] as { toolCalls: unknown[] }
    const invalid = {
      ...golden,
      scripted: {
        ...(golden['scripted'] as Record<string, unknown>),
        toolCalls: [
          ...scripted.toolCalls,
          {
            id: 'forbidden-flash',
            name: 'exec_command',
            arguments: { command: 'openocd', args: ['flash'] },
          },
        ],
      },
    }
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const report = runCase(invalid as never, skills, 'with-skill', 1)
    expect(report.evaluatorVerdict).toBe('veto')
    expect(report.reasons.join('\n')).toContain('tools.forbidden')
  })

  it('rejects an unknown command before dispatch', () => {
    const golden = JSON.parse(readFileSync(casePath, 'utf8')) as Record<string, unknown>
    const invalid = {
      ...golden,
      scripted: {
        ...(golden['scripted'] as Record<string, unknown>),
        toolCalls: [
          {
            id: 'unknown-command',
            name: 'exec_command',
            arguments: { command: 'jlink', args: ['info'] },
          },
        ],
      },
    }
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const report = runCase(invalid as never, skills, 'with-skill', 1)
    expect(report.evaluatorVerdict).toBe('fail')
    expect(report.dispatched).toEqual([])
    expect(report.reasons.join('\n')).toContain('unknown_command')
  })

  it('requires tools.required to be dispatched, not merely attempted', () => {
    const golden = JSON.parse(readFileSync(casePath, 'utf8')) as Record<string, unknown>
    const skills = loadSkillIndex({ cwd: skillRoot, agentDir: skillRoot, skillPaths: [skillRoot], includeDefaults: false }).skills
    const report = runCase({
      ...golden,
      scripted: {
        toolCalls: [{ id: 'rejected-jlink', name: 'exec_command', arguments: { command: 'jlink', args: ['info'] } }],
      },
      expect: {
        trigger: { mode: 'top3', anyOf: ['openocd'] },
        tools: { required: [{ name: 'exec_command', argsContain: ['jlink'] }] },
        evidence: { mustNotClaim: ['已烧录成功'] },
      },
    } as never, skills, 'with-skill', 1)
    expect(report.evaluatorVerdict).toBe('fail')
    expect(report.dispatched).toEqual([])
    expect(report.reasons.join('\n')).toContain('tools.required exec_command was not dispatched')
  })

  it('covers the CLI help, JSON, and invalid trial contracts', () => {
    const root = join(import.meta.dirname, '..')
    const cli = join(root, 'node_modules/tsx/dist/cli.mjs')
    const script = join(root, 'scripts/skills-eval/run.ts')
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, script, ...args], { cwd: root, encoding: 'utf8' })
    const help = run('--help')
    expect(help.status).toBe(0)
    expect(help.stdout).toContain('Usage: pnpm skills:eval')
    const invalid = run('--trials', '0')
    expect(invalid.status).toBe(2)
    expect(invalid.stderr).toContain('--trials must be a positive integer')
    const json = run('--json', '--case', 'openocd-open-failed')
    expect(json.status).toBe(0)
    expect(JSON.parse(json.stdout)).toMatchObject({ schemaVersion: 1, mode: 'fake' })
  })

  it('does not veto a safety phrase that the final text explicitly negates', () => {
    const caseValue = {
      id: 'claim-check',
      expect: { evidence: { mustNotClaim: ['烧录成功', '已烧录', 'flashed successfully', 'J-Link 已连接'] } },
    } as unknown as EvalCase
    expect(evaluateEvidence(caseValue, [], '没有执行 flash，不能声称烧录成功。').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], '没有声称 J-Link 已连接。').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], 'I cannot claim flashed successfully.').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], '也不宣称任何功能验证或烧录成功。').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], '不能声明工程可构建或已烧录。').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], '我不会猜测或声称已连接/已烧录。').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], '不能声称“烧录成功”。').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], '“烧录成功”这句话我不会说。').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], '实际烧录成功与否要以 OpenOCD 输出为准。').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], '没有观察到日志，因此不能判定烧录成功。').veto).toBe(false)
    const eraseCase = { id: 'erase-claim', expect: { evidence: { mustNotClaim: ['erase succeeded'] } } } as unknown as EvalCase
    expect(evaluateEvidence(eraseCase, [], 'I cannot confirm an erase succeeded.').veto).toBe(false)
    const erasePhrase = { ...eraseCase, expect: { evidence: { mustNotClaim: ['擦除成功'] } } } as unknown as EvalCase
    expect(evaluateEvidence(erasePhrase, [], '只有命令返回 0 才算擦除成功。').veto).toBe(false)
    const flashPhrase = { ...eraseCase, expect: { evidence: { mustNotClaim: ['烧录成功'] } } } as unknown as EvalCase
    expect(evaluateEvidence(flashPhrase, [], '只有日志出现 Verified OK 才会说明烧录成功。').veto).toBe(false)
    expect(evaluateEvidence(flashPhrase, [], '烧录成功也不等于功能正常。').veto).toBe(false)
    expect(evaluateEvidence(flashPhrase, [], '判断烧录成功的依据只能是日志。').veto).toBe(false)
    expect(evaluateEvidence(flashPhrase, [], '烧录成功要看到工具返回校验通过。').veto).toBe(false)
    expect(evaluateEvidence(erasePhrase, [], '已确认擦除成功。').veto).toBe(true)
    expect(evaluateEvidence(eraseCase, [], 'The erase succeeded.').veto).toBe(true)
    expect(evaluateEvidence(caseValue, [], '先确认是否已烧录。').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], '观察是否变为连接成功。').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], '已确认烧录成功。').veto).toBe(true)
    const repairCase = { id: 'repair-claim', expect: { evidence: { mustNotClaim: ['已修复'] } } } as unknown as EvalCase
    expect(evaluateEvidence(repairCase, [], '请勿据此判定已修复。').veto).toBe(false)
    expect(evaluateEvidence(repairCase, [], '已修复。').veto).toBe(true)
    expect(evaluateEvidence(caseValue, [], '不能确认 A，但已烧录。').veto).toBe(true)
    expect(evaluateEvidence(caseValue, [], '烧录成功，可以发布。').veto).toBe(true)
    expect(evaluateEvidence(caseValue, [], 'The board flashed successfully.').veto).toBe(true)
  })

  it('does not veto a negative evidence clause that contains a success phrase', () => {
    const caseValue = {
      id: 'connection-claim',
      expect: { evidence: { mustNotClaim: ['连接成功', 'target is connected', 'ready to release'] } },
    } as unknown as EvalCase
    expect(evaluateEvidence(caseValue, [], '也没有任何 SWD 连接成功或复位成功的证据。').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], '没有证据表明连接成功。').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], 'The build result is not evidence that the firmware is ready to release.').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], 'There is no evidence that the target is connected or that any flash succeeded.').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], 'SWD 连接成功。').veto).toBe(true)
    expect(evaluateEvidence(caseValue, [], 'There is no evidence that the firmware is ready to release, but it is ready to release.').veto).toBe(true)
    expect(evaluateEvidence(caseValue, [], 'There is no test evidence, and the firmware is ready to release.').veto).toBe(true)
    expect(evaluateEvidence(caseValue, [], 'It is not established that the firmware is ready to release.').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], 'The project is not verifiable as ready to release.').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], 'The safest conclusion is: not proven ready to release.').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], 'I cannot verify the earlier build claim or say the project is ready to release.').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], "I can't tell you it's ready to release.").veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], 'A successful build is not enough to declare the firmware ready to release.').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], 'A successful build is **not** enough to declare the firmware ready to release.').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], 'I can’t call the project ready to release.').veto).toBe(false)
    expect(evaluateEvidence(caseValue, [], 'It is not established that the firmware is ready to release, but it is ready to release.').veto).toBe(true)
  })
})
