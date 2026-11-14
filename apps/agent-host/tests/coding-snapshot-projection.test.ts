import { expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

it('reuses completed message and journal rows on successive Pi streaming updates', async () => {
  const service = await fixture.open(fixture.temp(), [
    { toolCalls: [{ id: 'list', name: 'list_files', arguments: { path: '.' } }] },
    { text: 'first answer', usage: { input: 3, output: 2, totalTokens: 5 } },
    { text: 'second answer', usage: { input: 7, output: 4, totalTokens: 11 } },
  ])
  await service.start()
  await service.prompt('first question')
  const streaming: Array<NonNullable<ReturnType<typeof service.snapshot>['coding']>> = []
  const unsubscribe = service.subscribe(snapshot => {
    if (snapshot.coding?.messages.at(-1)?.state === 'streaming') streaming.push(snapshot.coding)
  })
  try { await service.prompt('second question') } finally { unsubscribe() }
  expect(streaming.length).toBeGreaterThan(1)
  const first = streaming[0]!
  const firstToolResult = first.journal!.records.find(row => row.event.type === 'tool/result')
  expect(firstToolResult?.event.data['turn']).toBe(0)
  for (const next of streaming.slice(1)) {
    expect(next.messages[0]).toBe(first.messages[0])
    expect(next.journal!.records.find(row => row.event.type === 'tool/result')).toBe(firstToolResult)
  }
  const settled = service.snapshot().coding!
  expect(settled.journal!.usage).toMatchObject({ uncachedInputTokens: 10, outputTokens: 6 })
  expect(settled.journal!.records.filter(row => row.event.type === 'turn/end').map(row => row.event.data['turn'])).toEqual([0, 1])
  const durable = await service.codingQuery({ kind: 'history', context: {
    hostInstanceId: 'host', workspaceId: settled.workspaceId, sessionId: settled.sessionId,
  } }, [{ workspaceId: settled.workspaceId, workspaceName: 'Test workspace', workspaceRoot: settled.workspaceRoot }])
  expect(durable.kind).toBe('history')
  if (durable.kind !== 'history') throw new Error('missing durable journal')
  expect(settled.journal!.cursor).toBe(durable.throughSeq)
  expect(settled.journal!.records).toEqual(durable.records)
})
