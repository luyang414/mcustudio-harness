import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

describe('conversation project creation', () => {
  it('resolves the built-in Puya template with an empty knowledge library', async () => {
    const workspace = fixture.temp()
    const preferences = fixture.temp()
    const part = 'PY32F072R1BT7-E'
    const service = await fixture.open(workspace, [
      { toolCalls: [{ id: 'template-parts', name: 'mcu_project', arguments: { action: 'resolve', templateId: 'puya' } }] },
      { toolCalls: [{ id: 'unsupported-template-part', name: 'mcu_project', arguments: { action: 'resolve', templateId: 'puya', part: 'DEMO-1' } }] },
      { toolCalls: [{ id: 'resolve-template', name: 'mcu_project', arguments: { action: 'resolve', templateId: 'puya', part } }] },
      { toolCalls: [{ id: 'read-template-skill', name: 'read_skill', arguments: { name: 'mcu-project-puya' } }] },
      { toolCalls: [{ id: 'plan-template', name: 'mcu_project', arguments: { action: 'plan', templateId: 'puya', part, library: 'HAL', toolchain: 'Makefile' } }] },
      { text: '请提供 SDK 目录。' },
    ], { env: { MCU_PREFERENCE_DIR: preferences, MCU_STATE_ROOT: join(preferences, 'state') } })
    await service.start()
    await service.prompt('使用普冉模板新建 PY32F072R1BT7-E HAL 工程')
    const result = (id: string) => service.snapshot().coding?.toolCalls.find(call => call.id === id)?.result
    expect(JSON.parse(result('template-parts')!)).toMatchObject({ status: 'needs_input', missing: ['part'], candidates: expect.arrayContaining([part]) })
    expect(JSON.parse(result('unsupported-template-part')!)).toMatchObject({ status: 'unsupported_part', templateId: 'puya' })
    expect(JSON.parse(result('resolve-template')!)).toMatchObject({ status: 'ready', templateId: 'puya', series: 'PY32F072E', package: 'LQFP64', sdkVersion: '1.1.2' })
    expect(result('read-template-skill')).toContain('普冉建工程')
    expect(JSON.parse(result('plan-template')!)).toMatchObject({ status: 'needs_input', missing: ['sdkRoot'] })
    expect(readdirSync(workspace)).toEqual([])
    expect(service.knowledgeBinding()?.skills).toEqual([])
  })
})
