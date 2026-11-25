import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { boundedSkillCatalog, searchSkillCatalog } from '../src/skill-catalog.js'
import { loadSkillIndex } from '../src/skills.js'

const bundledRoot = resolve(import.meta.dirname, '../../../apps/agent-host/resources/embeddedskills')
const bundledSkills = loadSkillIndex({ cwd: bundledRoot, agentDir: bundledRoot, skillPaths: [bundledRoot] }).skills
const candidates = (query: string) => searchSkillCatalog(bundledSkills, query, 8).map(skill => skill.name)

it('内置目录的泛编译与多阶段原话能召回 workflow', () => {
  expect(bundledSkills).toHaveLength(23)
  expect(candidates('编译这个工程')).toContain('workflow')
  expect(candidates('烧进去然后断在 main')).toContain('workflow')
})

it('明确入口、串口与调试请求保持对应 Skill，普通请求不误触嵌入式 Skill', () => {
  expect(candidates('IAR')).toContain('iar')
  expect(candidates('Makefile')).toContain('makefile')
  // 裸主题词由所属 Skill 优先，不被同样提到串口的上游/后端 Skill 按字母序抢走。
  expect(candidates('串口')[0]).toBe('serial')
  expect(candidates('UART 收不到数据')[0]).toBe('serial')
  expect(candidates('串行通信异常')[0]).toBe('serial')
  // 词边界与语境限制：ASCII 子串和“串行执行”不应引入串口误触。
  expect(candidates('quartz crystal')).toEqual([])
  expect(candidates('quarter')).toEqual([])
  expect(candidates('串行执行')[0]).not.toBe('serial')
  expect(candidates('固件调试')).toContain('workflow')
  expect(candidates('解释这段普通 JavaScript')).toEqual([])
  // 只读串口日志请求应落在 serial；不能被会下发命令的 Skill 抢到首位。
  expect(candidates('只看看串口日志，先别发命令')[0]).toBe('serial')
  // 显式工具链名称优先于只命中泛化动词的描述。
  expect(candidates('用 Makefile 编译')[0]).toBe('makefile')
  expect(candidates('编译 Keil 工程')[0]).toBe('keil')
  expect(candidates('这个 IAR 工程能不能编过去')[0]).toBe('iar')
})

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

it('keywords 只用于检索，不进入模型可见目录', () => {
  const skill = { name: 'serial', description: 'Embedded serial debugging tool', filePath: '/none', disableModelInvocation: false, keywords: ['串口', 'COM 口'] }
  const catalog = boundedSkillCatalog([skill], 1_000_000)
  expect(catalog.text).toContain('Embedded serial debugging tool')
  expect(catalog.text).not.toContain('串口')
  expect(searchSkillCatalog([skill], '串口', 8)).toEqual([skill])
})

it('模型窗口很小时省略过长的目录指引，保留通过工具检索的入口', () => {
  const skill = { name: 'pin-map', description: 'Check GPIO routing', filePath: '/project', disableModelInvocation: false }
  const catalog = boundedSkillCatalog([skill], 128)
  expect(catalog.entries).toEqual([])
  expect(Buffer.byteLength(catalog.text)).toBeLessThanOrEqual(24)
  expect(searchSkillCatalog([skill], 'routing', 8)).toEqual([skill])
})
