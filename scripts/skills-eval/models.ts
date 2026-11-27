import type { ModelProviderConfig } from '../../packages/runtime-pi/src/index.ts'

const thinkingLevels = { low: 'low', high: 'high', max: 'max' } as const

/** Fixed live routes; callers must still pass --authorize-live and an explicit user approval. */
export const SKILLS_EVAL_MODELS = {
  go: {
    providerId: 'opencode-go',
    modelId: 'deepseek-v4.1-flash',
    api: 'openai-completions',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    displayName: 'OpenCode Go',
    reasoning: true,
    thinkingLevels,
    reasoningEffort: 'high',
  },
  beam: {
    providerId: 'opencode-go',
    modelId: 'beam-free',
    api: 'openai-completions',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    displayName: 'Beam Free',
    reasoning: true,
    thinkingLevels,
    reasoningEffort: 'high',
  },
  hy4: {
    providerId: 'opencode-go',
    modelId: 'hy4-flash-free',
    api: 'openai-completions',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    displayName: 'HY4 Flash Free',
    reasoning: true,
    thinkingLevels,
    reasoningEffort: 'high',
  },
  free: {
    providerId: 'opencode',
    modelId: 'deepseek-v4.1-flash-free',
    api: 'openai-completions',
    baseUrl: 'https://opencode.ai/inference/openai/v1',
    displayName: 'OpenCode Zen DeepSeek V4.1 Flash Free',
    reasoning: true,
    thinkingLevels,
    reasoningEffort: 'high',
  },
  magpie: {
    providerId: 'magpie',
    modelId: 'workbuddy/deepseek-v4.1-flash',
    api: 'openai-completions',
    baseUrl: 'http://127.0.0.1:3425/v1',
    apiKey: 'magpie',
    displayName: 'Magpie local gateway',
    reasoning: true,
    thinkingLevels,
    reasoningEffort: 'high',
  },
} as const satisfies Record<string, ModelProviderConfig>

const aliases: Record<string, keyof typeof SKILLS_EVAL_MODELS> = {
  go: 'go',
  'go-high': 'go',
  'deepseek-v4.1-flash': 'go',
  'deepseek-v4.1-flash-high': 'go',
  beam: 'beam',
  'beam-free': 'beam',
  hy4: 'hy4',
  'hy4-flash-free': 'hy4',
  free: 'free',
  'deepseek-v4.1-flash-free': 'free',
  magpie: 'magpie',
}

export interface SkillsEvalModelOverrides {
  readonly modelId?: string
  readonly baseUrl?: string
  readonly apiKey?: string
}

export function resolveSkillsEvalModel(name: string, overrides: SkillsEvalModelOverrides = {}): ModelProviderConfig {
  const magpieModel = name.startsWith('magpie:') ? name.slice('magpie:'.length) : undefined
  if (magpieModel === '') throw new Error('magpie model id must not be empty')
  const key = aliases[magpieModel === undefined ? name : 'magpie']
  if (key === undefined) {
    throw new Error(`unknown model ${JSON.stringify(name)}; use go/deepseek-v4.1-flash-high, beam-free, hy4-flash-free, free, or magpie[:<provider/model>]`)
  }
  const model: ModelProviderConfig = { ...SKILLS_EVAL_MODELS[key] }
  if (magpieModel !== undefined) model.modelId = magpieModel
  if (overrides.modelId !== undefined) model.modelId = overrides.modelId
  if (overrides.baseUrl !== undefined) model.baseUrl = overrides.baseUrl
  if (overrides.apiKey !== undefined) model.apiKey = overrides.apiKey
  return model
}
