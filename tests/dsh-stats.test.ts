import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import type { CodingMessageView, CodingView } from '@agent-desktop/desktop-protocol'
import { SessionJournal } from '../apps/desktop/renderer/src/adapters/desktop-client/projection.js'

const root = resolve('vendor/dsh-frontend')
const { localStatsSource } = await import(pathToFileURL(resolve(root, 'stats.mjs')).href) as { localStatsSource(text: string): string }
const manifest = JSON.parse(readFileSync(resolve(root, 'manifest.json'), 'utf8')) as { aliases: Record<string, string> }
const bundled = await build({ entryPoints: [resolve(root, 'source/packages/experimental/client-ui-stats/src/client/stats-fold.ts')],
  bundle: true, write: false, platform: 'node', format: 'cjs',
  alias: Object.fromEntries(Object.entries(manifest.aliases).map(([id, path]) => [id, resolve(root, 'source', path)])),
  plugins: [{ name: 'local-stats', setup(builder) {
    builder.onLoad({ filter: /[/\\]stats-fold\.ts$/ }, args => ({ contents: localStatsSource(readFileSync(args.path, 'utf8')), loader: 'ts', resolveDir: resolve(args.path, '..') }))
  } }],
})
type Metrics = { context: number; output: number; retries: number; toolErrors: number; model: number | null; ttft: number | null; decode: number | null; tps: number | null; tool: number | null; toolWall: number | null; wall: number | null; calls: { ms: number | null; error: boolean }[] }
type Fold = { fallbackState(events: unknown): unknown; stepMetrics(state: unknown): Metrics }

it('失败命令保留终端输出，同时计入失败统计；实际重试事件重载后一致', () => {
  const failed: CodingMessageView = { id: 'failed', sourceId: 'pf', role: 'assistant', turnId: 'u', state: 'error', timestamp: 100, completedAt: 200,
    blocks: [{ id: 'e', type: 'text', text: '模型连接失败。' }], retry: { timestamp: 210, attempt: 1, maxAttempts: 3, delayMs: 20 } }
  const coding: CodingView = { workspaceId: 'w', workspaceRoot: 'C:/work', sessionId: 's', permissionMode: 'read-only', toolCalls: [], messages: [failed,
    { id: 'a', sourceId: 'pa', role: 'assistant', state: 'complete', turnId: 'u', timestamp: 230, completedAt: 300, blocks: [
      { id: 'c', type: 'tool-call', toolCallId: 'pc', name: 'exec_command', args: '{}', status: 'failed', result: '', exitCode: 1, completedAt: 400,
        commandOutput: { stdout: '201 errors', stderr: '', cwd: 'C:/work', timedOut: false } },
    ] }] }
  const frame = new SessionJournal().update(coding)[0]
  if (frame?.type !== 'snapshot') throw new Error('missing snapshot')
  const context = { module: { exports: {} }, localDshHost: {} }
  runInNewContext(bundled.outputFiles[0]!.text, context)
  const fold = context.module.exports as Fold
  const metrics = [0, 1].map(step => fold.stepMetrics(fold.fallbackState(frame.records.filter(row => row.event.data['step'] === step))))
  expect(metrics.reduce((sum, row) => sum + row.retries, 0)).toBe(1)
  expect(metrics[1]).toMatchObject({ toolErrors: 1, calls: [{ error: true }] })
  const result = frame.records.find(row => row.event.type === 'tool/result')!.event.data['message'] as { isError: boolean; content: unknown[] }
  expect(result.isError).toBe(false)
  expect(JSON.stringify(result.content)).toContain('201 errors')

  const journal = new SessionJournal()
  const { retry: _retry, ...withoutRetry } = failed
  const initial = journal.update({ ...coding, activeTurnId: 'running', activeMessageTurnId: 'u', messages: [withoutRetry] })[0]
  if (initial?.type !== 'snapshot') throw new Error('missing initial snapshot')
  const scheduled = journal.update({ ...coding, activeTurnId: 'running', activeMessageTurnId: 'u', messages: [failed] })
  expect(scheduled.filter(row => row.type === 'event').map(row => row.event.type)).toEqual(['llm/retry'])
  const settled = journal.update(coding)
  const incremental = [...initial.records, ...scheduled.filter(row => row.type === 'event'), ...settled.filter(row => row.type === 'event')]
  expect(incremental).toEqual(frame.records)
})

it('原版统计保留真实 token 与工具结果，合成历史时间不冒充模型或工具计时', () => {
  const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 40, cacheWriteTokens: 0, totalTokens: 160 }
  const message: CodingMessageView = { id: 'a', sourceId: 'pa', role: 'assistant', state: 'complete', turnId: 'u', timestamp: 2000, usage,
    blocks: [{ id: 'c', type: 'tool-call', toolCallId: 'pc', name: 'read_file', args: '{"path":"test.txt"}', status: 'completed', result: 'file contents' }] }
  const coding: CodingView = { workspaceId: 'w', workspaceRoot: 'C:/work', sessionId: 's', permissionMode: 'read-only', toolCalls: [],
    messages: [{ id: 'u', sourceId: 'pu', role: 'user', state: 'complete', turnId: 'u', timestamp: 1000, blocks: [{ id: 't', type: 'text', text: 'read' }] }, message] }
  const frame = new SessionJournal().update(coding)[0]
  if (frame?.type !== 'snapshot') throw new Error('missing snapshot')
  const context = { module: { exports: {} }, localDshHost: {} }
  runInNewContext(bundled.outputFiles[0]!.text, context)
  const fold = context.module.exports as Fold
  const metrics = fold.stepMetrics(fold.fallbackState(frame.records))
  expect(metrics.context).toBe(140)
  expect(metrics.output).toBe(20)
  for (const field of ['model', 'ttft', 'decode', 'tps', 'tool', 'toolWall', 'wall'] as const) expect(metrics[field], field).toBeNull()
  expect(metrics.calls[0]?.ms).toBeNull()
  const upstream = { module: { exports: {} } }
  runInNewContext(bundled.outputFiles[0]!.text, upstream)
  const original = upstream.module.exports as Fold
  const measured = frame.records.map(row => ({ ...row, event: { ...row.event, data: { ...row.event.data, timingRecorded: true }, time: row.event.type === 'assistant/message' || row.event.type === 'tool/call' ? 2200
    : row.event.type === 'tool/result' || row.event.type === 'step/end' ? 2300 : row.event.time } }))
  expect(original.stepMetrics(original.fallbackState(measured))).toMatchObject({ model: 200, tool: 100, wall: 300 })
  const recorded: CodingView = { ...coding, messages: [coding.messages[0]!, { ...message, completedAt: 2200,
    blocks: message.blocks.map(block => block.type === 'tool-call' ? { ...block, completedAt: 2300 } : block) }] }
  const measuredFrame = new SessionJournal().update(recorded)[0]
  if (measuredFrame?.type !== 'snapshot') throw new Error('missing measured snapshot')
  expect(fold.stepMetrics(fold.fallbackState(measuredFrame.records))).toMatchObject({ model: 200, tool: 100, toolWall: 100, wall: 300, ttft: null, decode: null, tps: null })
})
