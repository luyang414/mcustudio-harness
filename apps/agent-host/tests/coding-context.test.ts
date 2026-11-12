import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseSnapshot } from '@agent-desktop/desktop-protocol'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

it('compacts the real Pi session, preserves visible history and resumes with fresh usage', async () => {
  const root = fixture.temp()
  const agentDir = join(root, '.mcu-desktop', 'agent')
  mkdirSync(agentDir, { recursive: true })
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ compaction: { enabled: false, keepRecentTokens: 100 } }))
  const usage = { input: 1500, output: 30, totalTokens: 1530 }
  const service = await fixture.open(root, [
    { text: 'first reply', usage }, { text: 'second reply', usage }, { text: 'the durable compaction summary' }, { text: 'continued', usage },
  ])
  await service.start()
  await service.prompt('old context '.repeat(350))
  await service.prompt('recent context '.repeat(60))
  const before = service.snapshot().coding!
  expect(before.contextUsage?.tokens).toBeGreaterThan(0)
  const compact = service.compactContext()
  try {
    expect(service.snapshot().coding?.compacting).toBe(true)
    expect(await service.submit('this must not race with compaction')).toEqual({ accepted: false })
    expect(await service.compactContext()).toBe(false)
    expect(await service.createSession()).toBeUndefined()
    expect(await compact).toBe(true)
  } finally { await compact.catch(() => undefined) }
  const after = service.snapshot()
  expect(after.coding?.messages).toEqual(before.messages)
  expect(after.coding?.contextUsage).toEqual({ tokens: null, contextWindow: 8192, percent: null })
  expect(parseSnapshot(after).ok).toBe(true)
  expect(await service.prompt('continue after compaction')).toBe(true)
  expect(service.snapshot().coding?.messages.at(-1)?.blocks[0]).toMatchObject({ text: 'continued' })
  expect(service.snapshot().coding?.contextUsage?.tokens).toBeGreaterThan(0)
})
