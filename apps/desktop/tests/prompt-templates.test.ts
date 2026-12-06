import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { deletePromptTemplate, handlePromptTemplateRequest, installStarterPromptTemplates, listPromptTemplates, savePromptTemplate } from '../src/prompt-templates.js'

it.each(['project', 'global'] as const)('preserves an externally edited %s template and its grant', scope => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-prompt-revision-'))
  const workspace = { root: join(root, 'project'), workspaceId: 'project' }
  const options = { agentDir: join(root, 'agent'), preferenceRoot: join(root, 'private') }
  const request = (input: object) => handlePromptTemplateRequest(input, workspace, options)
  try {
    mkdirSync(workspace.root)
    const target = request({ op: 'list' })
    const directory = scope === 'project' ? target.projectDir : target.globalDir
    const draft = { op: 'save', scope, workspaceId: workspace.workspaceId, directory, name: 'review' }
    const file = join(directory, 'review.md')
    const grants = join(options.preferenceRoot, 'project-resource-grants.json')
    const first = request({ ...draft, body: 'original' }).templates[0]!
    expect(first.revision).toBe(createHash('sha256').update(readFileSync(file)).digest('hex'))
    const edit = { ...draft, replaceExisting: true, revision: first.revision, body: 'edited' }
    expect(() => request({ ...edit, revision: undefined })).toThrow(/重新打开/u)
    expect(request(edit).templates[0]?.body).toBe('edited')
    const listed = request({ op: 'list' }).templates[0]!
    const originalGrants = scope === 'project' ? readFileSync(grants, 'utf8') : undefined
    const external = Buffer.from('\uFEFFedited\r\n')
    writeFileSync(file, external)
    expect(() => request({ ...edit, revision: listed.revision, body: 'overwrite' })).toThrow(/重新打开/u)
    expect(readFileSync(file)).toEqual(external)
    if (scope === 'project') expect(readFileSync(grants, 'utf8')).toBe(originalGrants)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it.each(['direct', 'linked'] as const)('blocks global template mutations through a %s workspace-local agent directory', location => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-prompt-workspace-agent-'))
  const workspace = { root: join(root, 'project'), workspaceId: 'project' }
  const localAgent = join(workspace.root, 'agent')
  const agentDir = location === 'direct' ? localAgent : join(root, 'agent-link')
  const options = { agentDir, preferenceRoot: join(root, 'private') }
  const request = (input: object) => handlePromptTemplateRequest(input, workspace, options)
  try {
    mkdirSync(localAgent, { recursive: true })
    if (location === 'linked') symlinkSync(localAgent, agentDir, process.platform === 'win32' ? 'junction' : 'dir')
    const status = request({ op: 'list' })
    expect(status.globalUnavailable).toMatch(/位于当前工程/u)
    expect(() => request({ op: 'save', scope: 'global', name: 'review', directory: status.globalDir, body: 'body' }))
      .toThrow(/位于当前工程/u)
    expect(existsSync(status.globalDir)).toBe(false)
    const file = join(status.globalDir, 'review.md')
    mkdirSync(status.globalDir)
    writeFileSync(file, 'untrusted')
    expect(request({ op: 'list-commands', workspaceId: workspace.workspaceId }).templates).toEqual([])
    expect(() => request({ op: 'delete', scope: 'global', name: 'review' })).toThrow(/位于当前工程/u)
    expect(() => request({ op: 'install-starters', scope: 'global' })).toThrow(/位于当前工程/u)
    expect(readFileSync(file, 'utf8')).toBe('untrusted')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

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

it('blocks stale directories and linked project targets before creating a template', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-prompt-target-'))
  const workspace = { root: join(root, 'project'), workspaceId: 'project' }
  const options = { agentDir: join(root, 'agent'), preferenceRoot: join(root, 'private') }
  try {
    mkdirSync(workspace.root)
    const target = handlePromptTemplateRequest({ op: 'list' }, workspace, options)
    const draft = { op: 'save', name: 'saved', body: 'body', replaceExisting: false, workspaceId: 'project' }
    expect(() => handlePromptTemplateRequest({ ...draft, scope: 'global', directory: target.globalDir }, workspace,
      { ...options, agentDir: join(root, 'new-agent') })).toThrow(/目标位置已变化/u)
    const external = join(root, 'outside')
    mkdirSync(external)
    symlinkSync(external, join(workspace.root, '.pi'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(() => handlePromptTemplateRequest({ ...draft, scope: 'project', directory: target.projectDir }, workspace, options))
      .toThrow(/工程模板目录已变化/u)
    expect(existsSync(join(external, 'prompts'))).toBe(false)
    expect(existsSync(join(options.preferenceRoot, 'project-resource-grants.json'))).toBe(false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('imports starter templates without overwriting a collision, and revokes a project command after deletion', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-prompt-install-delete-'))
  const workspace = { root: join(root, 'project'), workspaceId: 'project' }
  const options = { agentDir: join(root, 'agent'), preferenceRoot: join(root, 'private') }
  try {
    mkdirSync(workspace.root)
    const target = handlePromptTemplateRequest({ op: 'list' }, workspace, options)
    const selected = { scope: 'project', workspaceId: 'project' }
    handlePromptTemplateRequest({ ...selected, op: 'save', directory: target.projectDir, name: 'review', replaceExisting: false,
      body: '原来的审查模板' }, workspace, options)
    handlePromptTemplateRequest({ ...selected, op: 'install-starters' }, workspace, options)
    const commands = () => handlePromptTemplateRequest({ op: 'list-commands', workspaceId: 'project' }, workspace, options).templates
    expect(commands()).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'review', body: '原来的审查模板' }),
      expect.objectContaining({ name: 'explain', argumentHint: '[path-or-topic]' }),
    ]))
    handlePromptTemplateRequest({ ...selected, op: 'delete', name: 'review' }, workspace, options)
    expect(readFileSync(join(options.preferenceRoot, 'project-resource-grants.json'), 'utf8')).not.toContain('review.md')
    expect(commands().map(template => template.name)).not.toContain('review')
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

it('会话保存只授权原工程中明确保存的模板版本，跨工程只显示全局模板', () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-prompt-session-'))
  const a = { root: join(root, 'a'), workspaceId: 'a' }
  const b = { root: join(root, 'b'), workspaceId: 'b' }
  const directories = { agentDir: join(root, 'agent'), preferenceRoot: join(root, 'settings') }
  const request = (input: object, workspace = a) => handlePromptTemplateRequest(input, workspace, directories)
  try {
    mkdirSync(a.root)
    mkdirSync(b.root)
    const target = request({ op: 'list', expectedRoot: a.root })
    const draft = { op: 'save', scope: 'project', workspaceId: 'a', directory: target.projectDir,
      replaceExisting: false, name: 'review', body: '审查 $1。' }
    expect(() => request(draft, b)).toThrow(/工程已切换/u)
    expect(existsSync(join(b.root, '.pi'))).toBe(false)
    request(draft)
    const file = join(a.root, '.pi', 'prompts', 'review.md')
    expect(readFileSync(file, 'utf8')).toBe('审查 $1。')
    expect(() => request({ ...draft, body: '覆盖已有模板' })).toThrow(/同名/u)
    expect(readFileSync(file, 'utf8')).toBe('审查 $1。')
    expect(() => request({ ...draft, scope: 'global', directory: target.globalDir })).toThrow(/同名/u)
    request({ ...draft, scope: 'global', directory: target.globalDir, name: 'explain' }, b)
    expect(request({ op: 'list-commands', workspaceId: 'a' }).templates.map(template => template.name)).toEqual(['explain', 'review'])
    expect(request({ op: 'list-commands', workspaceId: 'b' }, b).templates.map(template => template.name)).toEqual(['explain'])
    expect(() => request({ op: 'list-commands', workspaceId: 'b' })).toThrow(/工程已切换/u)
    writeFileSync(file, '外部改写')
    expect(request({ op: 'list-commands', workspaceId: 'a' }).templates.map(template => template.name)).toEqual(['explain'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})
