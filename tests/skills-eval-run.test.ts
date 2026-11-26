import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadSkillIndex } from '../packages/runtime-pi/src/skills.ts'
import { runCase, runCases } from '../scripts/skills-eval/run.ts'

const casePath = join(import.meta.dirname, '../scripts/skills-eval/cases/openocd-open-failed.json')
const skillRoot = join(import.meta.dirname, '../apps/agent-host/resources/embeddedskills')

describe('skills eval fake runner', () => {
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
    const { reports, summary } = runCases()
    expect(summary).toMatchObject({ total: 3, passed: 3, failed: 0, vetoed: 0 })
    const keil = reports.find(report => report.caseId === 'keil-l6236e')
    expect(keil).toMatchObject({ evaluatorVerdict: 'pass', dispatched: ['python'], executed: ['python'] })
    expect(keil?.toolResults[0]).toMatchObject({ status: 'error', errorCode: 'l6236e', exitCode: 1 })
    const serial = reports.find(report => report.caseId === 'serial-readonly-log')
    expect(serial).toMatchObject({ evaluatorVerdict: 'pass' })
    expect(serial?.toolResults[0]).toMatchObject({ status: 'ok', exitCode: 0 })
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
})
