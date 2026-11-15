import { expect, it } from 'vitest'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SemanticEventStore } from '@agent-desktop/event-store'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

it('审核 P2-2：MCU_PREFERENCE_DIR 落在工作区内时不写证据密钥', async () => {
  const root = fixture.temp()
  const preferences = join(root, 'global-prefs')
  mkdirSync(preferences, { recursive: true })
  const service = await fixture.open(root, [{ text: 'ok' }], { env: { MCU_PREFERENCE_DIR: preferences } })
  await service.start()
  await service.prompt('hello')
  expect(existsSync(join(preferences, '.request-evidence-key'))).toBe(false)
})

it('只发布最终结算：模型错误和输出截断后仍可继续同一会话', async () => {
  const service = await fixture.open(fixture.temp(), [
    { errorMessage: 'Invalid request.' },
    { text: 'partial', stopReason: 'length' },
    { text: 'next turn succeeded' },
  ])
  await service.start()
  const ids = new Set<string>()
  for (const [outcome, stopReason] of [['failed', 'error'], ['truncated', 'length'], ['completed', 'stop']] as const) {
    await service.prompt(outcome)
    const snapshot = service.snapshot()
    expect(snapshot.runState).toBe('idle')
    expect(snapshot.coding?.settlement).toMatchObject({ outcome, stopReason, turnId: expect.any(String) })
    ids.add(snapshot.coding!.settlement!.turnId)
  }
  expect(ids.size).toBe(3)
})

it('显式停止结算为取消', async () => {
  const service = await fixture.open(fixture.temp(), [{ text: 'partial', waitForAbort: true }])
  await service.start()
  const running = service.prompt('stop this turn')
  await expect.poll(() => service.snapshot().coding?.streamingText).toBe('partial')
  expect(await service.abort()).toBe(true)
  await running
  expect(service.snapshot().coding?.settlement?.outcome).toBe('cancelled')
})
it('只投影 provider 的完整计费桶，全零占位与矛盾总数保持未知', async () => {
  const service = await fixture.open(fixture.temp(), [
    { text: 'provider omitted usage' },
    { text: 'measured', usage: { input: 100, output: 20, cacheRead: 40, cacheWrite: 0, totalTokens: 160 } },
    { text: 'inconsistent', usage: { input: 100, output: 20, totalTokens: 999 } },
  ])
  await service.start()
  await service.prompt('unknown')
  expect(service.snapshot().coding!.messages.at(-1)).not.toHaveProperty('usage')
  await service.prompt('measured')
  expect(service.snapshot().coding!.messages.at(-1)!.usage).toEqual({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 40, cacheWriteTokens: 0, totalTokens: 160 })
  await service.prompt('inconsistent')
  expect(service.snapshot().coding!.messages.at(-1)).not.toHaveProperty('usage')
})

it('真实 Pi 会话写入模型尝试与工具计时语义事件', async () => {
  const root = fixture.temp()
  writeFileSync(join(root, 'a.txt'), 'hello\n', 'utf8')
  const service = await fixture.open(root, [
    { toolCalls: [{ id: 'call-1', name: 'read_file', arguments: { path: 'a.txt' } }] },
    { text: 'done' },
  ])
  await service.start()
  expect(await service.prompt('read the file')).toBe(true)

  const store = SemanticEventStore.open(join(root, '.mcu-desktop', 'events'))
  const events = store.read('test-session')
  const types = events.map(event => event.type)
  expect(types.filter(type => type === 'turn.started')).toHaveLength(1)
  expect(types.filter(type => type === 'turn.completed')).toHaveLength(1)
  expect(types).toContain('model.attempt.started')
  expect(types).toContain('model.attempt.ended')
  expect(types).toContain('tool.call')
  expect(types).toContain('tool.result')
  const claimed = events.filter(event => event.type === 'model.attempt.ended')
  expect(claimed.length).toBeGreaterThanOrEqual(1)
  for (const event of claimed) {
    const payload = event.payload as Record<string, unknown>
    expect(typeof payload['attemptId']).toBe('string')
    expect(typeof payload['endedAt']).toBe('string')
    expect(payload['status']).toBe('completed')
  }
})

it('多次提交和目标续跑有独立循环，续跑归属同一 Host 轮且只结算一次', async () => {
  const root = fixture.temp()
  const service = await fixture.open(root, [
    { text: 'first turn' },
    { text: 'goal progress' },
    { toolCalls: [{ id: 'goal-complete', name: 'update_goal', arguments: { status: 'complete' } }] },
    { text: 'goal finished' },
  ])
  await service.start()
  await service.prompt('first')
  const first = service.snapshot().coding!.settlement!.turnId
  const ref = await service.goalCreate('finish goal')
  expect(ref).toBeDefined()
  const completed = new Set<string>()
  const unsubscribe = service.subscribe(snapshot => {
    const id = snapshot.coding?.settlement?.turnId
    if (id !== undefined && id !== first) completed.add(id)
  })
  try {
    expect(await service.startGoal(ref!)).toBe(true)
    await expect.poll(() => service.snapshot().coding?.settlement?.turnId).not.toBe(first)
    await expect.poll(() => completed.size).toBe(1)
    const second = service.snapshot().coding!.settlement!.turnId
    const events = SemanticEventStore.open(join(root, '.mcu-desktop', 'events')).read('test-session')
    const attempts = events.filter(row => row.type === 'model.attempt.started').map(row => row.payload as Record<string, unknown>)
    expect(attempts.map(row => row['turnId'])).toEqual([first, second, second, second])
    expect(new Set(attempts.map(row => row['cycleId'])).size).toBe(3)
    expect(new Set(attempts.map(row => row['attemptId'])).size).toBe(4)
    expect(events.filter(row => row.type === 'turn.completed')).toHaveLength(2)
    expect(service.goalGet()?.phase).toBe('complete')
  } finally { unsubscribe() }
})
