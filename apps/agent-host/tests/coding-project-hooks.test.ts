import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ApprovalLedger, thinkingLevelsOf } from '@agent-desktop/runtime-pi'
import { createCodingTools } from '@agent-desktop/agent-host'
import { createProjectHook, inspectProjectHook, setProjectHookEnabled } from '../src/project-hooks.js'
import { toolResultFields } from '../src/coding-messages.js'
import { createCodingService } from '../src/coding-service.js'
import { createFakeModel } from '../../../packages/runtime-pi/tests/fake-provider.js'

const roots: string[] = []
afterEach(() => {
  // A timed-out hook can still be releasing its working directory on Windows.
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function fixture() {
  const temporary = mkdtempSync(join(tmpdir(), 'project-hooks-'))
  roots.push(temporary)
  const root = realpathSync(temporary)
  const workspace = join(root, 'project')
  const home = join(root, 'home')
  const script = join(workspace, '.claude/hooks/check-peripheral.cjs')
  const settings = join(workspace, '.claude/settings.json')
  mkdirSync(join(workspace, '.claude/hooks'), { recursive: true })
  mkdirSync(home)
  writeFileSync(settings, JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Write|Edit', hooks: [{
    type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/hooks/check-peripheral.cjs'], timeout: 5,
  }] }] } }))
  const handler = `
    const { readFileSync } = require('node:fs')
    const event = JSON.parse(readFileSync(0, 'utf8'))
    if (event.tool_input.file_path !== event.tool_response.filePath) process.exit(1)
    const code = readFileSync(event.tool_response.filePath, 'utf8')
    const diagnostic = { status: 'diagnostic', diagnostics: [{ file: 'Core/SRC/usart.c', line: 1, message: 'wrong owner' }] }
    const output = { hookEventName: 'PostToolUse' }
    if (code.includes('bad')) output.additionalContext = JSON.stringify(diagnostic)
    console.log(JSON.stringify({ hookSpecificOutput: output }))
  `
  writeFileSync(script, handler)
  const tools = createCodingTools({ workspaceRoot: workspace, ledger: new ApprovalLedger(), afterFileWrite: createProjectHook(workspace, home) })
  const run = (name: string, params: Record<string, unknown>) =>
    tools.find(tool => tool.name === name)!.execute('call', params, undefined, undefined, undefined as never)
  const write = (content: string) => run('write_file', { path: 'Core/SRC/usart.c', content })
  const edit = (oldText: string, newText: string) => run('edit_file', { path: 'Core/SRC/usart.c', edits: [{ oldText, newText }] })
  return { workspace, home, script, settings, handler, write, edit }
}

it('authorizes writes by digest and returns only actionable feedback to the model', async () => {
  const project = fixture()
  const { workspace, home, write, edit, script, handler } = project
  expect(inspectProjectHook(workspace, home)?.state).toBe('disabled')
  expect(JSON.stringify(await write('bad'))).not.toContain('wrong owner')
  setProjectHookEnabled(workspace, home, inspectProjectHook(workspace, home)!.revision!, true)
  const wrong = await edit('bad', 'bad again')
  expect(JSON.stringify(wrong.content)).toContain('Core/SRC/usart.c:1')
  const fixed = await edit('bad again', 'correct')
  expect(JSON.stringify(fixed.content)).not.toContain('passed')
  expect(toolResultFields(fixed as never, false).result).toContain('passed')
  await expect(edit('absent', 'unused')).rejects.toThrow()
  setProjectHookEnabled(workspace, home, inspectProjectHook(workspace, home)!.revision!, false)
  expect(JSON.stringify(await write('bad'))).not.toContain('wrong owner')
  setProjectHookEnabled(workspace, home, inspectProjectHook(workspace, home)!.revision!, true)
  writeFileSync(script, handler + '\n// changed')
  expect(inspectProjectHook(workspace, home)?.state).toBe('disabled')
  const stale = JSON.stringify((await write('bad')).content)
  expect(stale).toContain('重新启用')
  expect(stale).not.toContain('wrong owner')
  const revision = inspectProjectHook(workspace, home)!.revision!
  writeFileSync(project.settings, '\n' + JSON.stringify({ hooks: {} }))
  expect(() => setProjectHookEnabled(workspace, home, revision, true)).toThrow()
})

it('marks a timed-out check and preserves the successful write', async () => {
  const { workspace, home, script, settings, write } = fixture()
  writeFileSync(settings, readFileSync(settings, 'utf8').replace('"timeout":5', '"timeout":1'))
  writeFileSync(script, 'setInterval(() => {}, 1000)')
  setProjectHookEnabled(workspace, home, inspectProjectHook(workspace, home)!.revision!, true)
  const result = await write('after')
  expect(JSON.stringify(result.content)).toContain('execution_failed')
  expect(JSON.stringify(result.content)).toContain('检查超时')
  expect(readFileSync(join(workspace, 'Core/SRC/usart.c'), 'utf8')).toBe('after')
})

it.skipIf(!process.env.MCU_PROJECT_HOOK_TEST_PROJECT)('runs the packaged Puya checker through the Coding Host and Pi loop', async () => {
  const source = process.env.MCU_PROJECT_HOOK_TEST_PROJECT!
  const temp = mkdtempSync(join(tmpdir(), 'studio-puya-hook-'))
  roots.push(temp)
  const workspace = join(realpathSync(temp), 'generated')
  const home = join(temp, 'home')
  cpSync(source, workspace, { recursive: true })
  mkdirSync(home)
  setProjectHookEnabled(workspace, home, inspectProjectHook(workspace, home)!.revision!, true)
  const files = ['AGENTS.md', 'CLAUDE.md'].map(path => ({
    path, sha256: createHash('sha256').update(readFileSync(join(workspace, path))).digest('hex'),
  }))
  writeFileSync(join(home, 'project-resource-grants.json'), JSON.stringify({ workspaces: [{ root: workspace, files }] }))
  const uart = 'Core/SRC/usart.c'
  const other = 'Core/SRC/check_fixture.c'
  const callback = 'void HAL_UART_MspInit(UART_HandleTypeDef *uart) {}'
  const deinit = 'void HAL_UART_MspDeInit(UART_HandleTypeDef *uart) {}'
  const conditional = '#ifdef UART_MSP_CUSTOM\n' + deinit + '\n#endif'
  const fake = await createFakeModel([
    { toolCalls: [{ id: 'correct', name: 'write_file', arguments: { path: uart, content: callback } }] },
    { toolCalls: [{ id: 'duplicate', name: 'write_file', arguments: { path: other, content: callback } }] },
    { toolCalls: [{ id: 'wrong', name: 'edit_file', arguments: { path: other, edits: [{ oldText: callback, newText: deinit }] } }] },
    { toolCalls: [{ id: 'uncertain', name: 'edit_file', arguments: { path: other, edits: [{ oldText: deinit, newText: conditional }] } }] },
    { toolCalls: [{ id: 'fixed', name: 'edit_file', arguments: { path: other, edits: [{ oldText: conditional, newText: '/* callback removed */' }] } }] },
    { text: 'The callback is now in usart.c.' },
  ])
  const config = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
  const service = createCodingService({ workspaceRoot: workspace, sessionId: 'project-hook', runId: 'project-hook-run', model: config },
    { MCU_STATE_ROOT: join(temp, 'state'), MCU_PREFERENCE_DIR: home }, {
      createModel: async () => ({ runtime: fake.runtime, model: fake.model, config, costKnown: true,
        thinkingLevels: thinkingLevelsOf(fake.model), dispose: () => undefined }),
    })
  try {
    await service.start()
    expect(await service.prompt('Check and fix the UART MSP callback location.')).toBe(true)
    const initial = JSON.stringify(fake.requests[0])
    const feedback = (request: number, call: string) => {
      const context = (fake.requests[request] as [unknown, { messages: Array<{
        role: string; toolCallId?: string; content?: unknown
      }> }])[1]
      return context.messages.find(message => message.role === 'toolResult' && message.toolCallId === call)?.content
    }
    expect(initial).toContain('普冉 MCU 工程约定')
    expect(initial?.match(/普冉 MCU 工程约定/gu)).toHaveLength(1)
    expect(initial).not.toContain('@AGENTS.md')
    expect(JSON.stringify(feedback(2, 'duplicate'))).toContain('存在重复定义')
    const afterWrong = JSON.stringify(feedback(3, 'wrong'))
    expect(afterWrong).toContain('Core/SRC/check_fixture.c:1')
    expect(afterWrong).toContain('应定义在 usart.c')
    expect(JSON.stringify(feedback(4, 'uncertain'))).toContain('无法静态确认 HAL_UART_MspDeInit')
    const afterFixed = JSON.stringify(feedback(5, 'fixed'))
    expect(afterFixed).toContain('check_fixture.c')
    expect(afterFixed).not.toContain('工程检查 passed')
    const messages = service.snapshot().coding?.messages ?? []
    const blocks = messages.flatMap(message => message.blocks)
    expect(blocks.find(block => block.type === 'tool-call' && block.toolCallId === 'wrong')).toMatchObject({
      result: expect.stringContaining('应定义在 usart.c'),
    })
    expect(blocks.find(block => block.type === 'tool-call' && block.toolCallId === 'fixed')).toMatchObject({
      result: expect.stringContaining('工程检查 passed'),
    })
    expect(readFileSync(join(workspace, uart), 'utf8')).toBe(callback)
    expect(readFileSync(join(workspace, other), 'utf8')).toBe('/* callback removed */')
  } finally {
    await service.dispose()
    fake.dispose()
  }
})
