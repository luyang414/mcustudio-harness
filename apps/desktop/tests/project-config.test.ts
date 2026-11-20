import { describe, expect, it } from 'vitest'
import { readProjectConfig, ProjectConfigRevisions, parseProjectConfig, projectConfigPath } from '../src/project-config.ts'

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
