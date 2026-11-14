import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { SessionJournal } from '../../desktop/renderer/src/adapters/desktop-client/projection.ts'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

it('真实 Pi 连接失败自动重试：可见错误、记录精确次数，重开恢复且增量轨迹相同', async () => {
  const root = fixture.temp()
  const agentDir = join(root, '.mcu-desktop/agent')
  mkdirSync(agentDir, { recursive: true })
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ retry: { enabled: true, maxRetries: 3, baseDelayMs: 20 } }))
  const service = await fixture.open(root, [{ errorMessage: 'Connection error.' }, { errorMessage: 'Connection error.' }, { text: 'recovered' }])
  await service.start()
  const journal = new SessionJournal()
  const records: unknown[] = []
  const errors: unknown[] = []
  const unsubscribe = service.subscribe(() => {
    const coding = service.snapshot().coding
    if (coding === undefined) return
    try {
      for (const frame of journal.update(coding)) {
        if (frame.type === 'snapshot') records.push(...frame.records)
        if (frame.type === 'event') records.push(frame)
      }
    } catch (error) { errors.push(error) }
  })
  await service.prompt('recover from a transient connection failure')
  unsubscribe()
  expect(errors).toEqual([])
  const coding = service.snapshot().coding!
  const failed = coding.messages.filter(row => row.state === 'error')
  expect(failed).toHaveLength(2)
  expect(failed.map(row => row.retry?.attempt)).toEqual([1, 2])
  expect(failed.every(row => row.retry?.delayMs !== undefined)).toBe(true)
  expect(failed.every(row => JSON.stringify(row.blocks).includes('连接失败'))).toBe(true)
  const final = new SessionJournal().update(coding)[0]
  if (final?.type !== 'snapshot') throw new Error('missing snapshot')
  expect(records).toEqual(final.records)
  expect(final.records.filter(row => row.event.type === 'llm/retry')).toHaveLength(2)
  expect(final.records.filter(row => row.event.type === 'llm/retry-started')).toHaveLength(2)
  expect(service.snapshot().coding?.settlement).toMatchObject({ outcome: 'completed', stopReason: 'stop' })
  await service.dispose()
  const reopened = await fixture.open(root)
  await reopened.start()
  expect(reopened.snapshot().coding?.messages).toEqual(coding.messages)
})
