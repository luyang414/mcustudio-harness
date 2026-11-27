import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createModelBinding } from '../packages/runtime-pi/src/index.ts'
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
    expect(resolveSkillsEvalModel('free')).toMatchObject({ providerId: 'opencode', modelId: 'deepseek-v4.1-flash-free' })
    expect(() => resolveSkillsEvalModel('bogus')).toThrow(/unknown model/u)
  })

  it('resolves the local Magpie gateway and per-model overrides', () => {
    expect(resolveSkillsEvalModel('magpie')).toMatchObject({
      providerId: 'magpie',
      modelId: 'workbuddy/deepseek-v4.1-flash',
      baseUrl: 'http://127.0.0.1:3425/v1',
      apiKey: 'magpie',
      api: 'openai-completions',
    })
    expect(resolveSkillsEvalModel('magpie:workbuddy/hy4flash-free')).toMatchObject({
      providerId: 'magpie',
      modelId: 'workbuddy/hy4flash-free',
    })
    expect(resolveSkillsEvalModel('magpie', { modelId: 'workbuddy/glm-5.3', baseUrl: 'http://127.0.0.1:4000/v1', apiKey: 'local' })).toMatchObject({
      providerId: 'magpie',
      modelId: 'workbuddy/glm-5.3',
      baseUrl: 'http://127.0.0.1:4000/v1',
      apiKey: 'local',
    })
    expect(() => resolveSkillsEvalModel('magpie:')).toThrow(/must not be empty/u)
  })

  it('registers the local Magpie route without network access', async () => {
    const root = mkdtempSync(join(tmpdir(), 'skills-eval-magpie-'))
    try {
      const binding = await createModelBinding(resolveSkillsEvalModel('magpie:workbuddy/hy4flash-free'), { agentDir: root })
      expect(binding.model).toMatchObject({
        provider: 'magpie',
        id: 'workbuddy/hy4flash-free',
        baseUrl: 'http://127.0.0.1:3425/v1',
        api: 'openai-completions',
      })
      expect(binding.model.contextWindow).toBe(128_000)
      expect((await binding.runtime.listCredentials()).some(row => row.providerId === 'magpie')).toBe(true)
      binding.dispose()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
