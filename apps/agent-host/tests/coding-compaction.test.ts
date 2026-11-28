import { thinkingLevelsOf } from '@agent-desktop/runtime-pi'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createCodingService } from '../src/coding-service.ts'
import { createFakeModel } from '../../../packages/runtime-pi/tests/fake-provider.ts'

// Catches disabling auto-compaction in the Coding composition, losing the goal,
// replaying tools after compaction, or treating compaction as the end of a turn.
it.each(['automatic', 'manual'] as const)('%s Pi 压缩后保留约束、修改文件、运行原测试且不重放工具', async (kind) => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-coding-compaction-'))
  const summary = '目标：将 src/value.js 的 value 从 1 改为 2，保留 frozen.txt，运行原 regression.test.mjs。已创建 value.js，不要重复创建。'
  const args = ['--test', '--test-isolation=none', 'regression.test.mjs']
  const fake = await createFakeModel([
    { toolCalls: [{ id: 'create-once', name: 'write_file', arguments: { path: 'src/value.js', content: 'export const value = 1\n' } }] },
    { text: '已创建文件，保留目标。' },
    { text: '历史已记录。', usage: kind === 'automatic' ? { input: 120_000, totalTokens: 120_000 } : {} },
    { text: summary },
    { toolCalls: [{ id: 'read-after-compact', name: 'read_file', arguments: { path: 'src/value.js' } }] },
    { toolCalls: [{ id: 'edit-after-compact', name: 'edit_file', arguments: { path: 'src/value.js', edits: [{ oldText: 'value = 1', newText: 'value = 2' }] } }] },
    { toolCalls: [{ id: 'test-after-compact', name: 'exec_command', arguments: { command: 'node', args } }] },
    { text: '修改和测试均完成。' },
  ], { contextWindow: 131_072 })
  const model = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
  const service = createCodingService({ workspaceRoot: root, sessionId: 'compaction', runId: 'run-compaction', model },
    { MCU_COMMAND_ALLOWLIST: 'node', MCU_STATE_ROOT: join(root, '.mcu-desktop') }, {
      createModel: async () => ({ runtime: fake.runtime, model: fake.model, config: model, costKnown: true, thinkingLevels: thinkingLevelsOf(fake.model), dispose: () => undefined }),
    })
  const agentDir = join(root, '.mcu-desktop', 'agent')
  const entries = () => readdirSync(agentDir, { recursive: true, encoding: 'utf8' }).filter(path => path.endsWith('.jsonl'))
    .flatMap(path => readFileSync(join(agentDir, path), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>))
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'frozen.txt'), 'must stay unchanged\n')
  writeFileSync(join(root, 'package.json'), '{"type":"module"}\n')
  writeFileSync(join(root, 'regression.test.mjs'), "import { test } from 'node:test'; import assert from 'node:assert/strict'; import { value } from './src/value.js'; test('value is two', () => assert.equal(value, 2));\n")
  const frozenTest = readFileSync(join(root, 'regression.test.mjs'), 'utf8')
  try {
    await service.start()
    // No settings override: the normal Coding path must inherit Pi defaults.
    expect(existsSync(join(agentDir, 'settings.json'))).toBe(false)
    expect(await service.prompt('目标：value 改为 2，保留 frozen.txt。历史资料：' + 'old context '.repeat(8000))).toBe(true)
    expect(spawnSync(process.execPath, args, { cwd: root }).status).toBe(1)
    expect(await service.prompt('继续保存历史资料：' + 'recent context '.repeat(8000))).toBe(true)
    if (kind === 'manual') expect(await service.compactContext('保留目标与文件状态')).toBe(true)
    const compacted = entries().filter(entry => entry.type === 'compaction')
    expect(compacted).toHaveLength(1)
    expect(compacted[0]).toMatchObject({ summary })
    const requestsBeforeContinue = fake.requests.length
    const executing = service.prompt('继续既定目标，修改并运行原测试。')
    await expect.poll(() => service.snapshot().pending.length).toBe(1)
    const pending = service.snapshot().pending[0]!
    expect(pending.command).toBe('node')
    expect(pending.args).toEqual(args)
    expect(service.decide(pending.id, 'approved')).toBe(true)
    expect(await executing).toBe(true)
    expect(JSON.stringify(fake.requests.slice(requestsBeforeContinue))).toContain(summary)
    expect(readFileSync(join(root, 'src/value.js'), 'utf8')).toBe('export const value = 2\n')
    expect(readFileSync(join(root, 'frozen.txt'), 'utf8')).toBe('must stay unchanged\n')
    expect(readFileSync(join(root, 'regression.test.mjs'), 'utf8')).toBe(frozenTest)
    expect(spawnSync(process.execPath, args, { cwd: root }).status).toBe(0)
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'test-after-compact')).toMatchObject({ status: 'completed', exitCode: 0 })
    const messages = entries().filter(entry => entry.type === 'message').map(entry => entry.message as { role: string; toolCallId?: string })
    for (const id of ['create-once', 'read-after-compact', 'edit-after-compact', 'test-after-compact']) {
      expect(messages.filter(message => message.role === 'toolResult' && message.toolCallId === id)).toHaveLength(1)
    }
    expect(service.snapshot().runState).toBe('idle')
  } finally {
    await service.dispose()
    fake.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})
