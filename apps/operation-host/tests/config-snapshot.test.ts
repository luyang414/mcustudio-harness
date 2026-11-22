import { describe, expect, it } from 'vitest'
import { validateBuildConfigSnapshot } from '../src/config-snapshot.ts'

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

const KEIL = {
  executable: { path: 'C:\\Keil_v5\\UV4\\UV4.exe', version: '5.43', size: 100, sha256: 'b'.repeat(64) },
  entryType: 'keil-project',
  toolchain: 'keil-mdk',
  entryPath: 'MDK-ARM/Firmware Demo.uvprojx',
  workdir: '.',
  cwd: VALID.projectRoot,
  target: '调试 Target (Release + UART)',
  argv: ['-r', 'MDK-ARM/Firmware Demo.uvprojx', '-t', '调试 Target (Release + UART)', '-j0'],
}

function accept(overrides: Record<string, unknown> = {}) {
  return validateBuildConfigSnapshot({ ...VALID, ...overrides }, 'd04')
}

describe('build config snapshot validation', () => {
  it('preserves the exact GCC fixture snapshot and its existing digest', () => {
    expect(accept()).toEqual({
      ok: true,
      snapshot: { ...VALID, configDigest: '4265767a4c3a98bbc96e2d874826da7d1b956d660dfdebc7921bacca945f7ed1' },
    })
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
    expect(accept({ toolchain: 'keil-mdk' })).toMatchObject({ ok: false, code: 'unsupported' })
    expect(accept({ ...KEIL, toolchain: 'gcc' })).toMatchObject({ ok: false, code: 'unsupported' })
  })

  it('preserves the native Keil target and argv in the registered snapshot', () => {
    const result = accept(KEIL)
    expect(result).toMatchObject({
      ok: true,
      snapshot: { ...KEIL, entryPath: 'MDK-ARM\\Firmware Demo.uvprojx' },
    })
    if (result.ok) expect(validateBuildConfigSnapshot(result.snapshot, 'd04')).toEqual(result)
  })

  it.each(['', '  ', '-rebuild', ' -rebuild', 'Debug\nRelease', 'Debug\u0085', 'A'.repeat(129)])(
    'rejects invalid native Keil target %j',
    target => {
      const argv = [...KEIL.argv]
      argv[3] = target
      expect(accept({ ...KEIL, target, argv })).toMatchObject({ ok: false, code: 'project_config_error' })
    },
  )

  it.each([
    { name: 'different project', argv: ['-r', 'MDK-ARM/Other.uvprojx', '-t', KEIL.target, '-j0'] },
    { name: 'drive-relative project', argv: ['-r', 'C:MDK-ARM/Firmware Demo.uvprojx', '-t', KEIL.target, '-j0'] },
    { name: 'different target', argv: ['-r', 'MDK-ARM/Firmware Demo.uvprojx', '-t', 'Other Target', '-j0'] },
    { name: 'caller-supplied log path', argv: [...KEIL.argv, '-o', 'elsewhere.log'] },
  ])('rejects a Keil command with a $name', ({ argv }) => {
    expect(accept({ ...KEIL, argv })).toMatchObject({ ok: false, code: 'project_config_error' })
  })

  it('accepts the registered Keil project through a sibling path relative to cwd', () => {
    expect(accept({
      ...KEIL,
      workdir: 'Build',
      cwd: VALID.projectRoot + '\\Build',
      argv: ['-r', '../MDK-ARM/Firmware Demo.uvprojx', '-t', KEIL.target, '-j0'],
    })).toMatchObject({ ok: true })
  })

  it('rejects a snapshot whose stored digest does not match its content', () => {
    expect(accept({ configDigest: 'b'.repeat(64) })).toMatchObject({ ok: false })
  })

  it('binds the exact CMake commands, output directory, and entry/preset fingerprints', () => {
    const cmake = {
      entryType: 'cmake-project', toolchain: 'cmake-gcc', entryPath: 'CMakeLists.txt',
      workdir: '.', cwd: VALID.projectRoot, target: 'arm-debug',
      executable: { ...VALID.executable, path: 'C:\\tools\\CMake\\bin\\cmake.exe' },
      configureArgv: ['--preset', 'board-debug'], argv: ['--build', '--preset', 'arm-debug'],
      outputDirectory: VALID.projectRoot + '\\build\\debug',
      inputFiles: ['CMakeLists.txt', 'CMakePresets.json'].map(name => ({ path: VALID.projectRoot + '\\' + name, sha256: 'c'.repeat(64) })),
    }
    const recorded = accept(cmake)
    expect(recorded).toMatchObject({ ok: true, snapshot: cmake })
    if (recorded.ok) {
      expect(accept({ ...cmake, configureArgv: ['--preset', 'other'], configDigest: recorded.snapshot.configDigest })).toMatchObject({ ok: false })
    }
    for (const invalid of [
      { configureArgv: undefined }, { configureArgv: ['--preset', '--fresh'] },
      { argv: [...cmake.argv, '--clean-first'] },
      { outputDirectory: VALID.projectRoot + '\\build\\..\\debug' },
      { outputDirectory: VALID.projectRoot + '\\.mcu-desktop' },
      { inputFiles: cmake.inputFiles.slice(1) },
      { inputFiles: [cmake.inputFiles[0], cmake.inputFiles[0]] },
    ]) {
      expect(accept({ ...cmake, ...invalid })).toMatchObject({ ok: false })
    }
  })

  it('validates the IarBuild command against the registered .ewp and configuration', () => {
    const iar = {
      entryType: 'iar-project', toolchain: 'iar-ewarm', entryPath: 'EIDE\\Firmware.ewp',
      executable: { ...VALID.executable, path: 'C:\\tools\\IAR\\common\\bin\\IarBuild.exe' },
      target: 'Debug STM32',
      argv: ['Firmware.ewp', '-make', 'Debug STM32', '-log', 'all'],
      outputDirectory: VALID.projectRoot + '\\EIDE\\Debug\\Exe',
      inputFiles: [{ path: VALID.projectRoot + '\\EIDE\\Firmware.ewp', sha256: 'c'.repeat(64) }],
    }
    expect(accept(iar)).toMatchObject({ ok: true, snapshot: iar })
    expect(accept({ ...iar, configureArgv: ['--preset', 'debug'] })).toMatchObject({ ok: false })
    expect(accept({ ...iar, argv: ['Other.ewp', ...iar.argv.slice(1)] })).toMatchObject({ ok: false })
  })

  it('rejects a malformed executable identity', () => {
    expect(accept({ executable: { path: 'C:\\arm\\gcc.exe', version: '', size: 1, sha256: 'a'.repeat(64) } })).toMatchObject({ ok: false })
    expect(accept({ executable: { path: 'arm/gcc.exe', version: '1', size: 1, sha256: 'a'.repeat(64) } })).toMatchObject({ ok: false })
  })
})
