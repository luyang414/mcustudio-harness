import { describe, expect, it } from 'vitest'
import { resolveBuildBinding, type BindingDependencies } from '../src/local-binding.ts'

const config = {
  id: 'gcc-make',
  revision: 1,
  displayName: 'GCC / Make（EIDE）',
  entryType: 'makefile' as const,
  entryPath: 'EIDE\\Makefile',
  workdir: 'EIDE',
  target: 'all',
  toolchain: 'gcc' as const,
}

function deps(overrides: Partial<BindingDependencies> = {}): Partial<BindingDependencies> {
  const files = new Set(['C:\\tools\\make.exe', 'C:\\work\\proj\\EIDE'])
  return {
    exists: path => files.has(path),
    statSize: () => 1234,
    hashFile: () => 'a'.repeat(64),
    readVersion: () => 'GNU Make 3.81',
    env: { MCU_BUILD_MAKE: 'C:\\tools\\make.exe', GCC_PATH: 'C:\\arm\\bin' },
    homeDir: 'C:\\Users\\test',
    ...overrides,
  }
}

describe('本机构建绑定', () => {
  it('解析可执行文件身份、参数、工作目录与白名单环境', () => {
    const result = resolveBuildBinding({ projectRoot: 'C:\\work\\proj', config }, deps())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.binding.executable).toEqual({
      path: 'C:\\tools\\make.exe', version: 'GNU Make 3.81', size: 1234, sha256: 'a'.repeat(64),
    })
    expect(result.binding.argv).toEqual(['-j1', 'all'])
    expect(result.binding.cwd).toBe('C:\\work\\proj\\EIDE')
    // MSYS Make 把 GCC_PATH 拼进 shell 命令；反斜杠会被当成转义符，必须转成正斜杠。
    expect(result.binding.envValues).toMatchObject({ GCC_PATH: 'C:/arm/bin' })
  })

  it('工具缺失时报告 environment_missing', () => {
    const result = resolveBuildBinding({ projectRoot: 'C:\\work\\proj', config }, deps({ exists: () => false }))
    expect(result).toMatchObject({ ok: false, code: 'environment_missing' })
  })

  it('读不到版本时不按“版本号相同”放行', () => {
    const result = resolveBuildBinding({ projectRoot: 'C:\\work\\proj', config }, deps({ readVersion: () => undefined }))
    expect(result).toMatchObject({ ok: false, code: 'environment_missing' })
  })

  it('工作目录缺失时报告 project_config_error', () => {
    const result = resolveBuildBinding({ projectRoot: 'C:\\work\\proj', config }, deps({
      exists: path => path === 'C:\\tools\\make.exe',
    }))
    expect(result).toMatchObject({ ok: false, code: 'project_config_error' })
  })

  it('缺省使用 EIDE 自带的 MSYS Make 路径', () => {
    const result = resolveBuildBinding({ projectRoot: 'C:\\work\\proj', config }, deps({
      env: { GCC_PATH: 'C:\\arm\\bin' },
      exists: path => path.endsWith('make.exe') || path === 'C:\\work\\proj\\EIDE',
    }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.binding.executable.path).toContain('.eide')
  })
})
