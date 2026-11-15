import { expect, it } from 'vitest'
import { carrySkills } from '../src/skill-carryover.ts'

const withSummary = [
  { role: 'compactionSummary', summary: 's', tokensBefore: 1, timestamp: 7 },
] as never

it('05′ 超预算的 Skill 正文不再静默跳过，明确给出重读指引', () => {
  const loaded = [{ name: 'huge', version: 'v1' }]
  const result = carrySkills(withSummary, loaded, () => 'X'.repeat(20_000)) as Array<{ role: string; content: string }>
  expect(result.length).toBeGreaterThan(1)
  const text = JSON.stringify(result)
  expect(text).toContain('omitted from this compaction carryover')
  expect(text).toContain('read_skill')
  expect(text).not.toContain('X'.repeat(100))
})

it('05′ 预算内的正文仍完整续接，不产生省略提示', () => {
  const loaded = [{ name: 'small', version: 'v1' }]
  const result = carrySkills(withSummary, loaded, () => 'FOLLOW_SMALL_SKILL') as Array<{ role: string; content: string }>
  const text = JSON.stringify(result)
  expect(text).toContain('FOLLOW_SMALL_SKILL')
  expect(text).not.toContain('omitted from this compaction carryover')
})

it('05′ 没有压缩摘要时不续接', () => {
  const result = carrySkills([{ role: 'user', content: 'hi' }] as never,
    [{ name: 'small', version: 'v1' }], () => 'FOLLOW_SMALL_SKILL')
  expect(result).toHaveLength(1)
})
