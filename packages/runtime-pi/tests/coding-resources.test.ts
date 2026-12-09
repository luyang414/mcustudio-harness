import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { relative } from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { loadSkills } from '@earendil-works/pi-coding-agent'
import { openHostSession, type HostSessionHandle, type ToolDefinition } from '../src/index.ts'
import { readHostSessionHistory } from '../src/session-history.ts'
import { compatibilitySkills } from '../src/coding-resources.ts'
import { createFakeModel, type FakeModelHandle, type FakeTurn } from './fake-provider.ts'
import { descriptor, gate } from './helpers.ts'

const roots: string[] = []
const handles: HostSessionHandle[] = []
const models: FakeModelHandle[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const handle of handles.splice(0)) handle.dispose()
  for (const model of models.splice(0)) model.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function file(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}
function skill(path: string, name: string, description: string, body = 'Follow the skill procedure.', manual = false) {
  file(path, `---\nname: ${name}\ndescription: ${description}\n${manual ? 'disable-model-invocation: true\n' : ''}---\n${body}\n`)
}
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'coding-resources-')); roots.push(root)
  return { root, cwd: join(root, 'project'), agentDir: join(root, 'agent'), sessionFile: join(root, 'session.jsonl') }
}
const noop: ToolDefinition = { name: 'read_file', label: 'Read', description: 'Read a project file',
  parameters: { type: 'object', properties: {} }, async execute() { return { content: [], details: {} } } }
async function open(paths: ReturnType<typeof setup>, turns: FakeTurn[], tools: ToolDefinition[] = [noop], projectResourceFiles?: readonly string[],
  compaction?: { enabled: boolean; reserveTokens: number; keepRecentTokens: number },
  features?: { skillCarryover?: boolean; skillPaths?: readonly string[]; skillPathsExclusive?: boolean }) {
  mkdirSync(paths.cwd, { recursive: true })
  const model = await createFakeModel(turns, compaction === undefined ? {} : { contextWindow: 32_768 }); models.push(model)
  const grantedDigests = new Map(projectResourceFiles?.map(path => [path, createHash('sha256').update(readFileSync(path)).digest('hex')]))
  const handle = await openHostSession({ ...paths, sessionId: 'resources', runId: 'run', mode: 'coding',
    systemPrompt: 'Inspect real code.', modelRuntime: model.runtime, model: model.model,
    codingTools: () => tools, dynamicSuffix: ['Effective permission: read-only.'],
    ...(projectResourceFiles === undefined ? {} : { projectResourceGrants: () => projectResourceFiles.map(path => ({
      path: relative(paths.cwd, path), sha256: grantedDigests.get(path)!,
    })) }),
    ...(compaction === undefined ? {} : { compaction }),
    ...(features?.skillCarryover === undefined ? {} : { skillCarryover: features.skillCarryover }),
    ...(features?.skillPaths === undefined ? {} : { skillPaths: features.skillPaths }),
    ...(features?.skillPathsExclusive === undefined ? {} : { skillPathsExclusive: features.skillPathsExclusive }),
    sink: { append: () => undefined }, approval: gate(), descriptor: descriptor() })
  handles.push(handle)
  return { handle, model }
}
function request(model: FakeModelHandle, index = -1) { return JSON.stringify(model.requests.at(index)) }

it('injects project rules, runtime facts, the actual Skill catalog and time into a read_file-only Coding request', async () => {
  const paths = setup()
  file(join(paths.cwd, 'AGENTS.md'), 'Root project rules.')
  file(join(paths.cwd, 'CLAUDE.md'), 'Additional project rules.')
  file(join(paths.cwd, 'AGENTS.local.md'), 'Local project rules.')
  skill(join(paths.cwd, '.agents/skills/review/SKILL.md'), 'review', 'Review native source', 'SECRET_NATIVE_BODY')
  skill(join(paths.cwd, '.claude/skills/compat/SKILL.md'), 'compat', 'Review compatibility source', 'SECRET_COMPAT_BODY')
  skill(join(paths.agentDir, 'skills/manual/SKILL.md'), 'manual', 'MANUAL_ONLY_DESCRIPTION', 'MANUAL_ONLY_BODY', true)
  const { handle, model } = await open(paths, [{ text: 'done' }])
  await handle.session.prompt('Explain the project')
  const sent = request(model)
  for (const expected of ['Root project rules.', 'Additional project rules.', 'Local project rules.',
    'Effective permission: read-only.', '<available_skills>', 'Review native source', 'Review compatibility source',
    'read_skill', 'time_context', 'Time zone:', '- review: Review native source']) expect(sent).toContain(expected)
  expect(sent).not.toContain('<location>')
  for (const body of ['SECRET_NATIVE_BODY', 'SECRET_COMPAT_BODY', 'MANUAL_ONLY_DESCRIPTION', 'MANUAL_ONLY_BODY']) expect(sent).not.toContain(body)
  expect(handle.skillCatalog().skills.find(s => s.name === 'compat')).toMatchObject({ source: 'project' })
  expect(handle.skillCatalog().skills.some(s => s.name === 'manual')).toBe(true)
  expect(handle.activeToolNames()).toContain('read_skill')
  const sources = handle.messageHistory().filter(row => row.message.role === 'system').map(row => row.message.role === 'system' ? row.message.sections?.['coding_context_sources'] : undefined).find(Boolean)
  expect(request(model)).not.toContain('coding_context_sources')
  expect(readFileSync(paths.sessionFile, 'utf8')).toContain('coding-context-sources')
  expect((await readHostSessionHistory(paths.sessionFile)).messages).toEqual(handle.messageHistory())
  expect(JSON.parse(sources!.replace(/^<coding_context_sources>\n/u, '').replace(/\n<\/coding_context_sources>$/u, ''))).toMatchObject({ project_context: { changes: expect.arrayContaining([expect.objectContaining({ path: join(paths.cwd, 'AGENTS.md'), action: 'set' })]) },
    skills: { entries: expect.arrayContaining([expect.objectContaining({ name: 'review', description: 'Review native source' })]) }, runtime_context: { sections: [{ text: 'Effective permission: read-only.' }] }, time_context: { sections: [{ name: 'time_context' }] } })
})

it('admits only explicit Skill roots when skillPathsExclusive is set', async () => {
  const paths = setup()
  const explicit = join(paths.root, 'explicit-skills')
  skill(join(explicit, 'evaluation-only/SKILL.md'), 'evaluation-only', 'Explicit evaluation Skill')
  skill(join(paths.cwd, '.agents/skills/project-only/SKILL.md'), 'project-only', 'Ambient project Skill')
  const { handle } = await open(paths, [{ text: 'done' }], [noop], undefined, undefined, {
    skillPaths: [explicit], skillPathsExclusive: true,
  })
  await handle.session.prompt('Explain the project')
  expect(handle.skillCatalog().skills.map(row => row.name)).toEqual(['evaluation-only'])
})

it('admits no ambient Skill when exclusive roots are empty', async () => {
  const paths = setup()
  skill(join(paths.cwd, '.claude/skills/ambient/SKILL.md'), 'ambient', 'Ambient compatibility Skill')
  skill(join(paths.agentDir, 'skills/agent-only/SKILL.md'), 'agent-only', 'Agent compatibility Skill')
  const { handle } = await open(paths, [{ text: 'done' }], [noop], undefined, undefined, {
    skillPaths: [], skillPathsExclusive: true,
  })
  await handle.session.prompt('Explain the project')
  expect(handle.skillCatalog().skills).toEqual([])
})

it.each(['read_skill', 'slash'] as const)('压缩后续接 %s 已加载但不在保留段的正文', async method => {
  const paths = setup()
  skill(join(paths.agentDir, 'skills/review/SKILL.md'), 'review', 'Review implementation', 'SKILL_CARRYOVER_BODY')
  skill(join(paths.agentDir, 'skills/unopened/SKILL.md'), 'unopened', 'Unopened Skill', 'NEVER_LOADED_BODY')
  const turns = [
    ...(method === 'read_skill' ? [{ toolCalls: [{ id: 'load', name: 'read_skill', arguments: { name: 'review' } }] }] : []),
    { text: 'loaded' }, { text: 'recent' }, { text: 'summary without skill text' }, { text: 'continued' },
  ]
  const { handle, model } = await open(paths, turns, [noop], undefined, { enabled: false, reserveTokens: 2048, keepRecentTokens: 300 })
  await handle.session.prompt(method === 'slash' ? handle.normalizeSkillCommand('/skill:review check') : 'load review skill')
  await handle.session.prompt('recent context '.repeat(600))
  await handle.compact()
  await handle.session.prompt('continue previous work')
  expect(request(model)).toContain('summary without skill text')
  expect(request(model)).toContain('SKILL_CARRYOVER_BODY')
  expect(request(model)).not.toContain('NEVER_LOADED_BODY')
  expect(request(model).match(/SKILL_CARRYOVER_BODY/gu)).toHaveLength(1)
})

it('压缩摘要未保留任务清单时从 desktop.todos 续接有界清单', async () => {
  const paths = setup()
  const { handle, model } = await open(paths, [
    { text: 'early' }, { text: 'recent' }, { text: 'summary without task items' }, { text: 'continued' },
  ], [noop], undefined, { enabled: false, reserveTokens: 2048, keepRecentTokens: 300 })
  handle.appendMetadata('desktop.todos', { todos: [
    { content: 'inspect', status: 'completed' },
    { content: 'edit source', status: 'in_progress' },
    { content: 'run tests', status: 'pending' },
  ] })
  await handle.session.prompt('first')
  await handle.session.prompt('recent context '.repeat(600))
  await handle.compact()
  await handle.session.prompt('continue previous work')
  expect(request(model)).toContain('summary without task items')
  expect(request(model)).toContain('Current task list (restored after compaction')
  expect(request(model)).toContain('[in_progress] edit source')
  expect(request(model).match(/edit source/gu)).toHaveLength(1)
})

it('MCU_CODING_SKILL_CARRYOVER=0 不关闭任务清单续接', async () => {
  const paths = setup()
  const { handle, model } = await open(paths, [
    { text: 'early' }, { text: 'recent' }, { text: 'summary without task items' }, { text: 'continued' },
  ], [noop], undefined, { enabled: false, reserveTokens: 2048, keepRecentTokens: 300 }, { skillCarryover: false })
  handle.appendMetadata('desktop.todos', { todos: [{ content: 'keep-me', status: 'in_progress' }] })
  await handle.session.prompt('first')
  await handle.session.prompt('recent context '.repeat(600))
  await handle.compact()
  await handle.session.prompt('continue previous work')
  expect(request(model)).toContain('summary without task items')
  expect(request(model)).toContain('keep-me')
})

it('Skill 正文在压缩保留段内时不重复注入', async () => {
  const paths = setup()
  skill(join(paths.agentDir, 'skills/review/SKILL.md'), 'review', 'Review implementation', 'RETAINED_SKILL_BODY')
  const { handle, model } = await open(paths, [
    { text: 'early' }, { text: 'middle' }, { text: 'loaded' }, { text: 'summary without the body' }, { text: 'continued' },
  ], [noop], undefined, { enabled: false, reserveTokens: 2048, keepRecentTokens: 120 })
  await handle.session.prompt('old context '.repeat(600))
  await handle.session.prompt('middle context '.repeat(300))
  await handle.session.prompt(handle.normalizeSkillCommand('/skill:review check'))
  await handle.compact()
  await handle.session.prompt('continue previous work')
  expect(request(model)).toContain('summary without the body')
  expect(request(model).match(/RETAINED_SKILL_BODY/gu)).toHaveLength(1)
  expect(request(model)).not.toContain('Previously loaded Skill: review')
})

it('重启后仍能续接已压掉的项目 Skill，撤权后不再注入', async () => {
  const paths = setup()
  const filePath = join(paths.cwd, '.agents/skills/review/SKILL.md')
  skill(filePath, 'review', 'Review implementation', 'REOPENED_SKILL_BODY')
  const settings = { enabled: false, reserveTokens: 2048, keepRecentTokens: 300 }
  const first = await open(paths, [{ text: 'loaded' }, { text: 'recent' }, { text: 'summary' }], [noop], [filePath], settings)
  await first.handle.session.prompt(first.handle.normalizeSkillCommand('/skill:review check'))
  await first.handle.session.prompt('recent context '.repeat(600))
  await first.handle.compact()
  first.handle.dispose()
  const admitted = await open(paths, [{ text: 'continued' }], [noop], [filePath], settings)
  await admitted.handle.session.prompt('continue after restart')
  expect(request(admitted.model).match(/REOPENED_SKILL_BODY/gu)).toHaveLength(1)
  admitted.handle.dispose()
  const revoked = await open(paths, [{ text: 'continued without Skill' }], [noop], [], settings)
  await revoked.handle.session.prompt('continue after revocation')
  expect(request(revoked.model)).not.toContain('REOPENED_SKILL_BODY')
})

it('工具步骤撤权后，同一轮的下次请求不再看到旧目录或读取到正文', async () => {
  const paths = setup()
  const path = join(paths.cwd, '.agents/skills/review/SKILL.md')
  skill(path, 'review', 'REVOKED_DESCRIPTION', 'REVOKED_BODY')
  const grants = [path]
  const revoke: ToolDefinition = { ...noop, async execute() { grants.length = 0; return { content: [], details: {} } } }
  const { handle, model } = await open(paths, [
    { toolCalls: [{ id: 'read-and-revoke', name: 'read_file', arguments: {} }] },
    { toolCalls: [{ id: 'load-after-revoke', name: 'read_skill', arguments: { name: 'review' } }] },
    { text: 'done' },
  ], [revoke], grants)
  await handle.session.prompt('Review changes')
  expect(request(model, 0)).toContain('REVOKED_DESCRIPTION')
  expect(request(model, 1)).not.toContain('REVOKED_DESCRIPTION')
  expect(request(model, 2)).not.toContain('REVOKED_BODY')
  expect(handle.messageHistory().find(row => row.message.role === 'toolResult' && row.message.toolCallId === 'load-after-revoke')?.message)
    .toMatchObject({ isError: true })
})

it('reads only the approved bytes of a project Skill reference', async () => {
  const paths = setup()
  const skillFile = join(paths.cwd, '.agents/skills/review/SKILL.md')
  const reference = join(dirname(skillFile), 'references/check.md')
  skill(skillFile, 'review', 'Review the project')
  file(reference, 'APPROVED_PROJECT_REFERENCE')
  file(join(dirname(reference), 'unapproved.md'), 'UNAPPROVED_PROJECT_REFERENCE')
  const replace: ToolDefinition = { ...noop, async execute() {
    file(reference, 'CHANGED_PROJECT_REFERENCE')
    return { content: [], details: {} }
  } }
  const read = (id: string, path: string) => ({
    toolCalls: [{ id, name: 'read_skill', arguments: { name: 'review', path } }],
  })
  const { handle } = await open(paths, [
    read('approved', 'references/check.md'),
    read('unapproved', 'references/unapproved.md'),
    { toolCalls: [{ id: 'replace', name: 'read_file', arguments: {} }] },
    read('changed', 'references/check.md'),
    { text: 'done' },
  ], [replace], [skillFile, reference])
  await handle.session.prompt('Review the project references')
  const result = (id: string) => handle.messageHistory().find(row =>
    row.message.role === 'toolResult' && row.message.toolCallId === id)?.message
  expect(JSON.stringify(result('approved'))).toContain('APPROVED_PROJECT_REFERENCE')
  expect(result('unapproved')).toMatchObject({ isError: true })
  expect(result('changed')).toMatchObject({ isError: true })
})

it('loads a global Skill and its reference through real tool calls without allowing traversal or explicit-only invocation', async () => {
  const paths = setup()
  const skillFile = join(paths.agentDir, 'skills/review/SKILL.md')
  skill(skillFile, 'review', 'Review safely', 'Read references/check.md before reviewing.')
  file(join(dirname(skillFile), 'references/check.md'), 'REFERENCE_CHECKLIST')
  file(join(paths.root, 'private.txt'), 'OUTSIDE_SECRET')
  symlinkSync(paths.root, join(dirname(skillFile), 'escaped'), process.platform === 'win32' ? 'junction' : 'dir')
  skill(join(paths.agentDir, 'skills/manual/SKILL.md'), 'manual', 'Manual only', 'HIDDEN_BODY', true)
  const { handle, model } = await open(paths, [
    { toolCalls: [{ id: 'body', name: 'read_skill', arguments: { name: 'review' } }] },
    { toolCalls: [{ id: 'ref', name: 'read_skill', arguments: { name: 'review', path: 'references/check.md' } }] },
    { toolCalls: [{ id: 'escape', name: 'read_skill', arguments: { name: 'review', path: '../../../private.txt' } }] },
    { toolCalls: [{ id: 'symlink', name: 'read_skill', arguments: { name: 'review', path: 'escaped/private.txt' } }] },
    { toolCalls: [{ id: 'manual', name: 'read_skill', arguments: { name: 'manual' } }] },
    { text: 'done' },
  ])
  await handle.session.prompt('Review this project')
  expect(request(model)).toContain('REFERENCE_CHECKLIST')
  expect(request(model)).toContain('Read references/check.md before reviewing.')
  expect(request(model)).not.toContain('OUTSIDE_SECRET')
  expect(request(model)).not.toContain('HIDDEN_BODY')
  for (const id of ['escape', 'symlink', 'manual']) {
    expect(handle.messageHistory().find(x => x.message.role === 'toolResult' && x.message.toolCallId === id)?.message)
      .toMatchObject({ isError: true })
  }
})

it('大目录只注入预算内条目，模型仍可找到被省略的已准入 Skill', async () => {
  const paths = setup()
  for (let index = 0; index < 20; index += 1) {
    const name = `common-${String(index).padStart(2, '0')}`
    skill(join(paths.agentDir, 'skills', name, 'SKILL.md'), name, `Common procedure ${'guide '.repeat(100)}`)
  }
  skill(join(paths.agentDir, 'skills/zz-calibrate/SKILL.md'), 'zz-calibrate', 'Calibrate oscillator drift', 'CALIBRATION_INSTRUCTIONS')
  skill(join(paths.agentDir, 'skills/hidden-calibrate/SKILL.md'), 'hidden-calibrate', 'Calibrate oscillator drift', 'HIDDEN_INSTRUCTIONS', true)
  const { handle, model } = await open(paths, [
    { toolCalls: [{ id: 'lookup', name: 'skill_search', arguments: { query: 'oscillator drift' } }] },
    { toolCalls: [{ id: 'load', name: 'read_skill', arguments: { name: 'zz-calibrate' } }] },
    { text: 'done' },
  ])
  await handle.session.prompt('Find the right procedure')
  expect(request(model, 0)).toContain('skill_search')
  expect(request(model, 0)).not.toContain('Calibration instructions for a distant oscillator')
  expect(request(model, 1)).toContain('Calibrate oscillator drift')
  expect(request(model, 1)).not.toContain('hidden-calibrate')
  expect(request(model)).toContain('CALIBRATION_INSTRUCTIONS')
})

it('明确准入的项目文件可用，其他规则与 Skill 不进入任何模型入口', async () => {
  const paths = setup()
  const admitted = join(paths.cwd, '.agents/skills/allowed/SKILL.md')
  skill(admitted, 'allowed', 'Approved project Skill', 'APPROVED_SKILL_BODY')
  skill(join(paths.cwd, '.agents/skills/rejected/SKILL.md'), 'rejected', 'Rejected project Skill', 'REJECTED_SKILL_BODY')
  file(join(paths.cwd, 'AGENTS.md'), 'UNAPPROVED_PROJECT_RULE')
  file(join(paths.cwd, '.pi/APPEND_SYSTEM.md'), 'UNAPPROVED_SYSTEM_TEXT')
  const { handle, model } = await open(paths, [
    { toolCalls: [{ id: 'r', name: 'read_skill', arguments: { name: 'rejected' } }] },
    { toolCalls: [{ id: 's', name: 'skill_search', arguments: { query: 'rejected' } }] },
    { text: 'done' },
  ], [noop], [admitted])
  expect(handle.skillCatalog().skills.map(row => row.name)).toContain('allowed')
  expect(() => handle.normalizeSkillCommand('/skill:rejected')).toThrow()
  await handle.session.prompt('check project resources')
  expect(request(model, 0)).toContain('Approved project Skill')
  expect(request(model, 0)).not.toMatch(/Rejected project Skill|UNAPPROVED_PROJECT_RULE|UNAPPROVED_SYSTEM_TEXT/u)
  expect(request(model)).not.toContain('REJECTED_SKILL_BODY')
})

it('refreshes rules and Skills without stale catalogs, preserves Pi precedence, and restores current sections on reopen', async () => {
  const paths = setup()
  const native = join(paths.cwd, '.agents/skills/review/SKILL.md')
  skill(native, 'review', 'Old native description')
  skill(join(paths.cwd, '.claude/skills/review/SKILL.md'), 'review', 'Compatibility duplicate')
  file(join(paths.cwd, 'AGENTS.md'), 'Base rules.')
  file(join(paths.cwd, 'CLAUDE.md'), 'OLD_RULE')
  const { handle, model } = await open(paths, [{ text: 'done' }])
  await handle.session.prompt('first')
  expect(handle.skillCatalog().skills.filter(s => s.name === 'review')).toHaveLength(1)
  expect(request(model)).not.toContain('Compatibility duplicate')
  const version = handle.skillCatalog().version
  skill(native, 'review', 'New native description')
  file(join(paths.cwd, 'CLAUDE.md'), 'NEW_RULE')
  await handle.refreshResources()
  expect(handle.skillCatalog().version).not.toBe(version)
  await handle.session.prompt('second')
  const restored = await open(paths, [{ text: 'reopened' }])
  await restored.handle.session.prompt('third')
  expect(request(restored.model)).toContain('NEW_RULE')
  // Pi records section patches; the newest project/Skill sections must replace the old values.
  const systems = (restored.model.requests.at(-1) as [unknown, { messages: Array<{ role: string; sections?: Record<string, string | null> }> }])[1].messages
  const sections = Object.assign({}, ...systems.filter(m => m.role === 'system').map(m => m.sections))
  expect(JSON.stringify(sections)).not.toContain('OLD_RULE')
  expect(JSON.stringify(sections)).not.toContain('Old native description')
  expect(JSON.stringify(sections)).toContain('New native description')
})

it('persists time refreshes during a long tool run without injecting a timestamp on every model step', async () => {
  const paths = setup()
  let now = Date.parse('2026-11-14T02:00:00Z')
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const tick: ToolDefinition = { ...noop, name: 'tick', async execute() {
    now += 600_001
    return { content: [{ type: 'text', text: 'tool completed' }], details: {} }
  } }
  const { handle, model } = await open(paths, [
    { toolCalls: [{ id: 'tick', name: 'tick', arguments: {} }] }, { text: 'done' },
  ], [noop, tick])
  await handle.session.prompt('work')
  expect(request(model, 0)).toContain('2026-11-14T02:00:00.000Z')
  expect(request(model)).toContain('2026-11-14T02:10:00.001Z')
  expect(readFileSync(paths.sessionFile, 'utf8')).toContain('2026-11-14T02:10:00.001Z')
})

it('keeps a stable time section across quick tool steps and loads an explicit-only Skill reference after user invocation', async () => {
  const paths = setup()
  const manual = join(paths.agentDir, 'skills/manual/SKILL.md')
  skill(manual, 'manual', 'MANUAL_DESCRIPTION', 'MANUAL_INSTRUCTIONS', true)
  file(join(dirname(manual), 'reference.md'), 'MANUAL_REFERENCE')
  file(join(paths.cwd, 'CLAUDE.local.md'), 'Local rules without a base file.')
  const { handle, model } = await open(paths, [
    { toolCalls: [{ id: 'manual-ref', name: 'read_skill', arguments: { name: 'manual', path: 'reference.md' } }] },
    { text: 'done' },
  ])
  await handle.session.prompt(handle.normalizeSkillCommand('/skill:manual review'))
  expect(request(model)).toContain('MANUAL_REFERENCE')
  expect(request(model)).toContain('Local rules without a base file.')
  expect(handle.messageHistory().filter(x => x.message.role === 'custom')).toHaveLength(0)
  expect(readFileSync(paths.sessionFile, 'utf8')).not.toContain('coding-time-context')
})

it('loads the actual catalog entry when Pi discovers a standalone Markdown Skill', async () => {
  const paths = setup()
  skill(join(paths.agentDir, 'skills/standalone.md'), 'standalone', 'Standalone instructions', 'STANDALONE_BODY')
  const { handle, model } = await open(paths, [
    { toolCalls: [{ id: 'standalone', name: 'read_skill', arguments: { name: 'standalone' } }] },
    { text: 'done' },
  ])
  await handle.session.prompt('Use standalone')
  expect(request(model)).toContain('STANDALONE_BODY')
  expect(handle.messageHistory().find(x => x.message.role === 'toolResult' && x.message.toolCallId === 'standalone')?.message)
    .toMatchObject({ isError: false })
})

it('skips a disappeared native Skill during compatibility discovery and respects project trust', () => {
  const paths = setup()
  const native = join(paths.agentDir, 'skills/missing/SKILL.md')
  skill(native, 'missing', 'A removed Skill')
  skill(join(paths.cwd, '.claude/skills/project-only/SKILL.md'), 'project-only', 'Project instructions')
  const base = loadSkills({ cwd: paths.cwd, agentDir: paths.agentDir, skillPaths: [native], includeDefaults: false })
  rmSync(native)
  const trusted = compatibilitySkills(paths.cwd, paths.agentDir, base, true)
  expect(trusted.skills.some(value => value.name === 'missing')).toBe(false)
  expect(trusted.skills.some(value => value.name === 'project-only')).toBe(true)
  expect(trusted.diagnostics.some(value => value.path === native)).toBe(true)
  expect(compatibilitySkills(paths.cwd, paths.agentDir, base, false).skills.some(value => value.name === 'project-only')).toBe(false)
})
