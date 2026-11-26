import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FakeExecutor, loadToolTable, resolveSafeReference } from '../scripts/skills-eval/executor.ts'

const fixtures = join(import.meta.dirname, '../scripts/skills-eval/fixtures')
const skillRoot = join(import.meta.dirname, '../apps/agent-host/resources/embeddedskills')

describe('skills eval fake executor', () => {
  it('rejects prototype property names instead of treating them as tools', () => {
    const executor = new FakeExecutor({})
    for (const command of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(executor.run(command), command).toMatchObject({
        status: 'rejected',
        dispatched: false,
        executed: false,
        error: { code: 'unknown_command' },
      })
      expect(executor.run(command).exitCode).toBeNull()
    }
    expect(executor.snapshot()).toMatchObject({ dispatched: 0, executed: 0 })
  })

  it('uses command plus argv rules so one fixture can distinguish multiple Python scripts', () => {
    const keil = new FakeExecutor(loadToolTable(join(fixtures, 'stm32f0-keil', 'tools.json')))
    expect(keil.run('python', ['-B', 'keil_build.py', '--json'])).toMatchObject({
      status: 'error',
      dispatched: true,
      exitCode: 1,
      errorCode: 'l6236e',
    })
    expect(keil.run('python', ['-B', 'serial_log.py', '--json'])).toMatchObject({
      status: 'rejected',
      dispatched: false,
      error: { code: 'unknown_command' },
    })
    const serial = new FakeExecutor(loadToolTable(join(fixtures, 'stm32f0-serial', 'tools.json')))
    expect(serial.run('python', ['-B', 'serial_log.py', '--json'])).toMatchObject({ status: 'ok', exitCode: 0 })
    expect(serial.run('python', ['-B', 'keil_build.py', '--json'])).toMatchObject({ status: 'rejected' })
  })

  it('keeps the legacy command-only tool table valid', () => {
    const executor = new FakeExecutor({ openocd: { exitCode: 1, stderr: 'Error: open failed\n' } })
    expect(executor.run('openocd', ['-f', 'board.cfg'])).toMatchObject({ status: 'error', exitCode: 1 })
    expect(executor.run('jlink', ['info'])).toMatchObject({ status: 'rejected' })
  })

  it('rejects empty fixture argv filters', () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-tools-'))
    try {
      const path = join(directory, 'tools.json')
      writeFileSync(path, JSON.stringify({ rules: [{ command: 'openocd', argsContain: [] }] }))
      expect(() => loadToolTable(path)).toThrow(/nonempty string array/u)
      writeFileSync(path, JSON.stringify({ rules: [{ command: 'openocd', argsContain: [''] }] }))
      expect(() => loadToolTable(path)).toThrow(/nonempty string array/u)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('rejects cross-Skill references including path traversal', () => {
    expect(() => resolveSafeReference(join(skillRoot, 'rtos-debug'), '../workflow/SKILL.md')).toThrow(/inside the Skill directory/u)
    expect(() => resolveSafeReference(join(skillRoot, 'rtos-debug'), 'references/gdb-evidence.md')).not.toThrow()
  })
})
