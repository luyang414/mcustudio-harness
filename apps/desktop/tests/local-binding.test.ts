import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createBuildSnapshot } from '../src/build-snapshot.ts'
import { resolveBuildBinding, type BindingDependencies } from '../src/local-binding.ts'
import { ProjectConfigRevisions } from '../src/project-config.ts'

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

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true })
})

function keilProject(options: string) {
  const projectRoot = mkdtempSync(join(tmpdir(), 'desktop-keil-binding-'))
  roots.push(projectRoot)
  const entry = join(projectRoot, 'MDK-ARM', 'App.uvprojx')
  mkdirSync(dirname(entry))
  function write(releaseOptions: string) {
    const project = '<Project><Targets><Target><TargetName>Debug</TargetName>'
      + '<TargetOption><TargetCommonOption><OutputDirectory>Debug</OutputDirectory><OutputName>Other</OutputName>'
      + '</TargetCommonOption></TargetOption></Target><Target><TargetName>Release 1</TargetName>'
      + '<TargetOption><TargetCommonOption>' + releaseOptions + '</TargetCommonOption></TargetOption></Target></Targets></Project>'
    writeFileSync(entry, project)
    return createHash('sha256').update(project).digest('hex')
  }
  const sha256 = write(options)
  const uv4 = resolve(tmpdir(), 'KEIL', 'UV4.exe')
  const selected = { ...config, entryType: 'keil-project' as const, toolchain: 'keil-mdk' as const,
    entryPath: 'MDK-ARM\\App.uvprojx', workdir: 'MDK-ARM', target: 'Release 1' }
  function bind() {
    const result = resolveBuildBinding({ projectRoot, config: selected }, deps({
      exists: () => true, env: { MCU_BUILD_UV4: uv4 }, readKeilVersion: () => '5.40.0.0',
    }))
    if (!result.ok) throw new Error(result.error)
    return createBuildSnapshot({ projectId: 'test', projectRoot, config: selected, binding: result.binding, projectConfigRevision: 1 }).snapshot
  }
  return { entry, sha256, uv4, bind, write }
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

  it('binds the selected Keil target output and listing directories and hashes the exact project bytes', () => {
    const project = keilProject('<OutputDirectory>.\\Objects\\</OutputDirectory><OutputName>Firmware Release</OutputName>'
      + '<ListingPath>.\\Listing\\</ListingPath>')
    expect(project.bind()).toMatchObject({
      executable: { path: project.uv4, version: '5.40.0.0' },
      cwd: dirname(project.entry),
      argv: ['-r', 'App.uvprojx', '-t', 'Release 1', '-j0'],
      outputDirectory: join(dirname(project.entry), 'Objects'),
      outputBasename: 'Firmware Release',
      listingDirectory: join(dirname(project.entry), 'Listing'),
      inputFiles: [{ path: project.entry, sha256: project.sha256 }],
    })
  })

  it('omits a duplicate listing directory and invalidates the reviewed revision when only .uvprojx bytes change', () => {
    const options = '<OutputDirectory>Objects</OutputDirectory><OutputName>Firmware</OutputName><ListingPath>./Objects/</ListingPath>'
    const project = keilProject(options)
    const reviewed = project.bind()
    expect(reviewed).not.toHaveProperty('listingDirectory')
    const revisions = new ProjectConfigRevisions()
    const revision = revisions.revisionFor(reviewed.buildConfigId, JSON.stringify(reviewed))
    project.write(options + '<!-- metadata edit -->')
    const current = project.bind()
    expect(current.argv).toEqual(reviewed.argv)
    expect(current.outputDirectory).toBe(reviewed.outputDirectory)
    expect(revisions.matchesRevision(reviewed.buildConfigId, JSON.stringify(current), revision)).toBe(false)
  })

  it('keeps the UV4 command and fingerprint when output proof is unavailable', () => {
    const project = keilProject('<OutputDirectory>.</OutputDirectory><OutputName>../unverifiable</OutputName>')
    const snapshot = project.bind()
    expect(snapshot.argv).toEqual(['-r', 'App.uvprojx', '-t', 'Release 1', '-j0'])
    expect(snapshot.inputFiles).toEqual([{ path: project.entry, sha256: project.sha256 }])
    expect(snapshot).not.toHaveProperty('outputDirectory')
    expect(snapshot).not.toHaveProperty('outputBasename')
  })
})
