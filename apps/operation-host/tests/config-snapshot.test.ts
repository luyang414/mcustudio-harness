import { describe, expect, it } from 'vitest'
import { configDigestOf, validateBuildConfigSnapshot } from '../src/config-snapshot.ts'

const VALID = {
  projectId: 'd04',
  projectRoot: 'C:\\work\\EXTI_ToggleLed_IT',
  buildConfigId: 'gcc-make',
  revision: 1,
  displayName: 'GCC / Make（EIDE）',
  entryType: 'makefile',
  entryPath: 'EIDE\\Makefile',
  workdir: 'EIDE',
  target: 'all',
  toolchain: 'gcc',
  projectConfigRevision: 2,
  executable: { path: 'C:\\tools\\arm\\bin\\arm-none-eabi-gcc.exe', version: '12.2.1', size: 100, sha256: 'a'.repeat(64) },
  argv: ['-j1', 'all'],
  cwd: 'C:\\work\\EXTI_ToggleLed_IT\\EIDE',
  envWhitelist: [{ name: 'GCC_PATH', valueRef: 'binding:gcc' }],
  writeScopes: ['C:\\work\\EXTI_ToggleLed_IT'],
  outputScopeTemplate: 'C:\\work\\EXTI_ToggleLed_IT\\.mcu-desktop\\mcu\\builds\\{operationId}\\output',
  externalRoots: [],
  macros: ['USE_HAL_DRIVER'],
}

function accept(overrides: Record<string, unknown> = {}) {
  return validateBuildConfigSnapshot({ ...VALID, ...overrides }, 'd04')
}

describe('build config snapshot validation', () => {
  it('accepts the design sample and computes a stable digest', () => {
    const result = accept()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const { configDigest, ...body } = result.snapshot
    expect(configDigest).toBe(configDigestOf(body))
  })

  it('rejects a project id that does not match the request', () => {
    expect(validateBuildConfigSnapshot(VALID, 'other')).toMatchObject({ ok: false })
  })

  it('rejects a cwd outside the project root', () => {
    expect(accept({ cwd: 'C:\\elsewhere' })).toMatchObject({ ok: false, code: 'project_config_error' })
  })

  it('rejects a relative entry path and traversal', () => {
    expect(accept({ entryPath: '..\\Makefile' })).toMatchObject({ ok: false })
    expect(accept({ workdir: 'C:\\work\\EXTI_ToggleLed_IT\\EIDE' })).toMatchObject({ ok: false })
  })

  it('rejects literal environment values and unknown variable names', () => {
    expect(accept({ envWhitelist: [{ name: 'GCC_PATH', valueRef: 'binding:gcc', value: 'C:\\arm' }] })).toMatchObject({ ok: false })
    expect(accept({ envWhitelist: [{ name: 'AWS_SECRET_ACCESS_KEY', valueRef: 'binding:x' }] })).toMatchObject({ ok: false })
  })

  it('requires the output scope template to contain the operation placeholder', () => {
    expect(accept({ outputScopeTemplate: 'C:\\work\\EXTI_ToggleLed_IT\\out' })).toMatchObject({ ok: false })
  })

  it('rejects an unsupported entry type or toolchain', () => {
    expect(accept({ entryType: 'cmake' })).toMatchObject({ ok: false, code: 'unsupported' })
    expect(accept({ toolchain: 'keil' })).toMatchObject({ ok: false, code: 'unsupported' })
  })

  it('rejects a snapshot whose stored digest does not match its content', () => {
    expect(accept({ configDigest: 'b'.repeat(64) })).toMatchObject({ ok: false })
  })

  it('rejects a malformed executable identity', () => {
    expect(accept({ executable: { path: 'C:\\arm\\gcc.exe', version: '', size: 1, sha256: 'a'.repeat(64) } })).toMatchObject({ ok: false })
    expect(accept({ executable: { path: 'arm/gcc.exe', version: '1', size: 1, sha256: 'a'.repeat(64) } })).toMatchObject({ ok: false })
  })
})
