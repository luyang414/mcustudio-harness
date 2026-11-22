import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createBuildSnapshot } from '../src/build-snapshot.js'
import { findIarInstallations, resolveBuildBinding } from '../src/local-binding.js'
import { discoverBuildEntries, parseProjectConfig, ProjectConfigRevisions, type ProjectBuildConfig } from '../src/project-config.js'
import { validateBuildConfigSnapshot } from '../../operation-host/src/config-snapshot.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function project() {
  const root = mkdtempSync(join(tmpdir(), 'desktop-native-build-'))
  roots.push(root)
  const write = (path: string, body: string | object) => writeFileSync(join(root, path),
    typeof body === 'string' ? body : JSON.stringify(body))
  return { root, write }
}

const common = { id: 'native', revision: 1, displayName: 'Native', workdir: '.' }
const cmake: ProjectBuildConfig = { ...common, entryType: 'cmake-project', toolchain: 'cmake-gcc',
  entryPath: 'CMakeLists.txt', target: 'build-debug' }
const iar: ProjectBuildConfig = { ...common, entryType: 'iar-project', toolchain: 'iar-ewarm',
  entryPath: 'Blink.ewp', target: 'Debug UART' }

function cmakeProject() {
  const fixture = project()
  fixture.write('CMakeLists.txt', 'cmake_minimum_required(VERSION 3.23)\nproject(Blink)\n')
  fixture.write('arm-gcc.cmake', 'set(CMAKE_SYSTEM_NAME Generic)\n')
  fixture.write('CMakePresets.json', { version: 4, include: ['base.json'],
    configurePresets: [{ name: 'arm-debug', inherits: 'arm' }] })
  fixture.write('base.json', { version: 4,
    configurePresets: [{ name: 'arm', hidden: true, generator: 'MSYS Makefiles', toolchainFile: '${sourceDir}/arm-gcc.cmake',
      binaryDir: '${sourceDir}/out/${presetName}' }] })
  fixture.write('CMakeUserPresets.json', { version: 4, buildPresets: [
    { name: 'build-base', hidden: true, configurePreset: 'arm-debug', targets: ['blink'], jobs: 2, cleanFirst: true },
    { name: 'build-debug', inherits: 'build-base', condition: true, verbose: true },
  ] })
  return fixture
}

const cmakeList = 'Available configure presets:\n\n  "arm-debug"\n\nAvailable build presets:\n\n  "build-debug"\n'
const exe = join(tmpdir(), 'test-tools', 'cmake.exe')
const toolDeps = { exists: () => true, statSize: () => 123, hashFile: () => 'a'.repeat(64),
  canonicalExecutable: (path: string) => path, readVersion: () => 'cmake version 3.29.0',
  env: { MCU_BUILD_CMAKE: exe }, readCMakePresets: vi.fn(() => cmakeList) }

it('discovers and binds a CMake build preset with separate configure and inherited output settings', () => {
  const { root } = cmakeProject()
  expect(discoverBuildEntries(root)).toEqual([expect.objectContaining({ entryType: 'cmake-project', target: 'build-debug' })])
  const result = resolveBuildBinding({ projectRoot: root, config: cmake }, toolDeps)
  expect(result).toMatchObject({ ok: true, binding: {
    argv: ['--build', '--preset', 'build-debug'], configureArgv: ['--preset', 'arm-debug'],
    outputDirectory: join(root, 'out', 'arm-debug'),
    inputFiles: expect.arrayContaining(['CMakeLists.txt', 'CMakePresets.json', 'CMakeUserPresets.json', 'base.json', 'arm-gcc.cmake'].map(name =>
      expect.objectContaining({ path: join(root, name), sha256: expect.stringMatching(/^[0-9a-f]{64}$/u) }))),
  } })
  expect(toolDeps.readCMakePresets).toHaveBeenCalledWith(exe, root, expect.any(Object))
  if (!result.ok) return
  const { snapshot } = createBuildSnapshot({ projectId: 'test', projectRoot: root, config: cmake,
    binding: result.binding, projectConfigRevision: 1 })
  expect(snapshot).toMatchObject({ configureArgv: ['--preset', 'arm-debug'], inputFiles: result.binding.inputFiles,
    outputDirectory: join(root, 'out', 'arm-debug') })
  if (process.platform === 'win32') expect(validateBuildConfigSnapshot(snapshot, 'test')).toMatchObject({ ok: true })
})

it.skipIf(!process.env['MCU_BUILD_TEST_CMAKE'])('lists the fixture presets with an installed CMake', () => {
  const { root } = cmakeProject()
  const result = resolveBuildBinding({ projectRoot: root, config: cmake }, {
    env: { SystemRoot: process.env.SystemRoot, MCU_BUILD_CMAKE: process.env['MCU_BUILD_TEST_CMAKE'] },
  })
  expect(result).toMatchObject({ ok: true, binding: {
    configureArgv: ['--preset', 'arm-debug'], argv: ['--build', '--preset', 'build-debug'],
  } })
})

it('refuses an unlisted CMake preset and refuses dynamic includes before invoking CMake', () => {
  const { root, write } = cmakeProject()
  const list = vi.fn(() => 'Available configure presets:\n  "arm-debug"\n')
  const bind = () => resolveBuildBinding({ projectRoot: root, config: cmake }, { ...toolDeps, readCMakePresets: list })
  expect(bind()).toMatchObject({ ok: false, code: 'project_config_error' })
  expect(list).toHaveBeenCalledTimes(1)
  write('CMakePresets.json', { version: 7, include: ['$penv{UNTRUSTED}/presets.json'] })
  expect(bind()).toMatchObject({ ok: false, code: 'project_config_error' })
  expect(list).toHaveBeenCalledTimes(1)
})

it('refuses native output that already contains a source file', () => {
  const { root, write } = cmakeProject()
  mkdirSync(join(root, 'out', 'arm-debug'), { recursive: true })
  write('out/arm-debug/main.c', 'int main(void) {}')
  expect(resolveBuildBinding({ projectRoot: root, config: cmake }, toolDeps)).toMatchObject({
    ok: false, code: 'project_config_error',
  })
})

it('rejects an external output or native build directory override before probing CMake', () => {
  const { root, write } = cmakeProject()
  const list = vi.fn(() => cmakeList)
  const bind = () => resolveBuildBinding({ projectRoot: root, config: cmake }, { ...toolDeps, readCMakePresets: list })
  write('CMakeUserPresets.json', { version: 4, buildPresets: [
    { name: 'build-debug', configurePreset: 'arm-debug', nativeToolOptions: ['-C', '..'] },
  ] })
  expect(bind()).toMatchObject({ ok: false, code: 'project_config_error' })
  write('base.json', { version: 4, configurePresets: [
    { name: 'arm', hidden: true, generator: 'MSYS Makefiles', binaryDir: '../external' },
  ] })
  write('CMakeUserPresets.json', { version: 4, buildPresets: [{ name: 'build-debug', configurePreset: 'arm-debug' }] })
  expect(bind()).toMatchObject({ ok: false, code: 'project_config_error' })
  expect(list).not.toHaveBeenCalled()
})

it.skipIf(process.platform !== 'win32')('reports an incompatible Ninja preset before creating a build plan', () => {
  const { root, write } = cmakeProject()
  write('base.json', { version: 4, configurePresets: [
    { name: 'arm', hidden: true, generator: 'Ninja', binaryDir: 'out/arm-debug' },
  ] })
  const list = vi.fn(() => cmakeList)
  expect(resolveBuildBinding({ projectRoot: root, config: cmake }, { ...toolDeps, readCMakePresets: list })).toMatchObject({
    ok: false, code: 'project_config_error', error: expect.stringContaining('Windows ACL'),
  })
  expect(list).not.toHaveBeenCalled()
})

it('changes the managed fingerprint when a consulted CMake include changes', () => {
  const { root, write } = cmakeProject()
  const snapshot = () => {
    const result = resolveBuildBinding({ projectRoot: root, config: cmake }, toolDeps)
    if (!result.ok) throw new Error(result.error)
    return createBuildSnapshot({ projectId: 'test', projectRoot: root, config: cmake,
      binding: result.binding, projectConfigRevision: 1 })
  }
  const fingerprint = (value: ReturnType<typeof snapshot>) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const before = snapshot()
  const revisions = new ProjectConfigRevisions()
  const revision = revisions.revisionFor(cmake.id, fingerprint(before), undefined, 7)
  expect(revision).toBe(7)
  expect(revisions.matchesRevision(cmake.id, fingerprint(before), revision)).toBe(true)
  write('base.json', { version: 4, configurePresets: [{ name: 'arm', hidden: true, generator: 'MSYS Makefiles',
    binaryDir: 'out/arm-debug', cacheVariables: { BOARD: 'new-board' } }] })
  const after = snapshot()
  expect(after.snapshot.argv).toEqual(before.snapshot.argv)
  expect(after.snapshot.outputDirectory).toBe(before.snapshot.outputDirectory)
  expect(revisions.matchesRevision(cmake.id, fingerprint(after), revision)).toBe(false)
  expect(revisions.revisionFor(cmake.id, fingerprint(after), undefined, 7)).toBe(8)
})

it('binds an IAR configuration to the declared executable directory and hashes the .ewp', () => {
  const { root, write } = project()
  const source = '<project>' + ['Debug UART', 'Release'].map(target => '<configuration><name>' + target
    + '</name><toolchain><name>ARM</name></toolchain><settings><name>General</name><data>'
    + '<option><name>ExePath</name><state>$PROJ_DIR$/out/' + target + '/Exe</state></option>'
    + '<option><name>ObjPath</name><state>out/' + target + '/Obj</state></option>'
    + '</data></settings></configuration>').join('') + '</project>'
  write('Blink.ewp', source)
  const iarExe = join(tmpdir(), 'test-tools', 'IarBuild.exe')
  expect(discoverBuildEntries(root).map(entry => entry.target)).toEqual(['Debug UART', 'Release'])
  const result = resolveBuildBinding({ projectRoot: root, config: iar }, {
    ...toolDeps, env: { MCU_BUILD_IAR: iarExe }, readIarVersion: () => '9.50',
  })
  expect(result).toMatchObject({ ok: true, binding: {
    executable: { path: iarExe, version: '9.50' }, argv: ['Blink.ewp', '-make', 'Debug UART', '-log', 'all'],
    outputDirectory: join(root, 'out', 'Debug UART', 'Exe'),
    inputFiles: [{ path: join(root, 'Blink.ewp'), sha256: createHash('sha256').update(source).digest('hex') }],
  } })
  if (process.platform === 'win32' && result.ok) {
    const { snapshot } = createBuildSnapshot({ projectId: 'test', projectRoot: root, config: iar,
      binding: result.binding, projectConfigRevision: 1 })
    expect(validateBuildConfigSnapshot(snapshot, 'test')).toMatchObject({ ok: true })
  }
})

it('accepts declared entry pairs and rejects an incompatible toolchain', () => {
  const config = (buildConfigs: unknown[]) => JSON.stringify({ schemaVersion: 1, defaultBuildConfigId: 'native', buildConfigs })
  expect(parseProjectConfig(config([cmake]))).toMatchObject({ ok: true })
  expect(parseProjectConfig(config([iar]))).toMatchObject({ ok: true })
  expect(parseProjectConfig(config([{ ...iar, toolchain: 'cmake-gcc' }]))).toMatchObject({ ok: false, code: 'unsupported' })
})

it('discovers trusted IarBuild installations and skips the workspace PATH entry', () => {
  const workspace = project()
  const ewarm9 = project()
  const ewarm8 = project()
  for (const folder of [workspace, ewarm9, ewarm8]) folder.write('IarBuild.exe', 'fixture')
  const overrides = { env: { PATH: [workspace.root, '.', ewarm9.root, ewarm8.root].join(delimiter) }, readIarRegistry: () => [] }
  expect(findIarInstallations(workspace.root, overrides)).toEqual(
    [join(ewarm9.root, 'IarBuild.exe'), join(ewarm8.root, 'IarBuild.exe')],
  )
  expect(findIarInstallations(workspace.root, {
    ...overrides,
    env: { ...overrides.env, MCU_BUILD_IAR: join(ewarm8.root, 'IarBuild.exe') },
  })).toEqual([join(ewarm8.root, 'IarBuild.exe')])
})

it.skipIf(!process.env['MCU_BUILD_TEST_IAR'])('finds the installed IarBuild through the registry', () => {
  const { root } = project()
  expect(findIarInstallations(root, { env: {} })).toContain(realpathSync.native(process.env['MCU_BUILD_TEST_IAR']!))
})

it('accepts only EWARM registry locations with an IarBuild executable outside the workspace', () => {
  const workspace = project()
  const ewarm = project()
  const unrelated = project()
  for (const folder of [workspace, ewarm, unrelated]) {
    mkdirSync(join(folder.root, 'common', 'bin'), { recursive: true })
    folder.write('common/bin/IarBuild.exe', 'fixture')
  }
  expect(findIarInstallations(workspace.root, { env: {}, readIarRegistry: () => [
    { DisplayName: 'IAR Embedded Workbench for Arm', InstallLocation: ewarm.root },
    { DisplayName: 'IAR Embedded Workbench for Arm', InstallLocation: workspace.root },
    { DisplayName: 'IAR Embedded Workbench for AVR', InstallLocation: unrelated.root },
    { DisplayName: 'IAR Embedded Workbench for Arm', InstallLocation: '.' },
  ] })).toEqual([join(ewarm.root, 'common', 'bin', 'IarBuild.exe')])
})

it('discovers IAR installations from explicit local install roots without trusting workspace executables', () => {
  const workspace = project()
  const external = project()
  for (const { root } of [workspace, external]) {
    const bin = join(root, 'common', 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'IarBuild.exe'), 'fixture')
  }
  expect(findIarInstallations(workspace.root, {
    env: { IAR_ROOT: workspace.root, EWARM_ROOT: external.root },
    readIarRegistry: () => [],
  })).toEqual([join(external.root, 'common', 'bin', 'IarBuild.exe')])
})
