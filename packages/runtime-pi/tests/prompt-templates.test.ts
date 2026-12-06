import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openHostSession, type HostSessionHandle, type ToolDefinition } from '../src/index.ts'
import { createFakeModel, type FakeModelHandle } from './fake-provider.ts'
import { descriptor, gate } from './helpers.ts'

const roots: string[] = []
const handles: HostSessionHandle[] = []
const models: FakeModelHandle[] = []

afterEach(() => {
  for (const handle of handles.splice(0)) handle.dispose()
  for (const model of models.splice(0)) model.dispose()
  for (const root of roots.splice(0)) { try { rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ } }
})

it('Coding 会话加载提示词模板并在进入模型前展开参数', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-prompt-runtime-'))
  roots.push(root)
  const promptDir = join(root, '.pi', 'prompts')
  mkdirSync(promptDir, { recursive: true })
  writeFileSync(join(promptDir, 'review.md'), '---\ndescription: 审查代码\nargument-hint: "[path]"\n---\n请审查 $1，关注正确性。\n', 'utf8')
  const fake = await createFakeModel([{ text: 'DONE' }])
  models.push(fake)
  const noop: ToolDefinition = {
    name: 'noop', label: 'Noop', description: 'noop', parameters: { type: 'object', properties: {} },
    async execute() { return { content: [], details: {} } },
  }
  const handle = await openHostSession({
    cwd: root,
    agentDir: join(root, 'agent'),
    sessionFile: join(root, 'session.jsonl'),
    sessionId: 's-prompts',
    runId: 'run-prompts',
    systemPrompt: 'You are a coding agent.',
    modelRuntime: fake.runtime,
    model: fake.model,
    mode: 'coding',
    codingTools: () => [noop],
    promptTemplatePaths: [promptDir],
    sink: { append: () => undefined },
    approval: gate(),
    descriptor: descriptor(),
  })
  handles.push(handle)
  await handle.session.prompt('/review src/app.js')
  expect(JSON.stringify(fake.requests)).toContain('请审查 src/app.js')
})

it('资源刷新加载会话启动后新授权的项目模板，且展开用户编辑的参数', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-prompt-runtime-'))
  roots.push(root)
  const promptDir = join(root, '.pi', 'prompts')
  const grants: { path: string; sha256: string }[] = []
  const fake = await createFakeModel([{ text: 'DONE' }])
  models.push(fake)
  const noop: ToolDefinition = {
    name: 'noop', label: 'Noop', description: 'noop', parameters: { type: 'object', properties: {} },
    async execute() { return { content: [], details: {} } },
  }
  const handle = await openHostSession({
    cwd: root, agentDir: join(root, 'agent'), sessionFile: join(root, 'session.jsonl'), sessionId: 'saved-prompts',
    runId: 'saved-prompts', systemPrompt: 'You are a coding agent.', modelRuntime: fake.runtime, model: fake.model,
    mode: 'coding', codingTools: () => [noop], promptTemplatePaths: [promptDir], projectResourceGrants: () => grants,
    sink: { append: () => undefined }, approval: gate(), descriptor: descriptor(),
  })
  handles.push(handle)
  mkdirSync(promptDir, { recursive: true })
  const body = '检查 $1，重点是 ${2:-参数校验}。'
  writeFileSync(join(promptDir, 'saved.md'), body)
  writeFileSync(join(promptDir, 'unapproved.md'), '未授权内容')
  grants.push({ path: '.pi/prompts/saved.md', sha256: createHash('sha256').update(body).digest('hex') })
  await handle.refreshResources()
  expect(handle.session.promptTemplates.map(({ name }) => name)).toContain('saved')
  expect(handle.session.promptTemplates.map(({ name }) => name)).not.toContain('unapproved')
  await handle.session.prompt('/saved src/board.c')
  expect(JSON.stringify(fake.requests)).toContain('检查 src/board.c，重点是 参数校验。')
})
