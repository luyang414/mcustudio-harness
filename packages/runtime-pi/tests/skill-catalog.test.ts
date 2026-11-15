import { expect, it } from 'vitest'
import { boundedSkillCatalog, searchSkillCatalog } from '../src/skill-catalog.js'

it('大目录不截断单条，优先项目资源，检索仍能找到省略项', () => {
  const project = { name: 'pin-map', description: 'Check GPIO routing', filePath: '/project', disableModelInvocation: false, sourceInfo: { scope: 'project' } }
  const overflow = { ...project, sourceInfo: { scope: 'user' }, name: 'calibrate', description: 'Calibrate oscillator ' + 'x'.repeat(2000) }
  const explicit = { ...project, name: 'hidden', disableModelInvocation: true }
  const catalog = boundedSkillCatalog([overflow, explicit, project], 4096)
  expect(catalog.entries).toEqual([project])
  expect(catalog.text).toContain('Check GPIO routing')
  expect(catalog.text).not.toContain('Calibrate')
  expect(Buffer.byteLength(catalog.text)).toBeLessThanOrEqual(Math.floor(4096 * 0.1) * 2)
  // 05′：预算不足必须明确省略数量与检索/重读途径，不静默丢弃。
  expect(catalog.omittedCount).toBeGreaterThan(0)
  expect(catalog.text).toContain('omitted from this catalog')
  expect(catalog.text).toContain('skill_search')
  expect(catalog.text).toContain('read_skill')
  expect(searchSkillCatalog([overflow, explicit, project], 'oscillator', 12)).toEqual([overflow])
  expect(searchSkillCatalog([overflow, explicit, project], 'hidden', 8)).toEqual([])
})

it('05′ 完整目录不报省略', () => {
  const skill = { name: 'pin-map', description: 'Check GPIO routing', filePath: '/project', disableModelInvocation: false }
  const catalog = boundedSkillCatalog([skill], 1_000_000)
  expect(catalog.omittedCount).toBe(0)
  expect(catalog.text).not.toContain('omitted from this catalog')
})

it('模型窗口很小时省略过长的目录指引，保留通过工具检索的入口', () => {
  const skill = { name: 'pin-map', description: 'Check GPIO routing', filePath: '/project', disableModelInvocation: false }
  const catalog = boundedSkillCatalog([skill], 128)
  expect(catalog.entries).toEqual([])
  expect(Buffer.byteLength(catalog.text)).toBeLessThanOrEqual(24)
  expect(searchSkillCatalog([skill], 'routing', 8)).toEqual([skill])
})
