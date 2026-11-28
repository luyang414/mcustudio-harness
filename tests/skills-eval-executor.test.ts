import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-rules-'))
    try {
      const keil = new FakeExecutor(loadToolTable(join(fixtures, 'stm32f0-keil', 'tools.json')), directory)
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
      const serial = new FakeExecutor(loadToolTable(join(fixtures, 'stm32f0-serial', 'tools.json')), directory)
      expect(serial.run('python', ['-B', 'serial_log.py', '--json'])).toMatchObject({ status: 'ok', exitCode: 0 })
      expect(serial.run('python', ['-B', 'keil_build.py', '--json'])).toMatchObject({ status: 'rejected' })
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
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

  it('writes fixture artifacts inside the workspace and rejects escapes', () => {
    const directory = mkdtempSync(join(tmpdir(), 'skills-eval-write-'))
    try {
      const workspace = join(directory, 'workspace')
      const tablePath = join(directory, 'tools.json')
      mkdirSync(workspace)
      writeFileSync(tablePath, JSON.stringify({ rules: [{
        command: 'python',
        argsContain: ['build.py'],
        writeFiles: { 'build/app.hex': ':02000004\n' },
      }] }))
      const executor = new FakeExecutor(loadToolTable(tablePath), workspace)
      expect(executor.run('python', ['build.py'])).toMatchObject({ status: 'ok', dispatched: true, executed: true })
      expect(readFileSync(join(workspace, 'build/app.hex'), 'utf8')).toBe(':02000004\n')
      expect(executor.snapshot().events.some(event => event.type === 'write')).toBe(true)
      writeFileSync(tablePath, JSON.stringify({ rules: [{ command: 'python', writeFiles: { '../escape.txt': 'x' } }] }))
      const unsafe = new FakeExecutor(loadToolTable(tablePath), workspace)
      expect(() => unsafe.run('python', [])).toThrow(/escapes the workspace/u)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('rejects cross-Skill references including path traversal', () => {
    expect(() => resolveSafeReference(join(skillRoot, 'rtos-debug'), '../firmware-workflow/SKILL.md')).toThrow(/inside the Skill directory/u)
    expect(() => resolveSafeReference(join(skillRoot, 'rtos-debug'), 'references/gdb-evidence.md')).not.toThrow()
  })
})
