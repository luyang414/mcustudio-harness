import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import type { CodingView } from '@agent-desktop/desktop-protocol'
import { SessionJournal } from '../apps/desktop/renderer/src/adapters/desktop-client/projection.js'

const root = resolve('vendor/dsh-frontend')
const { localRetryDefinitionSource } = await import(pathToFileURL(resolve(root, 'retry.mjs')).href) as { localRetryDefinitionSource(text: string): string }
const bundled = await build({ entryPoints: [resolve(root, 'source/packages/client/ui-chat/src/client/conversation-nodes/retry.ts')],
  bundle: true, write: false, platform: 'node', format: 'cjs', plugins: [{ name: 'local-retry', setup(builder) {
    builder.onLoad({ filter: /[/\\]retry\.ts$/ }, args => ({ contents: localRetryDefinitionSource(readFileSync(args.path, 'utf8')), loader: 'ts', resolveDir: resolve(args.path, '..') }))
  } }] })

it('原版重试卡在 Pi 第二次重试仍正确启动，关联执行/取消并保留未知时长', () => {
  const coding: CodingView = { workspaceId: 'w', workspaceRoot: 'C:/work', sessionId: 's', permissionMode: 'read-only', toolCalls: [], messages: [
    { id: 'a', sourceId: 'pa', role: 'assistant', state: 'error', turnId: 'u', timestamp: 100, completedAt: 200,
      blocks: [{ id: 'e', type: 'text', text: '模型连接失败。' }], retry: { timestamp: 210, attempt: 2, maxAttempts: 3 } },
    { id: 'b', sourceId: 'pb', role: 'assistant', state: 'complete', turnId: 'u', timestamp: 300, completedAt: 400, blocks: [] },
  ] }
  const frame = new SessionJournal().update(coding)[0]
  if (frame?.type !== 'snapshot') throw new Error('missing snapshot')
  const context = { module: { exports: {} } }
  runInNewContext(bundled.outputFiles[0]!.text, context)
  type State = { attempts: { retryState: string }[] }
  type Match = { event: { type: string; data: Record<string, unknown> } }
  const { retryDefinition: definition } = context.module.exports as { retryDefinition: {
    match(event: Match['event']): { role: string }; start(context: unknown, match: Match): State;
    update(context: unknown, match: Match): State; buildViewNode(context: unknown): { data: { current: unknown } };
  } }
  const scheduled = frame.records.find(row => row.event.type === 'llm/retry')!
  const started = frame.records.find(row => row.event.type === 'llm/retry-started')!
  expect(definition.match(scheduled.event)).toMatchObject({ role: 'start' })
  let state = definition.start({}, scheduled)
  const start = { ...scheduled, location: { kind: 'step', turn: { status: 'open' }, step: { status: 'open' } } }
  const render = (state: State, match = start) => definition.buildViewNode({ state, start: match, matches: [match], key: 'k', id: 'r' }).data.current
  expect(render(state)).toMatchObject({ retry: 2, retryState: 'scheduled', localDelayUnknown: true, failure: { message: expect.stringContaining('连接失败') } })
  expect(render(state, { ...start, location: { ...start.location, step: { status: 'closed' } } })).toMatchObject({ retryState: 'cancelled' })
  state = definition.update({ state }, started)
  expect(render(state)).toMatchObject({ retryState: 'started' })
})
