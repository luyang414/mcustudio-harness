import { createHash } from 'node:crypto'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  discoverBuildEntries, isCMakeGeneratedMakefile, readProjectConfig, ProjectConfigRevisions, parseProjectConfig, projectConfigPath,
  readProjectDetails, resolveProjectBuildEntry, saveProjectDetails,
} from '../src/project-config.ts'

const VALID = {
  schemaVersion: 1,
  displayName: 'EXTI_ToggleLed_IT',
  defaultBuildConfigId: 'gcc-make',
  buildConfigs: [{
    id: 'gcc-make',
    revision: 1,
    displayName: 'GCC / Make（EIDE）',
    entryType: 'makefile',
    entryPath: 'EIDE/Makefile',
    workdir: 'EIDE',
    target: 'all',
    toolchain: 'gcc',
  }],
}

function parse(overrides: Record<string, unknown> = {}) {
  return parseProjectConfig(JSON.stringify({ ...VALID, ...overrides }))
}

it('keeps a native Makefile and excludes a CMake-generated Makefile in a known discovery directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-build-entry-'))
  try {
    mkdirSync(join(root, 'EIDE'))
    writeFileSync(join(root, 'Makefile'), 'all:\n\t@echo Building\n')
    writeFileSync(join(root, 'EIDE', 'Makefile'), '# CMAKE generated file: DO NOT EDIT!\n')
    writeFileSync(join(root, 'EIDE', 'CMakeCache.txt'), '# CMakeCache\n')
    expect(isCMakeGeneratedMakefile(join(root, 'EIDE', 'Makefile'))).toBe(true)
    expect(discoverBuildEntries(root).map(entry => entry.entryPath)).toEqual(['Makefile'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('工程配置解析', () => {
  it('接受设计样例并给出文件摘要', () => {
    const result = parse()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.config.defaultBuildConfigId).toBe('gcc-make')
    expect(result.config.buildConfigs[0]).toMatchObject({ entryPath: 'EIDE\\Makefile', workdir: 'EIDE', target: 'all' })
    expect(result.config.fileDigest).toMatch(/^[a-f0-9]{64}$/u)
  })

  it('拒绝非法 JSON 与不支持的 schemaVersion', () => {
    expect(parseProjectConfig('{')).toMatchObject({ ok: false, code: 'invalid' })
    expect(parse({ schemaVersion: 2 })).toMatchObject({ ok: false, code: 'unsupported' })
  })

  it('拒绝未知入口类型与工具链', () => {
    const entryType = { ...VALID.buildConfigs[0], entryType: 'cmake' }
    expect(parse({ buildConfigs: [entryType] })).toMatchObject({ ok: false, code: 'unsupported' })
    const toolchain = { ...VALID.buildConfigs[0], toolchain: 'keil' }
    expect(parse({ buildConfigs: [toolchain] })).toMatchObject({ ok: false, code: 'unsupported' })
  })

  it('拒绝越界或绝对路径的入口', () => {
    for (const entryPath of ['../Makefile', 'C:/abs/Makefile', 'EIDE/../../x']) {
      expect(parse({ buildConfigs: [{ ...VALID.buildConfigs[0], entryPath }] })).toMatchObject({ ok: false, code: 'invalid' })
    }
  })

  it('拒绝重复编号与未声明的默认配置', () => {
    expect(parse({ buildConfigs: [VALID.buildConfigs[0], VALID.buildConfigs[0]] })).toMatchObject({ ok: false })
    expect(parse({ defaultBuildConfigId: 'other' })).toMatchObject({ ok: false })
  })

  it('拒绝空配置列表与非法修订', () => {
    expect(parse({ buildConfigs: [] })).toMatchObject({ ok: false })
    expect(parse({ buildConfigs: [{ ...VALID.buildConfigs[0], revision: 0 }] })).toMatchObject({ ok: false })
  })

  it('缺少文件时报告 missing，而不是非法', () => {
    const result = readProjectConfig('D:\\does-not-exist-' + Date.now())
    expect(result).toMatchObject({ ok: false, code: 'missing' })
    expect(projectConfigPath('D:\\A')).toBe('D:\\A\\mcustudio.json')
  })
})

describe('工程配置修订', () => {
  it('摘要不变时修订不变，摘要变化时递增', () => {
    const saved: unknown[] = []
    const revisions = new ProjectConfigRevisions(() => undefined, value => saved.push(value))
    expect(revisions.revisionFor('proj-a', 'digest-1')).toBe(1)
    expect(revisions.revisionFor('proj-a', 'digest-1')).toBe(1)
    expect(revisions.revisionFor('proj-a', 'digest-2')).toBe(2)
    expect(saved.length).toBe(2)
  })

  it('能从已保存状态恢复', () => {
    const revisions = new ProjectConfigRevisions(() => ({ 'proj-a': { digest: 'digest-1', revision: 7 } }), () => undefined)
    expect(revisions.revisionFor('proj-a', 'digest-1')).toBe(7)
    expect(revisions.revisionFor('proj-a', 'digest-2')).toBe(8)
  })
})

describe('工程资料持久化', () => {
  const hardware = { part: 'PY32F072', packageName: '', board: 'Rev. B', note: '板卡丝印', wire: false, target: true }
  const declaration = { sdk: 'Firmware V1.1.4', hal: '', pack: 'Pack 1.2.6', macros: 'USE_HAL_DRIVER', note: '' }
  let fixture: string
  let root: string
  let file: string

  beforeEach(() => {
    fixture = mkdtempSync(join(tmpdir(), 'mcu-project-details-'))
    root = join(fixture, 'project')
    mkdirSync(root)
    file = projectConfigPath(root)
  })

  afterEach(() => rmSync(fixture, { recursive: true, force: true }))

  it('按工程保存并重读两类资料，清除字段时不改动另一类资料', () => {
    writeFileSync(file, JSON.stringify(VALID))
    const other = join(fixture, 'other')
    mkdirSync(other)
    writeFileSync(projectConfigPath(other), JSON.stringify(VALID))

    expect(readProjectDetails(root)).toEqual({})
    expect(saveProjectDetails(root, { hardware: { ...hardware, part: ' PY32F072 ' } })).toEqual({ hardware })
    expect(saveProjectDetails(root, { declaration })).toEqual({ hardware, declaration })
    expect(readProjectDetails(root)).toEqual({ hardware, declaration })
    expect(readProjectDetails(other)).toEqual({})
    const updated = { ...hardware, part: '', target: false }
    expect(saveProjectDetails(root, { hardware: updated })).toEqual({ hardware: updated, declaration })
  })

  it('保留构建与未知数据，资料变更沿用构建修订', () => {
    const buildConfigs = [{ ...VALID.buildConfigs[0], future: { flags: ['-O2'] } }]
    const original = { ...VALID, buildConfigs, vendor: { profile: '\\lab', enabled: true } }
    const source = JSON.stringify(original).replace('"enabled":true', '"enabled":true,"large":9007199254740993')
    writeFileSync(file, source)
    const before = readProjectConfig(root)
    if (!before.ok) throw new Error(before.error)
    const revisions = new ProjectConfigRevisions()
    expect(revisions.revisionFor('p', before.config.fileDigest)).toBe(1)
    expect(revisions.revisionForConfig('p', before.config)).toBe(1)

    saveProjectDetails(root, { hardware })
    const saved = readFileSync(file, 'utf8')
    expect(JSON.parse(saved)).toMatchObject({ ...original, hardware })
    expect(saved).toContain('9007199254740993')
    const after = readProjectConfig(root)
    if (!after.ok) throw new Error(after.error)
    expect(after.config.buildConfigs).toEqual(before.config.buildConfigs)
    expect(after.config.fileDigest).toEqual(createHash('sha256').update(saved, 'utf8').digest('hex'))
    expect(revisions.revisionForConfig('p', after.config)).toBe(1)
    expect(revisions.revisionForConfig('p', {
      ...after.config,
      fileDigest: 'changed',
      buildConfigs: after.config.buildConfigs.map(config => ({ ...config, target: 'test' })),
    })).toBe(2)
    saveProjectDetails(root, { hardware })
    expect(readFileSync(file, 'utf8')).toBe(saved)
  })

  it('只接受单个已知节和完整、有界的封闭字段集', () => {
    const source = JSON.stringify(VALID)
    writeFileSync(file, source)
    const invalid = [
      null, [], {}, { hardware, declaration }, { hardware, root: fixture }, { hardware: [] },
      { hardware: { part: 'PY32' } }, { hardware: { ...hardware, pin: 'PA2' } },
      { hardware: { ...hardware, wire: 'true' } }, { hardware: { ...hardware, part: ' '.repeat(2048) } },
      { declaration: { ...declaration, note: 'x'.repeat(4096) } }, { declaration: { ...declaration, sdk: 'text\u0000' } },
    ]
    for (const input of invalid) expect(() => saveProjectDetails(root, input)).toThrow()
    expect(readFileSync(file, 'utf8')).toBe(source)
  })

  it('忽略无效的可选节，保留它的原始值与另一个可读节', () => {
    const malformed = { ...hardware, wire: 1 }
    writeFileSync(file, JSON.stringify({ ...VALID, hardware: malformed, declaration }))
    expect(readProjectDetails(root)).toEqual({ declaration })
    const updated = { ...declaration, note: '来自工程说明' }
    expect(saveProjectDetails(root, { declaration: updated })).toEqual({ declaration: updated })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ hardware: malformed, declaration: updated })
    expect(saveProjectDetails(root, { hardware })).toEqual({ hardware, declaration: updated })
  })

  it('按需新建资料文件，并继续从工程识别构建入口', () => {
    expect(discoverBuildEntries(root)).toEqual([])
    expect(saveProjectDetails(root, { hardware })).toEqual({ hardware })
    expect(readProjectDetails(root)).toEqual({ hardware })
    expect(readProjectConfig(root)).toMatchObject({ ok: false, code: 'missing' })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ schemaVersion: 1, hardware })
    writeFileSync(join(root, 'Makefile'), 'all:\n')
    expect(discoverBuildEntries(root)).toMatchObject([{ entryPath: 'Makefile', target: 'all' }])
    mkdirSync(join(root, 'EIDE'))
    writeFileSync(join(root, 'EIDE', 'Makefile'), 'all:\n')
    expect(discoverBuildEntries(root)).toMatchObject([{ entryPath: 'Makefile' }, { entryPath: 'EIDE/Makefile' }])
    const configured = parse()
    if (!configured.ok) throw new Error(configured.error)
    expect(resolveProjectBuildEntry(root, configured.config.buildConfigs[0]!)).toBe('Makefile')
  })

  it('不将指向工程外的构建目录识别为入口', () => {
    const outside = join(fixture, 'outside-eide')
    mkdirSync(outside)
    writeFileSync(join(outside, 'Makefile'), 'all:\n')
    symlinkSync(outside, join(root, 'EIDE'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(discoverBuildEntries(root)).toEqual([])
    const configured = parse()
    if (!configured.ok) throw new Error(configured.error)
    expect(() => resolveProjectBuildEntry(root, configured.config.buildConfigs[0]!)).toThrow()
  })

  it('同时识别 Make 与 Keil 原生目标，Keil 的目标名称保留空格和实体', () => {
    writeFileSync(join(root, 'Makefile'), 'all:\n')
    mkdirSync(join(root, 'MDK-ARM'))
    writeFileSync(join(root, 'MDK-ARM', 'Project.uvprojx'), `<Project><Targets>
      <Target><TargetName>Release &amp; Debug</TargetName></Target>
      <Target><TargetName>Factory</TargetName></Target>
    </Targets></Project>`)
    expect(discoverBuildEntries(root)).toMatchObject([
      { entryType: 'makefile', toolchain: 'gcc', target: 'all' },
      { entryType: 'keil-project', toolchain: 'keil-mdk', entryPath: 'MDK-ARM/Project.uvprojx', target: 'Release & Debug' },
      { entryType: 'keil-project', toolchain: 'keil-mdk', entryPath: 'MDK-ARM/Project.uvprojx', target: 'Factory' },
    ])
  })

  it('Keil 目标的输出目录必须留在工程内', () => {
    const entry = join(root, 'Project.uvprojx')
    writeFileSync(entry, `<Project><Targets><Target><TargetName>Default</TargetName>
      <TargetOption><TargetCommonOption><OutputDirectory>../outside</OutputDirectory></TargetCommonOption></TargetOption>
    </Target></Targets></Project>`)
    const [config] = discoverBuildEntries(root)
    expect(config).toMatchObject({ entryType: 'keil-project', target: 'Default' })
    expect(() => resolveProjectBuildEntry(root, config!)).toThrow('必须位于当前工程内')
  })

  it('拒绝覆盖无效和高版本工程配置', () => {
    expect(readProjectDetails(root)).toEqual({})
    for (const source of ['{', JSON.stringify({ ...VALID, buildConfigs: [] }), JSON.stringify({ ...VALID, schemaVersion: 2, declaration })]) {
      writeFileSync(file, source)
      expect(() => saveProjectDetails(root, { declaration })).toThrow()
      expect(readProjectDetails(root)).toEqual({})
      expect(readFileSync(file, 'utf8')).toBe(source)
    }
  })

  it('拒绝目录和指向目录的重解析入口', () => {
    mkdirSync(file)
    expect(() => saveProjectDetails(root, { hardware })).toThrow()
    rmSync(file, { recursive: true })
    const outside = join(fixture, 'outside-directory')
    mkdirSync(outside)
    symlinkSync(outside, file, process.platform === 'win32' ? 'junction' : 'dir')
    expect(readProjectDetails(root)).toEqual({})
    expect(() => saveProjectDetails(root, { hardware })).toThrow()
  })

  it('拒绝带外部硬链接的配置，并保持外部文件不变', () => {
    const outside = join(fixture, 'outside.json')
    const source = JSON.stringify({ ...VALID, hardware })
    writeFileSync(outside, source)
    linkSync(outside, file)
    expect(readProjectDetails(root)).toEqual({})
    expect(() => saveProjectDetails(root, { declaration })).toThrow()
    expect(readFileSync(outside, 'utf8')).toBe(source)
    expect(readFileSync(file, 'utf8')).toBe(source)
  })
})
