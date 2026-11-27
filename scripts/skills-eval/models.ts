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
  iceman: {
    providerId: 'opencode-go',
    modelId: 'iceman-contributor-free',
    api: 'openai-completions',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    displayName: 'Iceman Contributor Free',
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
  iceman: 'iceman',
  'iceman-contributor-free': 'iceman',
  free: 'free',
  'deepseek-v4.1-flash-free': 'free',
}

export function resolveSkillsEvalModel(name: string): ModelProviderConfig {
  const key = aliases[name]
  if (key === undefined) throw new Error(`unknown model ${JSON.stringify(name)}; use go/deepseek-v4.1-flash-high, beam-free, hy4-flash-free, iceman-contributor-free, or free`)
  return { ...SKILLS_EVAL_MODELS[key] }
}
