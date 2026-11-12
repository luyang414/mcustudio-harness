import { expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()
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
