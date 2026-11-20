import { describe, expect, it } from 'vitest'
import { createBuildSnapshot, outputScopeTemplateFor, parseExternalRoots, parseMacros } from '../src/build-snapshot.ts'

const config = {
  id: 'gcc-make',
  revision: 3,
  displayName: 'GCC / Make（EIDE）',
  entryType: 'makefile' as const,
  entryPath: 'EIDE\\Makefile',
  workdir: 'EIDE',
  target: 'all',
  toolchain: 'gcc' as const,
}

const binding = {
  executable: { path: 'C:\\tools\\make.exe', version: 'GNU Make 3.81', size: 1234, sha256: 'a'.repeat(64) },
  argv: ['-j1', 'all'],
  cwd: 'C:\\work\\proj\\EIDE',
  envValues: { GCC_PATH: 'C:\\arm\\bin', SystemRoot: 'C:\\Windows' },
}

describe('构建配置快照', () => {
  it('把工程声明与本机绑定拼成 Host 可登记的不可变快照', () => {
    const { snapshot, envValues } = createBuildSnapshot({
      projectId: 'proj-a',
      projectRoot: 'C:\\work\\proj',
      config,
      binding,
      projectConfigRevision: 5,
    })
    expect(snapshot).toMatchObject({
      projectId: 'proj-a',
      projectRoot: 'C:\\work\\proj',
      buildConfigId: 'gcc-make',
      revision: 3,
      projectConfigRevision: 5,
      argv: ['-j1', 'all'],
      cwd: 'C:\\work\\proj\\EIDE',
      writeScopes: ['C:\\work\\proj'],
      outputScopeTemplate: outputScopeTemplateFor('C:\\work\\proj'),
      externalRoots: [],
      macros: [],
    })
    expect(envValues).toMatchObject({ GCC_PATH: 'C:\\arm\\bin' })
  })

  it('环境变量只登记键与引用，值不进快照', () => {
    const { snapshot } = createBuildSnapshot({
      projectId: 'proj-a',
      projectRoot: 'C:\\work\\proj',
      config,
      binding,
      projectConfigRevision: 1,
    })
    expect(snapshot.envWhitelist).toEqual([
      { name: 'GCC_PATH', valueRef: 'binding:GCC_PATH' },
      { name: 'SystemRoot', valueRef: 'binding:SYSTEMROOT' },
    ])
    expect(JSON.stringify(snapshot)).not.toContain('arm\\\\bin')
  })

  it('外部监测根与宏只来自受信配置，并去重', () => {
    const { snapshot } = createBuildSnapshot({
      projectId: 'proj-a',
      projectRoot: 'C:\\work\\proj',
      config,
      binding,
      projectConfigRevision: 1,
      options: { externalRoots: ['D:\\sdk', 'D:\\sdk'], macros: ['USE_HAL_DRIVER'] },
    })
    expect(snapshot.externalRoots).toEqual(['D:\\sdk', 'D:\\sdk'])
    expect(snapshot.macros).toEqual(['USE_HAL_DRIVER'])
  })

  it('环境变量串解析去掉空项与重复项', () => {
    expect(parseExternalRoots('D:\\a; ;D:\\a;E:\\b')).toEqual(['D:\\a', 'E:\\b'])
    expect(parseExternalRoots(undefined)).toEqual([])
    expect(parseMacros('USE_HAL_DRIVER, , USE_HAL_DRIVER,STM32F072xB')).toEqual(['USE_HAL_DRIVER', 'STM32F072xB'])
  })
})
