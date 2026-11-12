/** 模型装配：把宿主配置收敛成 Pi 的 ModelRuntime + Model，供 openHostSession 使用。 */

import {
  ModelRuntime,
  type CreateAgentSessionOptions,
} from '@earendil-works/pi-coding-agent'

/** 每百万 token 的单价（USD），与 Pi 的 Model.cost 同口径。 */
export interface ModelPrice {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface ModelProviderConfig {
  providerId: string
  modelId: string
  /** Pi 的 api 标识（如 anthropic-messages / openai-completions）；未知值交由 provider 决定。 */
  api: string
  baseUrl?: string
  apiKey?: string
  displayName?: string
  contextWindow?: number
  maxTokens?: number
  supportsImages?: boolean
  /** 价目；缺省表示“成本未知”，配置了成本预算的契约会因此拒绝装配。 */
  price?: ModelPrice
  /** 进入 AgentRevision 的模型参数快照。 */
  params?: Readonly<Record<string, string | number | boolean>>
}

export interface ModelBinding {
  runtime: ModelRuntime
  model: NonNullable<CreateAgentSessionOptions['model']>
  config: ModelProviderConfig
  /** 价目是否已知；未知时成本恒为 0，不能假装预算生效。 */
  costKnown: boolean
  dispose(): void
}

const DEFAULT_API = 'anthropic-messages'
const DEFAULT_CONTEXT_WINDOW = 128_000
const DEFAULT_MAX_TOKENS = 8_192

function optionalPrice(value: string | undefined, field: string): number | undefined {
  if (value === undefined || value.trim() === '') return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`${field} must be a non-negative number`)
  return parsed
}

function optionalInt(value: string | undefined, field: string, min: number, max: number): number | undefined {
  if (value === undefined || value.trim() === '') return undefined
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${field} must be an integer in [${min}, ${max}]`)
  }
  return parsed
}

/**
 * 从环境读取模型配置：未配置返回 undefined（桌面进入无会话模式）；
 * 只配了一半直接报错，避免“以为在用真模型，其实在跑空会话”。
 */
export function readModelConfig(env: NodeJS.ProcessEnv): ModelProviderConfig | undefined {
  const providerId = env.MCU_MODEL_PROVIDER?.trim() ?? ''
  const modelId = env.MCU_MODEL_ID?.trim() ?? ''
  if (providerId === '' && modelId === '') return undefined
  if (providerId === '' || modelId === '') {
    throw new Error('MCU_MODEL_PROVIDER and MCU_MODEL_ID must be set together')
  }
  const contextWindow = optionalInt(env.MCU_MODEL_CONTEXT_WINDOW, 'MCU_MODEL_CONTEXT_WINDOW', 1_024, 4_000_000)
  const maxTokens = optionalInt(env.MCU_MODEL_MAX_TOKENS, 'MCU_MODEL_MAX_TOKENS', 128, 1_000_000)
  const supportsImages = env.MCU_MODEL_SUPPORTS_IMAGES?.trim()
  if (supportsImages !== undefined && supportsImages !== '' && supportsImages !== '0' && supportsImages !== '1') {
    throw new Error('MCU_MODEL_SUPPORTS_IMAGES must be 0 or 1')
  }
  const baseUrl = env.MCU_MODEL_BASE_URL?.trim()
  const apiKey = env.MCU_MODEL_API_KEY?.trim()
  const displayName = env.MCU_MODEL_NAME?.trim()
  const priceParts = {
    input: optionalPrice(env.MCU_MODEL_PRICE_INPUT, 'MCU_MODEL_PRICE_INPUT'),
    output: optionalPrice(env.MCU_MODEL_PRICE_OUTPUT, 'MCU_MODEL_PRICE_OUTPUT'),
    cacheRead: optionalPrice(env.MCU_MODEL_PRICE_CACHE_READ, 'MCU_MODEL_PRICE_CACHE_READ'),
    cacheWrite: optionalPrice(env.MCU_MODEL_PRICE_CACHE_WRITE, 'MCU_MODEL_PRICE_CACHE_WRITE'),
  }
  const providedPrices = Object.values(priceParts).filter((value) => value !== undefined)
  if (providedPrices.length > 0 && providedPrices.length < 4) {
    // 只配一半价目会算出一个“看起来合理”的错误成本，必须拒绝。
    throw new Error('MCU_MODEL_PRICE_INPUT/OUTPUT/CACHE_READ/CACHE_WRITE must be set together')
  }
  const price = providedPrices.length === 4
    ? {
        input: priceParts.input ?? 0,
        output: priceParts.output ?? 0,
        cacheRead: priceParts.cacheRead ?? 0,
        cacheWrite: priceParts.cacheWrite ?? 0,
      }
    : undefined
  return {
    providerId,
    modelId,
    api: env.MCU_MODEL_API?.trim() || DEFAULT_API,
    ...(baseUrl === undefined || baseUrl === '' ? {} : { baseUrl }),
    ...(apiKey === undefined || apiKey === '' ? {} : { apiKey }),
    ...(displayName === undefined || displayName === '' ? {} : { displayName }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(supportsImages === undefined || supportsImages === '' ? {} : { supportsImages: supportsImages === '1' }),
    ...(price === undefined ? {} : { price }),
  }
}

/**
 * 显式注册 provider：不依赖用户级 pi 配置，模型来源完全由宿主决定。
 * `refreshOnCreate: false` 保证装配过程不发起网络请求。
 */
export async function createModelBinding(config: ModelProviderConfig): Promise<ModelBinding> {
  if (config.baseUrl === undefined || config.baseUrl.trim() === '') {
    // Pi 对自定义模型强制要求 baseUrl；提前报清楚，别让错误埋在 provider 组合里。
    throw new Error('model baseUrl is required: set MCU_MODEL_BASE_URL')
  }
  const runtime = await ModelRuntime.create({ refreshOnCreate: false })
  const name = config.displayName ?? config.modelId
  runtime.registerProvider(config.providerId, {
    name: config.displayName ?? config.providerId,
    ...(config.baseUrl === undefined ? {} : { baseUrl: config.baseUrl }),
    ...(config.apiKey === undefined ? {} : { apiKey: config.apiKey }),
    api: config.api,
    models: [{
      id: config.modelId,
      name,
      api: config.api,
      reasoning: false,
      input: config.supportsImages === true ? ['text', 'image'] : ['text'],
      cost: config.price === undefined
        ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
        : { ...config.price },
      contextWindow: config.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
      maxTokens: config.maxTokens ?? DEFAULT_MAX_TOKENS,
    }],
  })
  const model = runtime.getModel(config.providerId, config.modelId)
  if (model === undefined) {
    throw new Error(`model not registered: ${config.providerId}/${config.modelId}`)
  }
  return {
    runtime,
    model,
    config,
    costKnown: config.price !== undefined,
    dispose: () => {
      // ModelRuntime 没有显式关闭协议；凭据与目录由调用方管理，这里保持幂等空实现。
    },
  }
}
