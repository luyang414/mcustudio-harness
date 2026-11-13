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
