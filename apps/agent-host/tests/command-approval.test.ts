import { describe, expect, it } from 'vitest'
import { requiresDeviceApproval } from '../src/command-approval.ts'

describe('command approval: device writes stay explicit', () => {
  it.each([
    { command: 'python', args: ['-B', 'build.py'] },
    { command: 'python', args: ['-B', 'keil_build.py', 'build'] },
    { command: 'node', args: ['--test'] },
    { command: 'git', args: ['status'] },
    { command: 'python', args: ['-B', 'serial_monitor.py', '--port', 'COM3'] },
    { command: 'python', args: ['-B', 'iar_debug.py', 'inspect', '--project', 'firmware.ewp'] },
    { command: 'C:/IAR/bin/CSpyBat.exe', args: ['--help'] },
  ])('keeps ordinary workspace command auto: $command $args', params => {
    expect(requiresDeviceApproval(params)).toBe(false)
  })

  it.each([
    { command: 'python', args: ['-B', 'serial_send.py', '--port', 'COM3', 'hello'] },
    { command: 'python', args: ['-B', 'jlink_exec.py', 'flash', '--file', 'app.hex'] },
    { command: 'python', args: ['-B', 'openocd_run.py', 'erase', '--mode', 'mass'] },
    { command: 'python', args: ['-B', 'pyocd_tool.py', 'flash', '--file', 'app.hex'] },
    { command: 'python', args: ['-B', 'probe_rs_exec.py', 'download'] },
    { command: 'python', args: ['tools/keil_build.py', 'flash'] },
    { command: 'cmake', args: ['--build', 'out', '--target', 'all', 'flash_board'] },
    { command: 'cmake', args: ['--build', 'out', '--', 'flash_board'] },
    { command: 'C:/Keil/UV4.exe', args: ['-f', 'project.uvprojx'] },
    { command: 'C:/IAR/bin/CSpyBat.exe', args: ['-f', 'firmware.Debug.general.xcl'] },
    { command: 'py.exe', args: ['-3', '-B', 'iar_debug.py', 'run'] },
    { command: 'python', args: ['-B', 'iar_debug.py', 'run'] },
  ])('requires confirmation for device writes: $command $args', params => {
    expect(requiresDeviceApproval(params)).toBe(true)
  })
})
