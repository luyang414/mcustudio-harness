import { thinkingLevelsOf } from '@agent-desktop/runtime-pi'
/** 运行中发送消息的队列：镜像 Pi followUp/steer，DSH 队列条据此渲染并提供编辑/删除/插话。 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCodingService } from '../src/coding-service.ts'
import { createFakeModel, type FakeModelHandle } from '../../../packages/runtime-pi/tests/fake-provider.ts'
import { parseHostFrame } from '@agent-desktop/desktop-protocol'
import { sessionFileFor } from '../src/coding-session-catalog.ts'

const roots: string[] = []
const models: FakeModelHandle[] = []

afterEach(() => {
  for (const model of models.splice(0)) model.dispose()
  for (const root of roots.splice(0)) {
    try { rmSync(root, { recursive: true, force: true }) } catch { /* 宿主删除保护可能拦截 */ }
  }
})

async function waitFor(assertion: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (assertion()) return
    await new Promise((done) => setTimeout(done, 10))
  }
  throw new Error('timed out waiting for condition')
}

async function runningService(withPromptTemplate = false) {
  const root = mkdtempSync(join(tmpdir(), 'mcu-coding-queue-'))
  roots.push(root)
  if (withPromptTemplate) {
    mkdirSync(join(root, '.pi', 'prompts'), { recursive: true })
    writeFileSync(join(root, '.pi', 'prompts', 'queued.md'), 'Expanded $1')
  }
  // 第一轮会一直挂着（waitForAbort），制造运行中状态以便排队后续消息。
  const fake = await createFakeModel([{ text: '工作中', waitForAbort: true }])
  models.push(fake)
  const config = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
  const service = createCodingService({ workspaceRoot: root, sessionId: 'queue-session', runId: 'run-queue', model: config }, {}, {
    createModel: async () => ({ runtime: fake.runtime, model: fake.model, config, costKnown: true, thinkingLevels: thinkingLevelsOf(fake.model), dispose: () => undefined }),
  })
  await service.start()
  void service.prompt('先做一件事')
  await waitFor(() => service.snapshot().runState === 'running')
  return service
}

describe('运行中队列', () => {
  it('从真实 Pi journal 恢复失败队列记录；确认只持久化回执，不重发或改变当前队列', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-queue-restart-'))
    roots.push(root)
    const file = sessionFileFor(join(root, '.mcu-desktop', 'agent'), 'queue-restart')
    mkdirSync(join(root, '.mcu-desktop', 'agent', 'sessions'), { recursive: true })
    const recovery = { id: 'failed-rebuild', revision: 3, status: 'failed', createdAt: 1, operation: 'edit',
      original: [{ id: 'original', text: 'original queue message', lane: 'follow-up' }],
      items: [{ id: 'original', text: 'edited queue message', lane: 'follow-up', status: 'restored' }] }
    writeFileSync(file, [
      { type: 'session', version: 3, id: 'queue-restart', timestamp: '2026-11-13T00:00:00Z', cwd: root },
      { type: 'message', id: 'm1', parentId: null, timestamp: '2026-11-13T00:00:00Z', message: { role: 'user', content: 'previous prompt', timestamp: 1 } },
      { type: 'custom', id: 'recovery-entry', parentId: 'm1', timestamp: '2026-11-13T00:00:01Z', customType: 'desktop.queue-recovery', data: recovery },
    ].map(row => JSON.stringify(row)).join('\n') + '\n')
    const fake = await createFakeModel([{ text: 'running', waitForAbort: true }])
    models.push(fake)
    const config = { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' } as const
    const create = () => createCodingService({ workspaceRoot: root, sessionId: 'queue-restart', runId: 'restart-run', model: config }, {}, {
      createModel: async () => ({ runtime: fake.runtime, model: fake.model, config, costKnown: true, thinkingLevels: thinkingLevelsOf(fake.model), dispose: () => undefined }),
    })
    const first = create()
    await first.start()
    try {
      expect(first.snapshot().coding?.queue?.recovery).toMatchObject({ id: 'failed-rebuild', revision: 4, status: 'failed', original: recovery.original,
        items: [{ text: 'edited queue message', status: 'delivery-unknown' }] })
      expect(first.snapshot().coding?.queue?.items).toEqual([])
      void first.prompt('new active prompt')
      await waitFor(() => first.snapshot().runState === 'running')
      expect((await first.submit('actually present', undefined, 'queue')).accepted).toBe(true)
      const actual = first.snapshot().coding!.queue!.items
      expect(actual.map(item => item.text)).toEqual(['actually present'])
      expect(first.acknowledgeQueueRecovery).toBeTypeOf('function')
      const acknowledge = first.acknowledgeQueueRecovery!
      expect(await acknowledge({ recoveryId: 'failed-rebuild', revision: 3 })).toBe(false)
      expect(await acknowledge({ recoveryId: 'failed-rebuild', revision: 4 })).toBe(true)
      expect(first.snapshot().coding?.queue?.items).toEqual(actual)
      expect(first.snapshot().coding?.queue?.recovery).toMatchObject({ revision: 5, acknowledgedAt: expect.any(Number), items: [{ status: 'delivery-unknown' }] })
      const metadata = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { type: string; customType?: string; data?: unknown })
        .filter(row => row.type === 'custom' && row.customType === 'desktop.queue-recovery')
      expect(metadata.at(-1)?.data).toMatchObject({ revision: 5, acknowledgedAt: expect.any(Number), original: recovery.original })
    } finally { await first.abort(); await first.dispose() }
    const second = create()
    await second.start()
    try {
      expect(second.snapshot().coding?.queue?.items).toEqual([])
      expect(second.snapshot().coding?.queue?.recovery).toMatchObject({ revision: 6, status: 'failed', original: recovery.original,
        items: [{ text: 'edited queue message', status: 'delivery-unknown' }] })
      expect(second.snapshot().coding?.queue?.recovery?.acknowledgedAt).toBeUndefined()
    } finally { await second.dispose() }
  })
  it('编辑后镜像 Pi 实际展开的队列文本', async () => {
    const service = await runningService(true)
    try {
      await service.submit('original', undefined, 'queue')
      const item = service.snapshot().coding!.queue!.items[0]!
      expect(await service.updateQueue(item.id, { type: 'edit', text: '/queued replacement' })).toEqual({ accepted: true })
      expect(service.snapshot().coding!.queue!.items.map(row => row.text)).toEqual(['Expanded replacement'])
    } finally {
      await service.abort()
      await service.dispose()
    }
  })

  it('运行中提交的消息进入队列镜像，编辑/删除/插话生效', async () => {
    const service = await runningService()
    try {
      // 运行中发送两条 → 进入 follow-up 队列。
      expect((await service.submit('排队一', undefined, 'queue')).accepted).toBe(true)
      expect((await service.submit('排队二', undefined, 'queue')).accepted).toBe(true)
      await waitFor(() => (service.snapshot().coding?.queue?.items.length ?? 0) === 2)

      const items = service.snapshot().coding!.queue!.items
      expect(items.map((item) => item.text)).toEqual(['排队一', '排队二'])
      expect(items.every((item) => item.lane === 'follow-up')).toBe(true)
      const first = items[0]!
      const second = items[1]!
      const visibleQueueStates: string[][] = []
      service.subscribe(view => {
        visibleQueueStates.push((view.coding?.queue?.items ?? []).map(item => item.text))
      })
      visibleQueueStates.length = 0

      // 编辑第一条：文本更新，条数不变。
      expect(await service.updateQueue(first.id, { type: 'edit', text: '排队一改' })).toEqual({ accepted: true })
      expect(visibleQueueStates).not.toContainEqual(['排队二'])
      expect(visibleQueueStates.every(state => (
        (state.length === 2 && state[0] === '排队一' && state[1] === '排队二')
        || (state.length === 2 && state[0] === '排队一改' && state[1] === '排队二')
      ))).toBe(true)
      await waitFor(() => (service.snapshot().coding?.queue?.items ?? []).some((item) => item.text === '排队一改'))
      expect(service.snapshot().coding!.queue!.items.length).toBe(2)

      // 删除第二条：只剩一条。
      expect(await service.updateQueue(second.id, { type: 'remove' })).toEqual({ accepted: true })
      await waitFor(() => (service.snapshot().coding?.queue?.items.length ?? 0) === 1)
      expect(service.snapshot().coding!.queue!.items[0]!.text).toBe('排队一改')

      // 对不存在的 id：返回 not-found。
      expect(await service.updateQueue('missing', { type: 'remove' })).toEqual({ code: 'session/queue-item-not-found' })

      // 插话：运行中把剩余这条改投 steering 通道（提前送达），队列镜像对应变化。
      const only = service.snapshot().coding!.queue!.items[0]!
      expect(await service.updateQueue(only.id, { type: 'steer' })).toEqual({ accepted: true })
      await waitFor(() => (service.snapshot().coding?.queue?.items ?? []).every((item) => item.lane === 'steer')
        || (service.snapshot().coding?.queue?.items.length ?? 0) === 0)
    } finally {
      await service.abort()
      await service.dispose()
    }
  })

  it('长排队消息仍能通过 Host 快照协议解析', async () => {
    const service = await runningService()
    try {
      const text = 'x'.repeat(500)
      expect((await service.submit(text, undefined, 'queue')).accepted).toBe(true)
      await waitFor(() => service.snapshot().coding?.queue?.items.some(item => item.text === text) === true)

      const frame = parseHostFrame({ t: 'event', hostInstanceId: 'host-queue', seq: 1, snapshot: service.snapshot() })
      expect(frame.ok).toBe(true)
      expect(service.snapshot().coding?.queue?.items[0]?.id.length).toBeLessThanOrEqual(200)
    } finally {
      await service.abort()
      await service.dispose()
    }
  })

  it('并发编辑与删除按顺序应用且不丢失队列项', async () => {
    const service = await runningService()
    try {
      await service.submit('并发队列一', undefined, 'queue')
      await service.submit('并发队列二', undefined, 'queue')
      await waitFor(() => service.snapshot().coding?.queue?.items.length === 2)
      const [first, second] = service.snapshot().coding!.queue!.items

      const results = await Promise.all([
        service.updateQueue(first!.id, { type: 'edit', text: '并发队列一已编辑' }),
        service.updateQueue(second!.id, { type: 'remove' }),
      ])

      expect(results).toEqual([{ accepted: true }, { accepted: true }])
      await waitFor(() => service.snapshot().coding?.queue?.items.length === 1
        && service.snapshot().coding?.queue?.items[0]?.text === '并发队列一已编辑')
    } finally {
      await service.abort()
      await service.dispose()
    }
  })
})
