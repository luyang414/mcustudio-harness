import { thinkingLevelsOf } from '@agent-desktop/runtime-pi'
/** 真实 Coding 开发闭环：读 → 改 → 跑 → 诊断 → 修复。 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCodingService } from '../src/coding-service.ts'
import { createFakeModel, type FakeModelHandle } from '../../../packages/runtime-pi/tests/fake-provider.ts'

const roots: string[] = []
const models: FakeModelHandle[] = []

const temp = (prefix: string): string => {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const model of models.splice(0)) model.dispose()
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主删除保护可能拦截
    }
  }
})

function project(): string {
  const root = temp('mcu-coding-loop-')
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src', 'app.js'), 'export const value = 1\n', 'utf8')
  writeFileSync(join(root, 'test.mjs'), [
    "import { readFileSync } from 'node:fs'",
    "const text = readFileSync(new URL('./src/app.js', import.meta.url), 'utf8')",
    "if (!text.includes('value = 3')) { console.error('value is not 3'); process.exit(1) }",
    "console.log('ok')",
    '',
  ].join('\n'), 'utf8')
  return root
}

async function waitFor(assertion: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (assertion()) return
    await new Promise((done) => setTimeout(done, 10))
  }
  throw new Error('timed out waiting for condition')
}

describe('Coding 开发闭环', () => {
  it('按 Pi 原始顺序发布内容块，流式、落库和重新打开使用同一身份', async () => {
    const root = project()
    const fake = await createFakeModel([
      { text: '先读文件。', toolCalls: [{ id: 'read-order', name: 'read_file', arguments: { path: 'src/app.js' } }] },
      { text: '读取完成。' },
    ])
    models.push(fake)
    const model = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
    const open = () => createCodingService({ workspaceRoot: root, sessionId: 'order', runId: 'run-order', model }, { MCU_STATE_ROOT: join(root, '.mcu-desktop') }, {
      createModel: async () => ({ runtime: fake.runtime, model: fake.model, config: model, costKnown: true, thinkingLevels: thinkingLevelsOf(fake.model), dispose: () => undefined }),
    })
    const service = open()
    await service.start()
    const observed: NonNullable<ReturnType<typeof service.snapshot>['coding']>['messages'][] = []
    const unsubscribe = service.subscribe((snapshot) => {
      if (snapshot.coding?.messages !== undefined) observed.push(snapshot.coding.messages)
    })
    expect(await service.prompt('检查文件')).toBe(true)
    const final = service.snapshot().coding?.messages
    unsubscribe()
    await service.dispose()

    expect(final).toMatchObject([
      { role: 'user', state: 'complete', blocks: [{ type: 'text', text: '检查文件' }] },
      { role: 'assistant', state: 'complete', blocks: [
        { type: 'text', text: '先读文件。' },
        { type: 'tool-call', toolCallId: 'read-order', status: 'completed', result: expect.stringContaining('export const value = 1') },
      ] },
      { role: 'assistant', state: 'complete', blocks: [{ type: 'text', text: '读取完成。' }] },
    ])
    expect(new Set(final!.map((message) => message.turnId))).toEqual(new Set([final![0]!.sourceId]))
    for (const complete of final!.filter((message) => message.role === 'assistant')) {
      expect(complete.sourceId).toBeTruthy()
      expect(observed.some((messages) => messages.some((live) => live.state === 'streaming' && live.id === complete.id
        && live.blocks.some((block) => block.type === 'text' && block.id === complete.blocks[0]?.id && block.text !== '')))).toBe(true)
    }
    for (const messages of observed) expect(new Set(messages.map(({ id }) => id)).size).toBe(messages.length)

    const restored = open()
    await restored.start()
    try {
      expect(restored.snapshot().coding?.messages).toEqual(final)
    } finally {
      await restored.dispose()
    }
  })

  it('模型在下一轮复用工具 ID 时不显示上一轮结果', async () => {
    const root = project()
    writeFileSync(join(root, 'second.txt'), 'second file only', 'utf8')
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'reused-call', name: 'read_file', arguments: { path: 'src/app.js' } }] },
      { text: 'first' },
      { toolCalls: [{ id: 'reused-call', name: 'read_file', arguments: { path: 'second.txt' } }] },
      { text: 'second' },
    ])
    models.push(fake)
    const model = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
    const service = createCodingService({ workspaceRoot: root, sessionId: 'reuse', runId: 'run-reuse', model }, { MCU_STATE_ROOT: join(root, '.mcu-desktop') }, {
      createModel: async () => ({ runtime: fake.runtime, model: fake.model, config: model, costKnown: true, thinkingLevels: thinkingLevelsOf(fake.model), dispose: () => undefined }),
    })
    const secondResults: (string | undefined)[] = []
    try {
      await service.start()
      expect(await service.prompt('读第一个文件')).toBe(true)
      const off = service.subscribe((snapshot) => {
        for (const block of snapshot.coding?.messages.flatMap((message) => message.blocks) ?? []) {
          if (block.type === 'tool-call' && block.args.includes('second.txt')) secondResults.push(block.result)
        }
      })
      expect(await service.prompt('读第二个文件')).toBe(true)
      off()
      expect(secondResults[0]).toBeUndefined()
      expect(secondResults.at(-1)).toContain('second file only')
    } finally {
      await service.dispose()
    }
  })

  it('读取、编辑、运行项目命令，并在失败后继续修复', async () => {
    const root = project()
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-1', name: 'read_file', arguments: { path: 'src/app.js' } }] },
      {
        toolCalls: [{
          id: 'edit-1',
          name: 'edit_file',
          arguments: { path: 'src/app.js', edits: [{ oldText: 'value = 1', newText: 'value = 2' }] },
        }],
      },
      { toolCalls: [{ id: 'exec-1', name: 'exec_command', arguments: { command: 'node', args: ['test.mjs'] } }] },
      {
        toolCalls: [{
          id: 'edit-2',
          name: 'edit_file',
          arguments: { path: 'src/app.js', edits: [{ oldText: 'value = 2', newText: 'value = 3' }] },
        }],
      },
      { toolCalls: [{ id: 'exec-2', name: 'exec_command', arguments: { command: 'node', args: ['test.mjs'] } }] },
      { text: '完成' },
    ])
    models.push(fake)
    const service = createCodingService({
      workspaceRoot: root,
      sessionId: 'coding-s1',
      runId: 'run-coding-1',
      model: { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' },
    }, { MCU_COMMAND_ALLOWLIST: 'node', MCU_STATE_ROOT: join(root, '.mcu-desktop') }, {
      createModel: async () => ({
        runtime: fake.runtime,
        model: fake.model,
        config: { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' },
        costKnown: true, thinkingLevels: thinkingLevelsOf(fake.model),
        dispose: () => undefined,
      }),
    })
    await service.start()
    expect(service.snapshot().session.status).toBe('ready')

    const running = service.prompt('修复 src/app.js，让测试通过')
    // 第一次构建故意失败：批准后读取真实非零退出码，模型再修正。
    await waitFor(() => service.snapshot().pending.length > 0)
    const firstPending = service.snapshot().pending[0]!
    expect(firstPending.command).toBe('node')
    expect(service.decide(firstPending.id, 'approved')).toBe(true)
    await waitFor(() => service.snapshot().coding?.toolCalls.some((call) => call.id === 'exec-1' && call.status === 'failed') === true)

    // 第二次构建在修正后通过。
    await waitFor(() => service.snapshot().pending.length > 0)
    const secondPending = service.snapshot().pending[0]!
    expect(service.decide(secondPending.id, 'approved')).toBe(true)
    expect(await running).toBe(true)

    expect(readFileSync(join(root, 'src', 'app.js'), 'utf8')).toContain('value = 3')
    const snapshot = service.snapshot()
    expect(snapshot.runState).toBe('idle')
    expect(snapshot.coding?.toolCalls.find((call) => call.id === 'exec-1')?.exitCode).toBe(1)
    expect(snapshot.coding?.toolCalls.find((call) => call.id === 'exec-2')?.exitCode).toBe(0)
    await service.dispose()
  })

  it('只读模式不注册写工具，文件保持原样', async () => {
    const root = project()
    const fake = await createFakeModel([
      {
        toolCalls: [{
          id: 'edit-readonly',
          name: 'edit_file',
          arguments: { path: 'src/app.js', edits: [{ oldText: 'value = 1', newText: 'value = 2' }] },
        }],
      },
      { text: '不能修改' },
    ])
    models.push(fake)
    const service = createCodingService({
      workspaceRoot: root,
      sessionId: 'coding-readonly',
      runId: 'run-coding-readonly',
      model: { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' },
    }, { MCU_SANDBOX_MODE: 'read-only', MCU_STATE_ROOT: join(root, '.mcu-desktop') }, {
      createModel: async () => ({
        runtime: fake.runtime,
        model: fake.model,
        config: { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' },
        costKnown: true, thinkingLevels: thinkingLevelsOf(fake.model),
        dispose: () => undefined,
      }),
    })
    await service.start()
    expect(await service.prompt('尝试修改文件')).toBe(true)
    expect(readFileSync(join(root, 'src', 'app.js'), 'utf8')).toContain('value = 1')
    expect(service.snapshot().coding?.permissionMode).toBe('read-only')
    await service.dispose()
  })

  it('拒绝越界路径且不产生文件副作用', async () => {
    const root = project()
    const outside = join(root, '..', 'outside.txt')
    writeFileSync(outside, 'outside\n', 'utf8')
    const fake = await createFakeModel([
      { toolCalls: [{ id: 'read-outside', name: 'read_file', arguments: { path: '../outside.txt' } }] },
      { text: '无法访问' },
    ])
    models.push(fake)
    const service = createCodingService({
      workspaceRoot: root,
      sessionId: 'coding-escape',
      runId: 'run-coding-2',
      model: { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' },
    }, { MCU_COMMAND_ALLOWLIST: 'node', MCU_STATE_ROOT: join(root, '.mcu-desktop') }, {
      createModel: async () => ({
        runtime: fake.runtime,
        model: fake.model,
        config: { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' },
        costKnown: true, thinkingLevels: thinkingLevelsOf(fake.model),
        dispose: () => undefined,
      }),
    })
    await service.start()
    expect(await service.prompt('读取 ../outside.txt')).toBe(true)
    const snapshot = service.snapshot()
    expect(snapshot.runState).toBe('idle')
    expect(snapshot.coding?.toolCalls[0]?.status).toBe('failed')
    expect(readFileSync(outside, 'utf8')).toBe('outside\n')
    await service.dispose()
  })
})
