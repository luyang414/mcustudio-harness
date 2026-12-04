import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prepareProjectKnowledgeAssociation, projectConfigPath, readProjectClockInputs, readProjectClockSnapshot, readProjectDetails, readProjectDetailsSnapshot, readProjectKnowledgePins, saveProjectConfig, saveProjectDetails, saveProjectKnowledgePins } from '../src/project-config.ts'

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

describe('工程资料持久化', () => {
  const hardware = { part: 'PY32F072R1BT7-E', packageName: 'LQFP64' }
  const legacyHardware = {
    part: 'PY32F072R1BT7-E', packageName: 'LQFP64', board: 'Rev. B', note: '板卡丝印', wire: true, target: true,
  }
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

  it('关联时一次创建料号、封装和知识包锁', () => {
    const pin = { skillId: 'kb-mcu-puya-py32f072e', version: '1.0.0', contentFingerprint: `sha256:${'a'.repeat(64)}` }
    prepareProjectKnowledgeAssociation(root, hardware, pin, null).save()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ schemaVersion: 1, hardware, knowledgeSkills: [pin] })
  })

  it('换绑时保留用户字段，并拒绝旧确认覆盖并发写入', () => {
    const prior = { skillId: 'kb-mcu-puya-old', version: '1.0.0', contentFingerprint: `sha256:${'b'.repeat(64)}` }
    const accessory = { ...prior, skillId: 'kb-sensor-example-temp' }
    const pin = { ...prior, skillId: 'kb-mcu-puya-py32f072e' }
    const original = JSON.stringify({ ...VALID, hardware, knowledgeSkills: [prior, accessory] })
      .replace(/}$/, ',"vendorNumber":9007199254740993}')
    writeFileSync(file, original)
    const revision = readProjectDetailsSnapshot(root).detailsRevision!
    const plan = prepareProjectKnowledgeAssociation(root, hardware, pin, revision)
    expect(plan.previous).toEqual([prior, accessory])
    expect(plan.next).toEqual([accessory, pin])
    plan.save()
    const saved = readFileSync(file, 'utf8')
    expect(saved).toContain('9007199254740993')
    expect(JSON.parse(saved)).toMatchObject({ ...VALID, hardware, knowledgeSkills: [accessory, pin] })
    expect(() => plan.save()).toThrow('重新读取')
    expect(readFileSync(file, 'utf8')).toBe(saved)
  })

  it('换绑同步现有 project.chip，保留原始创建回执和 IDE 工程', () => {
    const pin = { skillId: 'kb-mcu-puya-py32f072e', version: '1.0.0', contentFingerprint: `sha256:${'a'.repeat(64)}` }
    const oldHardware = { part: 'PY32F072C1BT7-E', packageName: 'LQFP48' }
    const project = { name: 'Demo', chip: oldHardware.part, toolchain: 'IAR', sdk: { version: '1.1.2' } }
    const projectCreation = { part: oldHardware.part, package: oldHardware.packageName, planHash: 'original-plan' }
    const ide = join(root, 'demo.ewp')
    const ideProject = '<project><configuration><name>Debug</name></configuration></project>'
    writeFileSync(ide, ideProject)
    writeFileSync(file, JSON.stringify({ schemaVersion: 1, hardware: oldHardware, project, projectCreation, knowledgeSkills: [pin] }))

    const associate = () => prepareProjectKnowledgeAssociation(root, hardware, pin, readProjectDetailsSnapshot(root).detailsRevision!).save()
    associate()
    const saved = readFileSync(file, 'utf8')
    expect(JSON.parse(saved)).toEqual({
      schemaVersion: 1, hardware, project: { ...project, chip: hardware.part }, projectCreation, knowledgeSkills: [pin],
    })
    expect(readFileSync(ide, 'utf8')).toBe(ideProject)

    // A repeated confirmation also repairs files partially updated by older versions.
    writeFileSync(file, JSON.stringify({ ...JSON.parse(saved), project }))
    associate()
    expect(JSON.parse(readFileSync(file, 'utf8')).project.chip).toBe(hardware.part)
  })

  it('按工程保存并重读料号与封装', () => {
    writeFileSync(file, JSON.stringify(VALID))
    const other = join(fixture, 'other')
    mkdirSync(other)
    writeFileSync(projectConfigPath(other), JSON.stringify(VALID))

    expect(readProjectDetails(root)).toEqual({})
    expect(saveProjectDetails(root, { hardware: { ...hardware, part: ' PY32F072R1BT7-E ' } })).toEqual({ hardware })
    expect(readProjectDetails(root)).toEqual({ hardware })
    expect(readProjectDetails(other)).toEqual({})
    expect(saveProjectDetails(root, { hardware: { part: '', packageName: '' } })).toEqual({ hardware: { part: '', packageName: '' } })
  })

  it('拒绝同一版本打开的第二个表单覆盖第一个表单', () => {
    const source = JSON.stringify(VALID)
    writeFileSync(file, source)
    const revision = `sha256:${createHash('sha256').update(source).digest('hex')}`
    const changedHardware = { part: 'PY32F072C1BT7-E', packageName: 'LQFP48' }

    saveProjectDetails(root, { hardware }, revision)
    expect(() => saveProjectDetails(root, { hardware: changedHardware }, revision)).toThrow('重新读取')
    expect(readProjectDetails(root)).toEqual({ hardware })
  })

  it('把工程信息合并到新建工程的配置结构，保留 SDK 其他字段和创建回执', () => {
    writeFileSync(join(root, 'demo.ewp'), '<project/>')
    const config = { ...VALID, hardware, project: { name: 'Demo', toolchain: 'MDK-ARM',
      sdk: { version: '1.1.2', source: 'vendor' }, library: 'HAL', memory: { flashBytes: 131072 } },
    knowledgeSkills: [], projectCreation: { toolchain: 'MDK-ARM' } }
    writeFileSync(file, JSON.stringify(config).replace('131072', '9007199254740993'))
    const revision = readProjectDetailsSnapshot(root).detailsRevision
    const patch = { project: { toolchain: 'IAR', library: 'LL', sdkVersion: ' 1.1.4 ', driverCopy: 'all' } }
    const saved = saveProjectDetails(root, patch, revision)
    expect(saved.metadata).toEqual({ displayName: 'Demo', toolchain: 'IAR', library: 'LL', sdkVersion: '1.1.4', driverCopy: 'all' })
    expect(readProjectDetailsSnapshot(root)).toEqual({ metadata: saved.metadata, details: { hardware }, detailsRevision: saved.detailsRevision })
    const text = readFileSync(file, 'utf8')
    expect(text).toContain('9007199254740993')
    expect(JSON.parse(text)).toMatchObject({ hardware, knowledgeSkills: [], projectCreation: config.projectCreation,
      project: { toolchain: 'IAR', library: 'LL', libraryCopy: 'all', sdk: { version: '1.1.4', source: 'vendor' } } })
    expect(() => saveProjectDetails(root, { project: { library: 'HAL' } }, revision)).toThrow('重新读取')
  })

  it('已有工程可补齐资料，工具链必须有对应的工程文件', () => {
    expect(() => saveProjectDetails(root, { project: { toolchain: 'MDK-ARM' } }, null)).toThrow('工程文件')
    expect(() => saveProjectDetails(root, { project: { library: 'custom' } }, null)).toThrow('工程信息')
    saveProjectDetails(root, { project: { library: 'STD' } }, null)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ schemaVersion: 1, project: { library: 'STD' } })
  })

  it('拒绝在打开空表单后覆盖外部创建的资料', () => {
    const source = JSON.stringify({ ...VALID, hardware })
    writeFileSync(file, source)

    expect(() => saveProjectDetails(root, { hardware }, null)).toThrow('重新读取')
    expect(readFileSync(file, 'utf8')).toBe(source)
  })

  it('外部编辑配置的其他字段后也会拒绝旧表单', () => {
    writeFileSync(file, JSON.stringify(VALID))
    const { detailsRevision } = readProjectDetailsSnapshot(root)
    const updated = JSON.stringify({ ...VALID, displayName: 'external change' })
    writeFileSync(file, updated)

    expect(() => saveProjectDetails(root, { hardware }, detailsRevision)).toThrow('重新读取')
    expect(readFileSync(file, 'utf8')).toBe(updated)
  })

  it('返回同一份工程资料的内容版本，保存后可用新版本继续编辑', () => {
    expect(readProjectDetailsSnapshot(root)).toEqual({ details: {}, detailsRevision: null })
    const first = saveProjectDetails(root, { hardware }, null)
    const snapshot = readProjectDetailsSnapshot(root)
    expect(snapshot.details).toEqual({ hardware })
    expect(first.detailsRevision).toBe(`sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`)
    expect(snapshot.detailsRevision).toBe(first.detailsRevision)
    expect(saveProjectDetails(root, { hardware }, first.detailsRevision)).toEqual(first)
    const second = saveProjectDetails(root, { hardware: { part: 'PY32F072C1BT7-E', packageName: 'LQFP48' } }, first.detailsRevision)
    expect(second.detailsRevision).not.toBe(first.detailsRevision)
  })

  it('保留未知数据、旧声明节，写入不丢失大整数精度', () => {
    const buildConfigs = [{ ...VALID.buildConfigs[0], future: { flags: ['-O2'] } }]
    const original = { ...VALID, buildConfigs, vendor: { profile: '\\lab', enabled: true } }
    const source = JSON.stringify(original).replace('"enabled":true', '"enabled":true,"large":9007199254740993')
    writeFileSync(file, source)

    saveProjectDetails(root, { hardware })
    const saved = readFileSync(file, 'utf8')
    expect(JSON.parse(saved)).toMatchObject({ ...original, hardware })
    expect(saved).toContain('9007199254740993')
    saveProjectDetails(root, { hardware })
    expect(readFileSync(file, 'utf8')).toBe(saved)
  })

  it('旧版六字段硬件目标可读，下一次保存收敛为两字段并保留旧声明', () => {
    writeFileSync(file, JSON.stringify({ ...VALID, hardware: legacyHardware, declaration }))
    expect(readProjectDetails(root)).toEqual({ hardware })
    expect(saveProjectDetails(root, { hardware })).toEqual({ hardware })
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    expect(saved['hardware']).toEqual(hardware)
    expect(saved['declaration']).toEqual(declaration)
  })

  it('只接受单个硬件节和两个有界字段', () => {
    const source = JSON.stringify(VALID)
    writeFileSync(file, source)
    const invalid = [
      null, [], {}, { hardware, declaration }, { hardware, root: fixture }, { hardware: [] },
      { hardware: { part: 'PY32' } }, { hardware: { ...hardware, pin: 'PA2' } },
      { hardware: { ...hardware, part: 1 } }, { hardware: { ...hardware, part: ' '.repeat(2048) } },
      { hardware: { ...hardware, packageName: 'LQFP64\u0000' } },
      { declaration }, { declaration: { ...declaration, sdk: 'text\u0000' } },
    ]
    for (const input of invalid) expect(() => saveProjectDetails(root, input)).toThrow()
    expect(readFileSync(file, 'utf8')).toBe(source)
  })

  it('忽略无效的旧硬件节，并保留其他字段', () => {
    const malformed = { ...legacyHardware, wire: 1 }
    writeFileSync(file, JSON.stringify({ ...VALID, hardware: malformed, declaration }))
    expect(readProjectDetails(root)).toEqual({})
    expect(saveProjectDetails(root, { hardware })).toEqual({ hardware })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ hardware, declaration })
  })

  it('按需新建资料文件', () => {
    expect(readProjectDetails(root)).toEqual({})
    expect(saveProjectDetails(root, { hardware })).toEqual({ hardware })
    expect(readProjectDetails(root)).toEqual({ hardware })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ schemaVersion: 1, hardware })
  })

  it('writes a complete merged descriptor', () => {
    const descriptor = {
      schemaVersion: 1,
      hardware,
      project: { name: 'demo', library: 'HAL', origin: 'configurator' },
      clock: {
        format: 'mcu-clock-config/1',
        part: hardware.part,
        packageName: hardware.packageName,
        values: { HSI_SRC: 24_000_000, SYSCLK_SEL: 'HSISYS', AHB_DIV: 'div4', APB_DIV: 'div1' },
      },
      knowledgeSkills: [],
    }
    saveProjectConfig(root, descriptor)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(descriptor)
  })

  it('binds a full config write to the previewed base hash', () => {
    const descriptor = {
      schemaVersion: 1,
      hardware,
      project: { name: 'demo', library: 'HAL', origin: 'configurator' },
      knowledgeSkills: [],
    }
    saveProjectConfig(root, descriptor)
    const base = `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`
    expect(saveProjectConfig(root, descriptor, { expectedSha256: base })).toEqual(descriptor)
    const changed = { ...descriptor, displayName: 'changed elsewhere' }
    writeFileSync(file, JSON.stringify(changed))
    expect(() => saveProjectConfig(root, descriptor, { expectedSha256: base })).toThrow(/预览过期/u)
    expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(changed))
    expect(() => saveProjectConfig(root, descriptor, { expectedSha256: null })).toThrow(/预览过期/u)
  })

  it('读取顶层 clock 的 mcu-clock-config/1 工程时钟输入并保留其他字段', () => {
    const clock = {
      format: 'mcu-clock-config/1',
      part: 'PY32F072R1BT7-E',
      packageName: 'LQFP64',
      values: { HSI_SRC: 24_000_000, SYSCLK_SEL: 'HSISYS', AHB_DIV: 'div4', APB_DIV: 'div1' },
    }
    writeFileSync(file, JSON.stringify({ ...VALID, hardware, clock }))
    expect(readProjectClockInputs(root, 'PY32F072R1BT7-E', 'LQFP64')).toEqual(clock)
    saveProjectDetails(root, { hardware: { ...hardware, part: 'PY32F072R1BT7-E' } })
    expect(readProjectClockInputs(root, 'PY32F072R1BT7-E', 'LQFP64')).toEqual(clock)
  })

  it('时钟输入必须声明匹配的料号和封装', () => {
    writeFileSync(file, JSON.stringify({
      ...VALID,
      hardware,
      clock: { format: 'mcu-clock-config/1', part: 'PY32F072C1BT7-E', packageName: 'LQFP48', values: { HSI_SRC: 8_000_000 } },
    }))
    expect(readProjectClockInputs(root, 'PY32F072R1BT7-E', 'LQFP64')).toBeUndefined()
    writeFileSync(file, JSON.stringify({
      ...VALID,
      hardware: { part: 'PY32F072C1BT7-E', packageName: 'LQFP48' },
      clock: { format: 'mcu-clock-config/1', part: 'PY32F072C1BT7-E', packageName: 'LQFP48', values: { HSI_SRC: 8_000_000 } },
    }))
    expect(readProjectClockInputs(root, 'PY32F072R1BT7-E', 'LQFP64')).toBeUndefined()
  })

  it('缺省或非法时钟格式返回缺失，不填默认值', () => {
    writeFileSync(file, JSON.stringify({ ...VALID, hardware }))
    expect(readProjectClockInputs(root, 'PY32F072R1BT7-E', 'LQFP64')).toBeUndefined()
    const invalid = [
      { clock: 'clock=8MHz' },
      { clock: { pclkHz: 8_000_000 } },
      { clock: { format: 'mcu-clock-config/1', part: 'PY32F072R1BT7-E', packageName: 'LQFP64', values: [] } },
      { clock: { format: 'mcu-clock-config/1', part: 'PY32F072R1BT7-E', packageName: 'LQFP64', values: { HSI_SRC: {} } } },
    ]
    for (const row of invalid) {
      writeFileSync(file, JSON.stringify({ ...VALID, hardware, ...row }))
      expect(readProjectClockInputs(root, 'PY32F072R1BT7-E', 'LQFP64')).toBeUndefined()
    }
  })

  it('reports a stable clock revision for stale-view checks', () => {
    const readClock = () => readProjectClockSnapshot(root, hardware.part, hardware.packageName)
    writeFileSync(file, JSON.stringify({ ...VALID, hardware }))
    expect(readClock()).toEqual({ inputs: undefined, revision: null })
    const clock = { format: 'mcu-clock-config/1', part: 'PY32F072R1BT7-E', packageName: 'LQFP64', values: { HSI_SRC: 24_000_000 } }
    writeFileSync(file, JSON.stringify({ ...VALID, hardware, clock }))
    const first = readClock()
    expect(first.inputs).toEqual(clock)
    expect(first.revision).toMatch(/^sha256:[a-f0-9]{64}$/u)
    expect(readClock()).toEqual(first)
    const updated = { ...clock, values: { HSI_SRC: 16_000_000 } }
    writeFileSync(file, JSON.stringify({ ...VALID, hardware, clock: updated }))
    const second = readClock()
    expect(second.inputs).toEqual(updated)
    expect(second.revision).not.toBe(first.revision)
    saveProjectDetails(root, { hardware: { part: 'PY32F072C1BT7-E', packageName: 'LQFP48' } })
    const afterTargetChange = readClock()
    expect(afterTargetChange.inputs).toBeUndefined()
    expect(afterTargetChange.revision).not.toBe(second.revision)
  })

  it('保存工程知识锁并保留其他字段', () => {
    writeFileSync(file, JSON.stringify(VALID))
    const pin = {
      skillId: 'kb-mcu-demo-demo',
      version: '0.1.0',
      contentFingerprint: 'sha256:' + 'a'.repeat(64),
    }
    expect(readProjectKnowledgePins(root)).toEqual([])
    expect(saveProjectKnowledgePins(root, [pin])).toEqual([pin])
    expect(readProjectKnowledgePins(root)).toEqual([pin])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ ...VALID, knowledgeSkills: [pin] })
    saveProjectDetails(root, { hardware })
    expect(readProjectKnowledgePins(root)).toEqual([pin])
  })

  it('拒绝非法或重复的知识锁', () => {
    writeFileSync(file, JSON.stringify(VALID))
    const pin = {
      skillId: 'kb-mcu-demo-demo',
      version: '0.1.0',
      contentFingerprint: 'sha256:' + 'a'.repeat(64),
    }
    const invalid = [
      {},
      [pin, pin],
      [{ ...pin, skillId: 'bad' }],
      [{ ...pin, version: '..' }],
      [{ ...pin, contentFingerprint: 'sha256:abc' }],
      [{ ...pin, extra: true }],
    ]
    for (const value of invalid) expect(() => saveProjectKnowledgePins(root, value as never)).toThrow()
    expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(VALID))
  })

  it('rejects a stale knowledge mutation after the saved pins change', () => {
    const pin = { skillId: 'kb-mcu-demo-test', version: '1.0.0', contentFingerprint: `sha256:${'a'.repeat(64)}` }
    writeFileSync(file, JSON.stringify({ ...VALID, knowledgeSkills: [pin] }))
    expect(() => saveProjectKnowledgePins(root, [], [])).toThrow(/变更/u)
    expect(readProjectKnowledgePins(root)).toEqual([pin])
  })

  it('拒绝覆盖非法 JSON 与不支持的 schemaVersion', () => {
    expect(readProjectDetails(root)).toEqual({})
    for (const source of ['{', JSON.stringify({ ...VALID, schemaVersion: 2 })]) {
      writeFileSync(file, source)
      expect(() => saveProjectDetails(root, { hardware })).toThrow()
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
    expect(() => saveProjectDetails(root, { hardware })).toThrow()
    expect(readFileSync(outside, 'utf8')).toBe(source)
    expect(readFileSync(file, 'utf8')).toBe(source)
  })
})
