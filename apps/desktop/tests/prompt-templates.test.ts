import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { deletePromptTemplate, installStarterPromptTemplates, listPromptTemplates, savePromptTemplate } from '../src/prompt-templates.js'

it('保存、解析并删除全局与项目提示词模板', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-prompt-templates-'))
  const agentDir = join(root, 'agent')
  try {
    const saved = savePromptTemplate('project', root, {
      name: 'review', description: '审查改动', argumentHint: '[focus]', body: '请审查 ${1:-全部改动}。',
    }, agentDir)
    expect(saved.templates).toHaveLength(1)
    expect(saved.templates[0]).toMatchObject({ name: 'review', description: '审查改动', argumentHint: '[focus]', body: '请审查 ${1:-全部改动}。', scope: 'project' })
    expect(readFileSync(join(root, '.pi', 'prompts', 'review.md'), 'utf8')).toContain('description: 审查改动')

    savePromptTemplate('global', root, { name: 'explain', description: '解释代码', body: '解释 $1。' }, agentDir)
    expect(listPromptTemplates(root, agentDir).templates.map(template => `${template.scope}:${template.name}`)).toEqual(['global:explain', 'project:review'])

    expect(deletePromptTemplate('project', root, 'review', agentDir).templates.map(template => template.name)).toEqual(['explain'])
    expect(() => savePromptTemplate('project', root, { name: '../escape', body: 'x' }, agentDir)).toThrow()
    expect(() => deletePromptTemplate('project', root, '../escape', agentDir)).toThrow()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('导入 ThinkRail 起始模板时生成五个可解析文件', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-prompt-starters-'))
  try {
    const status = installStarterPromptTemplates('global', root, join(root, 'agent'))
    expect(status.templates.map(template => template.name).sort()).toEqual(['commit', 'explain', 'rename', 'review', 'tests'])
    expect(status.templates.find(template => template.name === 'commit')?.argumentHint).toBe('[scope]')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
