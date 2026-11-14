import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { loadSkills } from '@earendil-works/pi-coding-agent'
import { openHostSession, type HostSessionHandle, type ToolDefinition } from '../src/index.ts'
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
async function open(paths: ReturnType<typeof setup>, turns: FakeTurn[], tools: ToolDefinition[] = [noop]) {
  mkdirSync(paths.cwd, { recursive: true })
  const model = await createFakeModel(turns); models.push(model)
  const handle = await openHostSession({ ...paths, sessionId: 'resources', runId: 'run', mode: 'coding',
    systemPrompt: 'Inspect real code.', modelRuntime: model.runtime, model: model.model,
    codingTools: () => tools, dynamicSuffix: ['Effective permission: read-only.'],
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
    'read_skill', 'time_context', 'Time zone:']) expect(sent).toContain(expected)
  for (const body of ['SECRET_NATIVE_BODY', 'SECRET_COMPAT_BODY', 'MANUAL_ONLY_DESCRIPTION', 'MANUAL_ONLY_BODY']) expect(sent).not.toContain(body)
  expect(handle.skillCatalog().skills.find(s => s.name === 'compat')).toMatchObject({ source: 'project' })
  expect(handle.skillCatalog().skills.some(s => s.name === 'manual')).toBe(true)
  expect(handle.activeToolNames()).toContain('read_skill')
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
