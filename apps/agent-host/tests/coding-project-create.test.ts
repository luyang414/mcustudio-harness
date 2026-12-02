import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'
import { installStudioResources } from './fixtures/studio-resources.ts'

const fixture = codingFixture()

describe('conversation project creation', () => {
  it('resolves an installed template and its package SDK without a session SDK path', async () => {
    const workspace = fixture.temp()
    const preferences = fixture.temp()
    const { reviewFile } = installStudioResources(preferences)
    const part = 'PY32F072R1BT7-E'
    const service = await fixture.open(workspace, [
      { toolCalls: [{ id: 'missing-template', name: 'mcu_project', arguments: { action: 'resolve', templateId: 'missing' } }] },
      { toolCalls: [{ id: 'template-parts', name: 'mcu_project', arguments: { action: 'resolve', templateId: 'puya' } }] },
      { toolCalls: [{ id: 'unsupported-template-part', name: 'mcu_project', arguments: { action: 'resolve', templateId: 'puya', part: 'DEMO-1' } }] },
      { toolCalls: [{ id: 'resolve-template', name: 'mcu_project', arguments: { action: 'resolve', templateId: 'puya', part } }] },
      { toolCalls: [{ id: 'read-template-skill', name: 'read_skill', arguments: { name: 'mcu-project-puya' } }] },
      { toolCalls: [{ id: 'plan-template', name: 'mcu_project', arguments: { action: 'plan', templateId: 'puya', part } }] },
      { text: '请选择库和工具链。' },
    ], { env: {
      MCU_PREFERENCE_DIR: preferences,
      MCU_STATE_ROOT: join(preferences, 'state'),
      MCU_KNOWLEDGE_REVIEWS: reviewFile,
    } })
    await service.start()
    await service.prompt('使用普冉模板新建 PY32F072R1BT7-E HAL 工程')
    const result = (id: string) => service.snapshot().coding?.toolCalls.find(call => call.id === id)?.result
    expect(result('missing-template')).toContain('工程模板不可用')
    expect(JSON.parse(result('template-parts')!)).toMatchObject({ status: 'needs_input', missing: ['part'], candidates: expect.arrayContaining([part]) })
    expect(JSON.parse(result('unsupported-template-part')!)).toMatchObject({ status: 'unsupported_part', templateId: 'puya' })
    expect(JSON.parse(result('resolve-template')!)).toMatchObject({
      status: 'ready', templateId: 'puya', series: 'PY32F072E', package: 'LQFP64', sdkVersion: '1.1.2',
    })
    expect(result('read-template-skill')).toContain('普冉建工程')
    expect(JSON.parse(result('plan-template')!)).toMatchObject({ status: 'needs_input', missing: expect.arrayContaining(['library', 'toolchain']) })
    expect(readdirSync(workspace)).toEqual([])
    expect(service.knowledgeBinding()?.skills).toEqual([])
  })

  it('loads only the selected series profile from the installed knowledge pack', async () => {
    const workspace = fixture.temp()
    const preferences = fixture.temp()
    const { reviewFile } = installStudioResources(preferences, true)
    const service = await fixture.open(workspace, [
      { toolCalls: [{ id: 'resolve-split-template', name: 'mcu_project', arguments: {
        action: 'resolve', templateId: 'puya', part: 'PY32F072R1BT7-E',
      } }] },
      { text: '工程参数已找到。' },
    ], { env: {
      MCU_PREFERENCE_DIR: preferences,
      MCU_STATE_ROOT: join(preferences, 'state'),
      MCU_KNOWLEDGE_REVIEWS: reviewFile,
    } })
    await service.start()
    await service.prompt('查找普冉模板和 PY32F072E 工程参数')
    const result = service.snapshot().coding?.toolCalls.find(call => call.id === 'resolve-split-template')?.result
    expect(JSON.parse(result!)).toMatchObject({
      status: 'ready', templateVersion: '0.2.0', series: 'PY32F072E', package: 'LQFP64', sdkVersion: '1.1.2',
    })
    expect(readdirSync(workspace)).toEqual([])
  })

  it('rejects an installed template without a matching review record', async () => {
    const workspace = fixture.temp()
    const preferences = fixture.temp()
    const { reviewFile } = installStudioResources(preferences)
    writeFileSync(reviewFile, JSON.stringify({ format: 'mcu-desktop-knowledge-reviews/0.1', reviews: [] }), 'utf8')
    const service = await fixture.open(workspace, [
      { toolCalls: [{ id: 'unreviewed-resolve', name: 'mcu_project', arguments: { action: 'resolve', templateId: 'puya', part: 'PY32F072R1BT7-E' } }] },
      { text: '模板不可用。' },
    ], { env: {
      MCU_PREFERENCE_DIR: preferences,
      MCU_STATE_ROOT: join(preferences, 'state'),
      MCU_KNOWLEDGE_REVIEWS: reviewFile,
    } })
    await service.start()
    await service.prompt('使用普冉模板新建工程')
    const result = service.snapshot().coding?.toolCalls.find(call => call.id === 'unreviewed-resolve')?.result
    expect(result).toContain('审阅')
  })

  it('serves the project template Skill from the managed template store', async () => {
    const workspace = fixture.temp()
    const preferences = fixture.temp()
    const requests: unknown[] = []
    const { reviewFile, template } = installStudioResources(preferences)
    writeFileSync(join(workspace, 'mcustudio.json'), JSON.stringify({
      schemaVersion: 1,
      hardware: { part: 'PY32F072R1BT7-E', packageName: 'LQFP64' },
      projectTemplate: { id: template.templateId, version: template.version, contentFingerprint: template.contentFingerprint },
      knowledgeSkills: [],
    }, null, 2))
    const service = await fixture.open(workspace, [
      { toolCalls: [{ id: 'read-project-skill', name: 'read_skill', arguments: { name: 'mcu-project-puya' } }] },
      { toolCalls: [{ id: 'read-undeclared-skill-path', name: 'read_skill', arguments: { name: 'mcu-project-puya', path: 'project-generate.mjs' } }] },
      { text: '继续。' },
    ], { requests, env: {
      MCU_PREFERENCE_DIR: preferences,
      MCU_STATE_ROOT: join(preferences, 'state'),
      MCU_KNOWLEDGE_REVIEWS: reviewFile,
    } })
    await service.start()
    await service.prompt('继续开发')
    expect(JSON.stringify(requests[0])).toContain(`Pinned project template Skill: ${template.skillName}@${template.version}.`)
    const result = service.snapshot().coding?.toolCalls.find(call => call.id === 'read-project-skill')?.result
    expect(result).toContain('普冉建工程')
    const undeclared = service.snapshot().coding?.toolCalls.find(call => call.id === 'read-undeclared-skill-path')?.result
    expect(undeclared).toContain('not declared')
  })
})
