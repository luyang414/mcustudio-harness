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
type Metrics = { context: number; output: number; model: number | null; ttft: number | null; decode: number | null; tps: number | null; tool: number | null; toolWall: number | null; wall: number | null; calls: { ms: number | null }[] }
type Fold = { fallbackState(events: unknown): unknown; stepMetrics(state: unknown): Metrics }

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
