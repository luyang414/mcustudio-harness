import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildGateReason, hasBuildEntry, isBuildCommand, isFlashCommand, isSourceEditTool } from '../src/build-gate.ts'
import type { ToolRunEvidence } from '../src/claim-guard.ts'

const build: ToolRunEvidence = {
  tool: 'exec_command',
  args: { command: 'python', args: ['-B', 'tools/keil_build.py', 'rebuild'] },
  status: 'completed',
  exitCode: 0,
}

const failedBuild: ToolRunEvidence = { ...build, exitCode: 1, status: 'failed' }

const flash = { command: 'python', args: ['-B', 'tools/pyocd_tool.py', 'flash'] }

describe('build-before-flash gate', () => {
  it('recognizes build and flash commands', () => {
    expect(isBuildCommand(build.args)).toBe(true)
    expect(isBuildCommand({ command: 'cmake', args: ['--build', 'build'] })).toBe(true)
    expect(isFlashCommand(flash)).toBe(true)
    expect(isFlashCommand({ command: 'pyocd_tool.py', args: ['reset'] })).toBe(false)
    expect(isFlashCommand({ command: 'openocd', args: ['-c', 'program app.hex'] })).toBe(true)
  })

  it('requires a successful build before flashing', () => {
    expect(buildGateReason([], false)).toContain('no successful build')
    expect(buildGateReason([failedBuild], false)).toContain('no successful build')
    expect(buildGateReason([build], false)).toBeUndefined()
  })

  it('requires a rebuild after a source edit', () => {
    expect(isSourceEditTool('edit_file')).toBe(true)
    expect(isSourceEditTool('read_file')).toBe(false)
    expect(buildGateReason([build], true)).toContain('source changed')
  })

  it('only enables the gate when a build entry exists', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-build-entry-'))
    try {
      expect(hasBuildEntry(root)).toBe(false)
      writeFileSync(join(root, 'Makefile'), 'all:\n\t@true\n', 'utf8')
      expect(hasBuildEntry(root)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
