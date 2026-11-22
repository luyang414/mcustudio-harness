import { expect, it } from 'vitest'
import { opencodeGoModel, opencodeGoPreferences } from '../src/opencode-go.js'

it('records the live OpenCode Go route with high reasoning', () => {
  expect(opencodeGoModel).toMatchObject({
    providerId: 'opencode-go',
    modelId: 'deepseek-v4.1-flash',
    contextWindow: 1_000_000,
    api: 'openai-completions',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    reasoningEffort: 'high',
  })
  const preferences = opencodeGoPreferences()
  expect(preferences.defaultModelSelection.reasoningEffort).toBe('high')
  expect(preferences.uiModels.overrides[0]?.reasoning).toEqual({ low: 'low', high: 'high', max: 'max' })
  expect(JSON.stringify(preferences)).not.toMatch(/apiKey|api_key|secret/u)
})
