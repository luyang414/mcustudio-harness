/** Live real-model route shared by E2E specs, CDP drivers and headless evaluations. */
export const opencodeGoModel = {
  providerId: 'opencode-go',
  modelId: 'deepseek-v4.1-flash',
  contextWindow: 1_000_000,
  displayName: 'OpenCode Go',
  api: 'openai-completions',
  baseUrl: 'https://opencode.ai/inference/go/openai/v1',
  reasoningEffort: 'high',
  /** Pi thinking-level map: level → wire value accepted by the Go endpoint. */
  reasoningLevels: { low: 'low', high: 'high', max: 'max' },
} as const

/** User-level preferences for the live route; contains no credential. */
export function opencodeGoPreferences() {
  return {
    defaultModelSelection: {
      providerId: opencodeGoModel.providerId,
      modelId: opencodeGoModel.modelId,
      api: opencodeGoModel.api,
      baseUrl: opencodeGoModel.baseUrl,
      reasoningEffort: opencodeGoModel.reasoningEffort,
    },
    uiModels: {
      overrides: [{
        providerId: opencodeGoModel.providerId,
        modelId: opencodeGoModel.modelId,
        reasoning: opencodeGoModel.reasoningLevels,
      }],
    },
  }
}
