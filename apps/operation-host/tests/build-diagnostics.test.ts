import { describe, expect, it } from 'vitest'
import { BuildDiagnosticReader } from '../src/build-diagnostics.js'

describe('build diagnostics', () => {
  it.each([
    'main.c(103): warning: #223-D: function declared implicitly',
    'main.c:103:3: warning: implicit function declaration [-Wimplicit-function-declaration]',
  ])('extracts the UV4 counts and first error after a compiler warning (%s)', warning => {
    const parser = new BuildDiagnosticReader(true)
    parser.append(warning + '\r\nObjects/Firmware.axf: Error: L6218E: Undefined sym')
    parser.append('bol Init\r\n"Objects/Firmware.axf" - 1 Error(s), 1 Warning(s).')
    expect(parser.finish()).toEqual({
      phase: 'build', errors: 1, warnings: 1,
      first: { severity: 'error', message: 'Objects/Firmware.axf: Error: L6218E: Undefined symbol Init' },
    })
  })

  it('reports the compiler error before a generic Make recipe failure', () => {
    const parser = new BuildDiagnosticReader(false)
    parser.append('make[1]: *** [step] Error 2\nmain.c:7: fatal error: SDK.h: No such file')
    expect(parser.finish()).toEqual({
      phase: 'build',
      first: { severity: 'error', message: 'main.c:7: fatal error: SDK.h: No such file' },
    })
  })

  it('preserves UV4 Program Size statistics from a split log line', () => {
    const parser = new BuildDiagnosticReader(true)
    parser.append('Program Size: Code=12345 RO-data=678 RW-')
    parser.append('data=90 ZI-data=1234\r\n"Objects/Firmware.axf" - 0 Error(s), 0 Warning(s).\r\n')
    expect(parser.finish()).toEqual({
      phase: 'build', errors: 0, warnings: 0, flashBytes: 13113, ramBytes: 1324,
    })
  })

  it('reports the IAR driver failure even when Ninja reports no compiler diagnostics', () => {
    const parser = new BuildDiagnosticReader('iar-ewarm')
    parser.append('Using D:\\IAR\\common\\bin\\ninja.exe for the build\r\nTotal number of errors: 0\r\n')
    parser.append('Total number of warnings: 0\r\nBuild fai')
    parser.append('led\r\n')
    expect(parser.finish()).toEqual({
      phase: 'build', errors: 0, warnings: 0,
      first: { severity: 'error', message: 'Build failed' },
    })
  })

  it('preserves an IAR license error ahead of the driver failure summary', () => {
    const parser = new BuildDiagnosticReader('iar-ewarm')
    parser.append('Fatal Error[LMS001]: Error in LcGetSelectedLicensesPath\n')
    parser.append('Total number of errors: 1\nTotal number of warnings: 0\nBuild failed\n')
    expect(parser.finish()).toEqual({
      phase: 'build', errors: 1, warnings: 0,
      first: { severity: 'error', message: 'Fatal Error[LMS001]: Error in LcGetSelectedLicensesPath' },
    })
  })

  it('leaves diagnostic facts absent when the log has no recognized evidence', () => {
    const parser = new BuildDiagnosticReader(false)
    parser.append('nothing to be done for all\n')
    expect(parser.finish()).toBeUndefined()
  })
})
