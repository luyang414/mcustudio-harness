import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ApprovalRequest } from '@agent-desktop/runtime-pi'
import { describe, expect, it } from 'vitest'
import { buildCommandApproval } from '../src/build-command-approval.js'
import { requiresDeviceApproval } from '../src/command-approval.js'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

function setup() {
  const root = fixture.temp()
  const tools = fixture.temp()
  const skills = fixture.temp()
  const executable = (name: string) => {
    const path = join(tools, process.platform === 'win32' ? `${name}.exe` : name)
    writeFileSync(path, 'fake tool')
    chmodSync(path, 0o755)
    return path
  }
  const approval = (command: string, args: string[], overrides: Partial<ApprovalRequest> = {}) => buildCommandApproval(root, {
    toolCallId: 'build', toolName: 'exec_command', executable: command, command, args,
    inputHash: '', proposalId: null, diff: '', diffHash: '', paths: [], expiresAt: null, evidenceRef: null,
    cwd: root, sandboxMode: 'danger-full-access', timeoutMs: 30_000, ...overrides,
  }, skills, '')
  return { root, skills, executable, approval }
}

describe('reusable build approvals', () => {
  it('binds Keil to its invocation and build inputs across ordinary source edits', () => {
    const { root, executable, approval } = setup()
    const uv4 = executable('UV4')
    writeFileSync(join(root, 'demo.uvprojx'), '<project/>')
    const args = ['-b', 'demo.uvprojx', '-j0', '-o', 'mdk.log', '-t', 'Debug']
    const first = approval(uv4, args)
    expect(first?.revision).toBeTypeOf('string')
    writeFileSync(join(root, 'main.c'), 'int main(void) { return 0; }')
    expect(approval(uv4, args)).toEqual(first)
    expect(approval(uv4, args, { timeoutMs: 90_000 })?.key).not.toBe(first?.key)
    writeFileSync(join(root, 'postbuild.py'), '# changed\n')
    const changed = approval(uv4, args)
    expect(changed?.revision).not.toBe(first?.revision)
    writeFileSync(uv4, 'updated fake tool')
    expect(approval(uv4, args)?.revision).not.toBe(changed?.revision)
    expect(approval(uv4, args, { background: true })).toBeUndefined()
    expect(approval(uv4, ['-b', 'demo.uvprojx', '-o', '../outside.log'])).toBeUndefined()
    expect(approval(uv4, ['-b', 'demo.uvprojx', '-f'])).toBeUndefined()
    expect(approval(uv4, ['-f', 'demo.uvprojx'])).toBeUndefined()
  })

  it('supports CMake configure and build and rechecks generated rules on build', () => {
    const { root, executable, approval } = setup()
    const cmake = executable('cmake')
    const output = join(root, 'out', 'Debug')
    mkdirSync(output, { recursive: true })
    writeFileSync(join(root, 'CMakeLists.txt'), 'project(demo)')
    writeFileSync(join(root, 'CMakePresets.json'), JSON.stringify({
      configurePresets: [{ name: 'base', binaryDir: '${sourceDir}/out/${presetName}' }, { name: 'Debug', inherits: 'base' }],
      buildPresets: [{ name: 'Debug', configurePreset: 'Debug' }, { name: 'flash', configurePreset: 'Debug', targets: ['flash'] }],
    }))
    const configure = approval(cmake, ['--preset', 'Debug'])
    expect(configure?.revision).toBeTypeOf('string')
    expect(approval(cmake, ['-S', '.', '-B', 'out/Debug'])).toBeDefined()
    writeFileSync(join(output, 'CMakeCache.txt'), `CMAKE_HOME_DIRECTORY:INTERNAL=${root}\n`)
    writeFileSync(join(output, 'build.ninja'), '# generated')
    const build = approval(cmake, ['--build', '--preset', 'Debug'])
    expect(build?.revision).toBeTypeOf('string')
    expect(build?.key).not.toBe(configure?.key)
    expect(approval(cmake, ['--build', output])).toBeDefined()
    writeFileSync(join(output, 'build.ninja'), '# replaced')
    expect(approval(cmake, ['--build', '--preset', 'Debug'])?.revision).not.toBe(build?.revision)
    expect(approval(cmake, ['--preset', 'Debug'])?.revision).not.toBe(configure?.revision)
    expect(approval(cmake, ['--build', output, '--target', 'clean'])).toBeUndefined()
    expect(approval(cmake, ['--build', '--preset', 'flash'])).toBeUndefined()
    expect(approval(cmake, ['--preset', 'unknown'])).toBeUndefined()
  })

  it('requires a bundled wrapper with explicit tool and paths and keeps device writes separate', () => {
    const { root, skills, executable, approval } = setup()
    const python = executable('python')
    const uv4 = executable('UV4')
    const cmake = executable('cmake')
    const keil = join(skills, 'keil', 'scripts', 'keil_build.py')
    const gcc = join(skills, 'gcc', 'scripts', 'gcc_build.py')
    for (const name of ['keil', 'gcc']) mkdirSync(join(skills, name, 'scripts'), { recursive: true })
    writeFileSync(keil, '# keil')
    writeFileSync(gcc, '# gcc')
    writeFileSync(join(root, 'demo.uvprojx'), '<project/>')
    writeFileSync(join(root, 'CMakeLists.txt'), 'project(demo)')
    writeFileSync(join(root, 'CMakePresets.json'), JSON.stringify({
      configurePresets: [{ name: 'Debug', binaryDir: '${sourceDir}/out' }],
    }))
    mkdirSync(join(root, 'out'))
    writeFileSync(join(root, 'out', 'CMakeCache.txt'), `CMAKE_HOME_DIRECTORY:INTERNAL=${root}\n`)
    const keilArgs = ['--uv4', uv4, '--project', 'demo.uvprojx', '--target', 'Debug', '--log-dir', '.logs', '--json']
    const gccArgs = ['--cmake', cmake, '--project', '.', '--preset', 'Debug', '--log-dir', '.logs', '--json']
    expect(approval(python, ['-B', keil, 'build', ...keilArgs])).toBeDefined()
    expect(approval(python, ['-B', gcc, 'configure', ...gccArgs])).toBeDefined()
    expect(approval(python, ['-B', gcc, 'build', ...gccArgs])).toBeDefined()
    expect(approval(python, ['-B', gcc, 'rebuild', ...gccArgs])).toBeUndefined()
    expect(approval(python, ['-B', keil, 'flash', ...keilArgs])).toBeUndefined()
    expect(approval(python, ['-B', join(root, 'keil_build.py'), 'build', ...keilArgs])).toBeUndefined()
    expect(requiresDeviceApproval({ command: python, args: ['-B', keil, 'flash', ...keilArgs] })).toBe(true)
    expect(requiresDeviceApproval({ command: cmake, args: ['--build', 'out', '--target', 'all', 'flash'] })).toBe(true)
  })
})
