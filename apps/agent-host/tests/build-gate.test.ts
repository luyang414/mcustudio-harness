import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildGateReason, hasBuildEntry, isFlashCommand, isSourceEditTool } from '../src/build-gate.ts'
import { requiresDeviceApproval } from '../src/command-approval.ts'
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
    expect(buildGateReason([{ ...build, args: { command: 'cmake', args: ['--build', 'build'] } }], false)).toBeUndefined()
    expect(isFlashCommand(flash)).toBe(true)
    expect(isFlashCommand({ command: 'pyocd_tool.py', args: ['reset'] })).toBe(false)
    expect(isFlashCommand({ command: 'openocd', args: ['-c', 'program app.hex'] })).toBe(true)
  })

  it('requires a successful build before flashing', () => {
    expect(buildGateReason([], false)).toContain('no successful build')
    expect(buildGateReason([failedBuild], false)).toContain('no successful build')
    expect(buildGateReason([{ tool: build.tool, args: build.args, status: 'completed' }], false)).toContain('no successful build')
    expect(buildGateReason([build], false)).toBeUndefined()
  })

  it.each([
    { command: 'IarBuild.exe', args: ['demo.ewp', '-build', 'Debug'] },
    { command: 'UV4.exe', args: ['-r', 'demo.uvprojx'] },
    { command: 'python', args: ['-B', 'gcc_build.py', 'rebuild'] },
  ])('accepts completed native and wrapped rebuilds: $command $args', args => {
    expect(buildGateReason([{ ...build, args }], false)).toBeUndefined()
  })

  it.each([
    { command: 'python', args: ['-B', 'tools/keil_build.py', 'clean'] },
    { command: 'cmake', args: ['--build', 'out', '--target', 'clean'] },
    { command: 'cmake', args: ['--build', 'out', '--', 'clean'] },
    { command: 'cmake', args: ['--preset', 'Debug'] },
    { command: 'python', args: ['-B', 'gcc_build.py', 'configure'] },
  ])('requires a build after setup or cleanup alone: $command $args', args => {
    expect(buildGateReason([{ ...build, args }], false)).toContain('no successful build')
  })

  it('invalidates the last build after a completed cleanup', () => {
    const clean = { ...build, args: { command: 'cmake', args: ['--build', 'out', '--target', 'clean'] } }
    expect(buildGateReason([build, clean], false)).toContain('no successful build')
    expect(buildGateReason([build, clean, build], false)).toBeUndefined()
  })

  it.each([
    { command: 'python', args: ['-B', 'keil_build.py', 'flash'] },
    { command: 'python', args: ['-B', 'iar_debug.py', 'run'] },
    { command: 'cmake', args: ['--build', 'out', '--target', 'all', 'flash_board'] },
  ])('requires a prior build for toolchain flashing: $command $args', args => {
    expect(isFlashCommand(args)).toBe(true)
    expect(buildGateReason([{ ...build, args }], false)).toContain('no successful build')
  })

  it('uses a CMake build preset’s actual targets for both device approval and build evidence', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-build-preset-'))
    try {
      writeFileSync(join(root, 'CMakePresets.json'), JSON.stringify({
        buildPresets: [{ name: 'base', targets: ['flash_board'] }, { name: 'Debug', inherits: 'base' }],
      }))
      const args = { command: 'cmake', args: ['--build', '--preset', 'Debug'] }
      expect(requiresDeviceApproval(args, root)).toBe(true)
      expect(isFlashCommand(args, root)).toBe(true)
      expect(buildGateReason([{ ...build, args }], false, root)).toContain('no successful build')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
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

  it('recognizes an IAR project with its own basename in the EWARM directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-iar-build-entry-'))
    try {
      mkdirSync(join(root, 'EWARM'))
      writeFileSync(join(root, 'EWARM', 'firmware.ewp'), '<project/>')
      expect(hasBuildEntry(root)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
