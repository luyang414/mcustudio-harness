import { describe, expect, it } from 'vitest'
import { suiteCases } from '../scripts/skills-eval/live-suite.ts'

describe('skills eval live suite selection', () => {
  it('selects the complete L3 corpus', () => {
    expect(suiteCases('l3a-positive')).toHaveLength(30)
    expect(suiteCases('l3a-negative')).toHaveLength(60)
    expect(suiteCases('l3b')).toHaveLength(35)
    expect(suiteCases('l3c')).toHaveLength(10)
    expect(suiteCases('l3d')).toHaveLength(5)
    expect(['l3a-positive', 'l3a-negative', 'l3b', 'l3c', 'l3d'].flatMap(suite => suiteCases(suite as never)).length).toBe(140)
  })
})
