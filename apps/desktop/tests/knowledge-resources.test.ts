import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { packagedKnowledgeEnvironment, knowledgeEnabledForSession } from '../src/knowledge-resources.js'

/**
 * 打包后知识资源默认环境（任务 4）：Main 从安装目录清单读布局并注入 Host。
 *
 * 只覆盖装配：清单缺失/无效/越界时不注入，显式环境变量优先；运行时与执行器
 * 由 `scripts/knowledge-resources.ts verify` 和安装产物核验覆盖。
 */
const roots: string[] = []

function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'kb-desktop-resources-'))
  roots.push(root)
  return root
}

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function write(root: string, relative: string, text: string): void {
  const path = join(root, ...relative.split('/'))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}

interface Packaged {
  readonly resourcesPath: string
  readonly root: string
}

function packaged(manifest: Record<string, unknown> | undefined = undefined): Packaged {
  const resourcesPath = temp()
  const root = join(resourcesPath, 'knowledge')
  write(root, 'engine/knowledge/local_query/kb_local_query.py', 'pass\n')
  write(root, 'runtime/python.exe', 'fake')
  mkdirSync(join(root, 'skills'), { recursive: true })
  write(root, 'manifest.json', JSON.stringify(manifest ?? {
    format: 'mcu-desktop-knowledge-resources/0.1',
    id: 'mcu-kb-managed-runtime',
    version: '1',
    entry: { path: 'engine/knowledge/local_query/kb_local_query.py' },
    python: { path: 'runtime/python.exe' },
    skills: { root: 'skills' },
  }))
  return { resourcesPath, root }
}

describe('打包知识资源默认环境', () => {
  it('清单声明布局时注入入口、解释器、Skill 根与清单路径', () => {
    const { resourcesPath } = packaged()
    const { env, problem } = packagedKnowledgeEnvironment(resourcesPath, {})
    expect(problem).toBeUndefined()
    expect(env).toEqual({
      MCU_KNOWLEDGE_ENTRY: join(resourcesPath, 'knowledge', 'engine', 'knowledge', 'local_query', 'kb_local_query.py'),
      MCU_KNOWLEDGE_PYTHON: join(resourcesPath, 'knowledge', 'runtime', 'python.exe'),
      MCU_KNOWLEDGE_SKILLS: join(resourcesPath, 'knowledge', 'skills'),
      MCU_KNOWLEDGE_MANIFEST: join(resourcesPath, 'knowledge', 'manifest.json'),
    })
    for (const value of Object.values(env)) expect(value.startsWith(resolve(resourcesPath))).toBe(true)
  })

  it('显式环境变量优先，缺省值只补空位', () => {
    const { resourcesPath } = packaged()
    const explicit = join(resourcesPath, 'knowledge', 'runtime', 'python.exe')
    const { env } = packagedKnowledgeEnvironment(resourcesPath, {
      MCU_KNOWLEDGE_ENTRY: '/custom/kb_local_query.py',
      MCU_KNOWLEDGE_PYTHON: explicit,
      MCU_KNOWLEDGE_SKILLS: '  ',
    })
    expect(env['MCU_KNOWLEDGE_ENTRY']).toBeUndefined()
    expect(env['MCU_KNOWLEDGE_PYTHON']).toBeUndefined()
    expect(env['MCU_KNOWLEDGE_SKILLS']).toBe(join(resourcesPath, 'knowledge', 'skills'))
    expect(env['MCU_KNOWLEDGE_MANIFEST']).toBe(join(resourcesPath, 'knowledge', 'manifest.json'))
  })

  it('缺清单、格式不符或指向安装目录外时不注入并说明原因', () => {
    const missing = packagedKnowledgeEnvironment(temp(), {})
    expect(missing.env).toEqual({})
    expect(missing.problem).toMatch(/missing/u)

    const wrongFormat = packagedKnowledgeEnvironment(packaged({ format: 'other' }).resourcesPath, {})
    expect(wrongFormat.env).toEqual({})
    expect(wrongFormat.problem).toMatch(/format/u)

    const escaping = packagedKnowledgeEnvironment(packaged({
      format: 'mcu-desktop-knowledge-resources/0.1',
      entry: { path: '../../../windows/system32/cmd.exe' },
      python: { path: 'runtime/python.exe' },
      skills: { root: 'skills' },
    }).resourcesPath, {})
    expect(escaping.env).toEqual({})
    expect(escaping.problem).toMatch(/escapes the install directory/u)
  })

  it('清单路径无法核验时不注入并返回诊断', () => {
    const fixture = packaged({
      format: 'mcu-desktop-knowledge-resources/0.1',
      entry: { path: 'blocker/entry.py' },
      python: { path: 'runtime/python.exe' },
      skills: { root: 'skills' },
    })
    write(fixture.root, 'blocker', 'file, not a directory')
    const result = packagedKnowledgeEnvironment(fixture.resourcesPath, {})
    expect(result.env).toEqual({})
    expect(result.problem).toMatch(/cannot be verified/u)
  })

  it('清单指向不存在的入口或 Skill 根时不注入', () => {
    const missingPythonFixture = packaged()
    rmSync(join(missingPythonFixture.root, 'runtime', 'python.exe'))
    const missingPython = packagedKnowledgeEnvironment(missingPythonFixture.resourcesPath, {})
    expect(missingPython.env).toEqual({})
    expect(missingPython.problem).toMatch(/python is missing/u)

    const missingSkillsFixture = packaged()
    rmSync(join(missingSkillsFixture.root, 'skills'), { recursive: true, force: true })
    const missingSkills = packagedKnowledgeEnvironment(missingSkillsFixture.resourcesPath, {})
    expect(missingSkills.env).toEqual({})
    expect(missingSkills.problem).toMatch(/skills root is missing/u)
  })
})

describe('知识能力启用判定', () => {
  it('随包资源可用时默认启用，显式 0 关闭，显式 1 即使无资源也启用', () => {
    const { resourcesPath } = packaged()
    const available = packagedKnowledgeEnvironment(resourcesPath, {})
    expect(knowledgeEnabledForSession({}, available)).toBe(true)
    expect(knowledgeEnabledForSession({ MCU_KNOWLEDGE: '0' }, available)).toBe(false)
    expect(knowledgeEnabledForSession({ MCU_KNOWLEDGE: '1' }, { env: {} })).toBe(true)
    expect(knowledgeEnabledForSession({}, { env: {} })).toBe(false)
  })
})
