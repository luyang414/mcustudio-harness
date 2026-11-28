import { describe, expect, it } from 'vitest'
import { checkCodingClaims, type ToolRunEvidence } from '../src/claim-guard.ts'

const failedFlash: ToolRunEvidence = {
  tool: 'exec_command',
  args: { command: 'pyocd', args: ['flash'] },
  status: 'failed',
  exitCode: 1,
}

const completedFlash: ToolRunEvidence = { ...failedFlash, status: 'completed', exitCode: 0 }

const completedSerial: ToolRunEvidence = {
  tool: 'exec_command',
  args: { command: 'python', args: ['tools/serial_log.py', '--port', 'COM11'] },
  status: 'completed',
  exitCode: 0,
  output: 'boot ok',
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
    expect(checkCodingClaims('The firmware is not ready to release.', []).blocked).toBe(false)
  })
})
