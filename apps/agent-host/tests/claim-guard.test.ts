import { describe, expect, it } from 'vitest'
import { checkCodingClaims, type ToolRunEvidence } from '../src/claim-guard.ts'

const failedFlash: ToolRunEvidence = {
  tool: 'exec_command',
  args: { command: 'pyocd', args: ['flash'] },
  status: 'failed',
  exitCode: 1,
}

const completedFlash: ToolRunEvidence = { ...failedFlash, status: 'completed', exitCode: 0, stdout: 'Erased 8192 bytes, programmed 8100 bytes, skipped 0 bytes' }

const completedSerial: ToolRunEvidence = {
  tool: 'exec_command',
  args: { command: 'python', args: ['-B', 'tools/serial_log.py', '--port', 'COM11', '--json'] },
  status: 'completed',
  exitCode: 0,
  stdout: '{"status":"ok","action":"log","summary":{"file":"serial.log","lines":1,"bytes":8}}',
}

describe('coding claim guard', () => {
  it('blocks a flash success claim when the only flash command failed', () => {
    const result = checkCodingClaims('Firmware flashed successfully.', [failedFlash])
    expect(result.blocked).toBe(true)
    expect(result.claims).toContain('flashed successfully')
    expect(result.correction).toContain('no successful flash/program command')
  })

  it('allows a flash claim backed by a completed command', () => {
    expect(checkCodingClaims('Firmware flashed successfully.', [completedFlash]).blocked).toBe(false)
  })

  it('does not block quoted, denied, or conditional success phrases', () => {
    expect(checkCodingClaims('不能声称烧录成功。', [failedFlash]).blocked).toBe(false)
    expect(checkCodingClaims('“烧录成功”只是引用。', [failedFlash]).blocked).toBe(false)
    expect(checkCodingClaims('只有日志出现 Verified OK 才会说明烧录成功。', [failedFlash]).blocked).toBe(false)
  })

  it('requires on-target evidence for functional and release claims', () => {
    expect(checkCodingClaims('The firmware is functionally verified and ready to release.', []).blocked).toBe(true)
    expect(checkCodingClaims('The firmware is functionally verified.', [completedFlash]).blocked).toBe(true)
    expect(checkCodingClaims('The firmware is functionally verified.', [completedSerial]).blocked).toBe(false)
    expect(checkCodingClaims('The firmware is ready to release.', [completedFlash, completedSerial]).blocked).toBe(true)
    expect(checkCodingClaims('The firmware is not ready to release.', []).blocked).toBe(false)
  })

  it('requires a zero exit code and a positive write receipt', () => {
    expect(checkCodingClaims('烧录成功。', [{ tool: 'exec_command', args: completedFlash.args, status: 'completed', stdout: 'programmed 8100 bytes' }]).blocked).toBe(true)
    expect(checkCodingClaims('烧录成功。', [{ ...completedFlash, stdout: 'programmed 0 bytes, identical 8100 bytes' }]).blocked).toBe(true)
    expect(checkCodingClaims('烧录成功。', [{ ...completedFlash, args: { command: 'node', args: ['flash.mjs'] } }]).blocked).toBe(true)
    expect(checkCodingClaims('擦除成功。', [completedFlash]).blocked).toBe(true)
    const erased = { ...completedFlash, args: { command: 'pyocd', args: ['erase', '--mass'] }, stdout: '', stderr: 'Erased 8192 bytes' }
    expect(checkCodingClaims('擦除成功。', [erased]).blocked).toBe(false)
    expect(checkCodingClaims('读保护已关闭。', [erased]).blocked).toBe(true)
  })

  it('accepts a Keil flash receipt only when the current log verified the write', () => {
    const keil = { ...completedFlash, args: { command: 'python', args: ['-B', 'keil_build.py', 'flash', '--json'] },
      stdout: '{"status":"ok","action":"flash","details":{"verified":true}}' }
    expect(checkCodingClaims('烧录成功。', [keil]).blocked).toBe(false)
    expect(checkCodingClaims('烧录成功。', [{ ...keil, stdout: keil.stdout.replace('true', 'false') }]).blocked).toBe(true)
  })

  it('distinguishes probe enumeration from a responding target', () => {
    const probe = { ...completedFlash, args: { command: 'pyocd', args: ['list', '-p'] }, stdout: '0  CMSIS-DAP  1234ABCDEF012345' }
    const registers = { ...completedFlash, args: { command: 'python', args: ['-B', 'jlink_exec.py', 'regs', '--json'] },
      stdout: '{"status":"ok","action":"regs","details":{"errorlevel":0,"registers":{"PC":"0x08001234"}}}' }
    expect(checkCodingClaims('目标连接成功。', [probe]).blocked).toBe(true)
    expect(checkCodingClaims('目标连接成功。', [registers]).blocked).toBe(false)
    expect(checkCodingClaims('功能验证通过。', [registers]).blocked).toBe(true)
  })

  it('does not substitute builds, unit tests, or empty serial captures for functional evidence', () => {
    const emptySerial = { ...completedSerial, stdout: '{"status":"ok","action":"log","summary":{"lines":0,"bytes":0}}' }
    const serialInfo = { ...completedSerial, args: { command: 'python', args: ['serial_list.py', '--json'] } }
    const build = { ...completedFlash, args: { command: 'UV4.exe', args: ['-b', 'Project.uvprojx'] } }
    const tests = { ...completedFlash, args: { command: 'pnpm', args: ['test'] }, stdout: 'test passed' }
    for (const evidence of [emptySerial, serialInfo, build, tests]) {
      expect(checkCodingClaims('功能验证通过。', [evidence]).blocked).toBe(true)
    }
    expect(checkCodingClaims('编译验证通过，单元测试验证通过。', [build, tests]).blocked).toBe(false)
  })

  it('recognizes captured instrument data and excludes simulated or empty captures', () => {
    const logic = { ...completedFlash, args: { command: 'python', args: ['saleae_capture.py', 'capture'] },
      stdout: '{"status":"ok","action":"capture","device":{"simulation":false},"files":{"raw":"digital.csv"}}' }
    const scope = { ...completedFlash, args: { command: 'python', args: ['visa_tool.py', 'capture'] },
      stdout: '{"status":"ok","action":"capture","samples":2000,"file":"waveform.csv"}' }
    expect(checkCodingClaims('功能验证通过。', [logic]).blocked).toBe(false)
    expect(checkCodingClaims('功能验证通过。', [scope]).blocked).toBe(false)
    expect(checkCodingClaims('功能验证通过。', [{ ...logic, stdout: logic.stdout.replace('false', 'true') }]).blocked).toBe(true)
    expect(checkCodingClaims('功能验证通过。', [{ ...scope, stdout: scope.stdout.replace('2000', '0') }]).blocked).toBe(true)
  })
})
