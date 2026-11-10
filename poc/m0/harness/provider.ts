import type { Model } from '@earendil-works/pi-coding-agent'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { loadEnv, requireEnv } from './env.ts'

loadEnv()

export interface ProviderHandle {
  runtime: ModelRuntime
  model: Model<string>
}

/** 注册 Command Go（Anthropic Messages 协议）为自定义 provider。 */
export async function createCommandGoProvider(
  overrides: { contextWindow?: number; maxTokens?: number } = {},
): Promise<ProviderHandle> {
  const runtime = await ModelRuntime.create()
  const modelId = process.env.COMMAND_GO_MODEL ?? 'claude-sonnet-5-5'
  runtime.registerProvider('command-go', {
    name: 'Command Go',
    baseUrl: requireEnv('COMMAND_GO_BASE_URL'),
    apiKey: requireEnv('COMMAND_GO_API_KEY'),
    api: 'anthropic-messages',
    models: [
      {
        id: modelId,
        name: `Command Go / ${modelId}`,
        api: 'anthropic-messages',
        reasoning: false,
        input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        contextWindow: overrides.contextWindow ?? 200_000,
        maxTokens: overrides.maxTokens ?? 8192,
      },
    ],
  })
  const model = runtime.getModel('command-go', modelId)
  if (!model) throw new Error(`provider registration failed: command-go/${modelId}`)
  return { runtime, model }
}
