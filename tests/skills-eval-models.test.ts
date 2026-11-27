import { describe, expect, it } from 'vitest'
import { resolveSkillsEvalModel } from '../scripts/skills-eval/models.ts'

describe('skills eval live model presets', () => {
  it('resolves beam-free with high reasoning', () => {
    expect(resolveSkillsEvalModel('beam-free')).toMatchObject({
      providerId: 'opencode-go',
      modelId: 'beam-free',
      baseUrl: 'https://opencode.ai/inference/go/openai/v1',
      reasoningEffort: 'high',
    })
  })

  it('accepts the short aliases and rejects unknown models', () => {
    expect(resolveSkillsEvalModel('deepseek-v4.1-flash')).toMatchObject({ providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash', reasoningEffort: 'high' })
    expect(resolveSkillsEvalModel('deepseek-v4.1-flash-high')).toMatchObject({ modelId: 'deepseek-v4.1-flash', reasoningEffort: 'high' })
    expect(resolveSkillsEvalModel('beam').modelId).toBe('beam-free')
    expect(resolveSkillsEvalModel('hy4').modelId).toBe('hy4-flash-free')
    expect(resolveSkillsEvalModel('iceman')).toMatchObject({ providerId: 'opencode-go', modelId: 'iceman-contributor-free', reasoningEffort: 'high' })
    expect(resolveSkillsEvalModel('free')).toMatchObject({ providerId: 'opencode', modelId: 'deepseek-v4.1-flash-free' })
    expect(() => resolveSkillsEvalModel('bogus')).toThrow(/unknown model/u)
  })
})
