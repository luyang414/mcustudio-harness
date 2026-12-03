/** 模型装配：把宿主配置收敛成 Pi 的 ModelRuntime + Model，供 openHostSession 使用。 */

import {
  ModelRuntime,
  getAgentDir,
  type CreateAgentSessionOptions,
} from '@earendil-works/pi-coding-agent'

import { join } from 'node:path'

/** Pi 的默认 agent 目录（`PI_AGENT_DIR` 或 `~/.pi/agent`），用于全局提示词模板。 */
export function defaultAgentDir(): string {
  return getAgentDir()
}

/** 每百万 token 的单价（USD），与 Pi 的 Model.cost 同口径。 */
export interface ModelPrice {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface ModelMetadataOverride {
  readonly name?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  readonly vision?: boolean
  readonly reasoning?: false | Readonly<Record<string, string>>
}

export interface ModelProviderConfig {
  providerId: string
  modelId: string
  /** Pi 的 API 标识（如 anthropic-messages / openai-completions），缺省沿用目录模型的协议。 */
  api?: string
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
  /** 模型是否支持推理（缺省沿用 Pi 目录判定）。 */
  reasoning?: boolean
  /** 覆盖推理等级映射（等级 → 供应商取值；null 表示该等级不可用）。 */
  thinkingLevels?: Record<string, string | null>
  /** 选定的推理等级（重开会话时恢复）。 */
  reasoningEffort?: string
  /** Desktop settings; changes catalog metadata without creating a new route. */
  metadataOverride?: ModelMetadataOverride
}

export interface ModelBinding {
  runtime: ModelRuntime
  model: NonNullable<CreateAgentSessionOptions['model']>
  /** Catalog model with launch-time settings, before local model overrides. */
  baseModel?: NonNullable<CreateAgentSessionOptions['model']>
  config: ModelProviderConfig
  /** 价目是否已知；未知时成本恒为 0，不能假装预算生效。 */
  costKnown: boolean
  /** 模型真实支持的推理等级（来自 Pi 的 thinkingLevelMap）；无推理能力时为空。 */
  thinkingLevels: readonly string[]
  /** 由模型身份和支持的档位决定的默认推理等级。 */
  defaultEffort?: string
  dispose(): void
}

/**
 * DeepSeek V4.1 Flash 支持 high 时默认用 high。通用默认值为 medium 或首个支持的档位。
 */
export function defaultEffortOf(levels: readonly string[], modelId?: string): string | undefined {
  if (modelId === 'deepseek/deepseek-v4.1-flash' && levels.includes('high')) return 'high'
  return levels.includes('medium') ? 'medium' : levels[0]
}

/** 从 Pi 模型的 thinkingLevelMap 推导可用的推理等级（值非 null 的等级为其可选值）。 */
export function thinkingLevelsOf(model: { reasoning?: boolean; thinkingLevelMap?: Record<string, string | null | undefined> | null } | undefined): readonly string[] {
  if (model === undefined || model.reasoning !== true) return []
  const map = model.thinkingLevelMap
  if (map === null || map === undefined) {
    // 有推理能力但未声明映射：Pi 支持标准思考等级（常见 off..high 之外的判定交给 Pi）。
    return ['minimal', 'low', 'medium', 'high']
  }
  return Object.entries(map).flatMap(([level, value]) => (value === null || value === undefined ? [] : [level]))
}

type ChatModel = ModelBinding['model']

export function applyModelMetadata(model: ChatModel, override: ModelMetadataOverride | undefined): ChatModel {
  if (override === undefined) return model
  const { name, contextWindow, maxTokens, vision, reasoning } = override
  const context = contextWindow ?? model.contextWindow
  return {
    ...model,
    ...(name === undefined ? {} : { name }),
    contextWindow: context,
    ...(maxTokens === undefined && contextWindow === undefined ? {} : { maxTokens: Math.min(maxTokens ?? model.maxTokens, context) }),
    ...(vision === undefined ? {} : { input: vision ? ['text', 'image'] : ['text'] }),
    ...(reasoning === undefined ? {} : {
      reasoning: reasoning !== false,
      ...(reasoning === false ? {} : { thinkingLevelMap: {
        off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null, ...reasoning,
      } }),
    }),
  }
}

/** Replace only metadata, preserving the provider runtime, credentials, and route. */
export function reconfigureModelMetadata(binding: ModelBinding, override: ModelMetadataOverride | undefined): ModelBinding {
  const baseModel = binding.baseModel ?? binding.model
  const model = applyModelMetadata(baseModel, override)
  const { metadataOverride: _old, ...config } = binding.config
  const { defaultEffort: _previous, ...rest } = binding
  const thinkingLevels = thinkingLevelsOf(model)
  const defaultEffort = defaultEffortOf(thinkingLevels, model.id)
  return { ...rest, baseModel, model, config: override === undefined ? config : { ...config, metadataOverride: override },
    thinkingLevels, ...(defaultEffort === undefined ? {} : { defaultEffort }) }
}

const DEFAULT_API = 'anthropic-messages'
const DEFAULT_CONTEXT_WINDOW = 128_000
const DEFAULT_MAX_TOKENS = 8_192

/** 回环自定义服务器按产品约定不校验 key（见 providers.ts），Pi 的 prompt 却仍要求存在凭据对象。 */
function isLoopbackBaseUrl(baseUrl: string | undefined): boolean {
  if (baseUrl === undefined || baseUrl.trim() === '') return false
  try {
    const host = new URL(baseUrl).hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0' || host.endsWith('.localhost')
  } catch {
    return false
  }
}

/** 非机密占位值：仅让 Pi 的凭据门通过，不进入日志、快照或导出。 */
const LOOPBACK_PLACEHOLDER_API_KEY = 'loopback'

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
  const api = env.MCU_MODEL_API?.trim()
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
    ...(api === undefined || api === '' ? {} : { api }),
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
 * 装配一个模型绑定。优先使用 Pi 真实目录（内置 provider 或 models.json 的自定义项），
 * 让 reasoning / thinkingLevelMap 等能力如实反映；仅当配置要求覆盖（自定义 baseUrl/api）
 * 时才注册 provider。`refreshOnCreate:false` 保证装配过程不发起网络请求。
 */
export async function createModelBinding(config: ModelProviderConfig, opts: { agentDir?: string } = {}): Promise<ModelBinding> {
  const agentDir = opts.agentDir ?? getAgentDir()
  const runtime = await ModelRuntime.create({
    refreshOnCreate: false,
    authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'),
  })
  const existing = runtime.getProvider(config.providerId)
  const existingModel = existing === undefined ? undefined : runtime.getModel(config.providerId, config.modelId)
  // 已有真实模型（内置或 models.json）且未要求改变路由（baseUrl/api 与现状一致）时，直接用真实目录，
  // 保留其 reasoning / thinkingLevelMap 与 auth.json 凭据关联；只有真正覆盖时才重新注册。
  const baseUrlOverride = config.baseUrl !== undefined && config.baseUrl.trim() !== ''
    && config.baseUrl.replace(/\/+$/u, '') !== (existingModel?.baseUrl ?? existing?.baseUrl ?? '').replace(/\/+$/u, '')
  const apiOverride = config.api !== undefined && existingModel !== undefined && config.api !== existingModel.api
  const needsRegister = existingModel === undefined || baseUrlOverride || apiOverride
  if (needsRegister) {
    const name = config.displayName ?? config.modelId
    const reasoning = config.reasoning ?? existingModel?.reasoning ?? false
    // 只覆盖地址时，仍沿用目录模型的协议。
    const api = config.api ?? existingModel?.api ?? DEFAULT_API
    runtime.registerProvider(config.providerId, {
      name: config.displayName ?? existing?.name ?? config.providerId,
      ...(config.baseUrl === undefined ? {} : { baseUrl: config.baseUrl }),
      api,
      models: [{
        id: config.modelId,
        name,
        api,
        reasoning,
        ...(config.thinkingLevels === undefined ? {} : { thinkingLevelMap: config.thinkingLevels }),
        input: config.supportsImages === true ? ['text', 'image'] : ['text'],
        cost: config.price === undefined
          ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
          : { ...config.price },
        contextWindow: config.contextWindow ?? existingModel?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
        maxTokens: config.maxTokens ?? existingModel?.maxTokens ?? DEFAULT_MAX_TOKENS,
      }],
    })
  }
  // 凭据：配置显式提供的密钥注入运行时（不落盘）；否则由 Pi 读取 auth.json / 环境。
  if (config.apiKey !== undefined && config.apiKey.trim() !== '') {
    await runtime.setRuntimeApiKey(config.providerId, config.apiKey.trim())
  }
  // 无本地凭据的回环模型：产品把 loopback 视为免 key，但 Pi 的 prompt 在发送前会因缺少凭据对象
  // 直接拒绝，导致首条消息未写入历史却被记为“送达未知”，且非 -free 命名的模型会被拒绑。
  // 这里补一个非机密占位凭据，让绑定、目录展示与发送的判定一致。
  if (config.apiKey === undefined || config.apiKey.trim() === '') {
    const effectiveBaseUrl = config.baseUrl ?? existingModel?.baseUrl ?? existing?.baseUrl
    if (isLoopbackBaseUrl(effectiveBaseUrl)) {
      const credentials = await runtime.listCredentials().catch(() => [])
      if (!runtime.getProviderAuthStatus(config.providerId).configured
        && !credentials.some((row) => row.providerId === config.providerId)) {
        await runtime.setRuntimeApiKey(config.providerId, LOOPBACK_PLACEHOLDER_API_KEY)
      }
    }
  }
  const model = runtime.getModel(config.providerId, config.modelId)
  if (model === undefined) {
    throw new Error(`model not registered: ${config.providerId}/${config.modelId}`)
  }
  const baseModel = config.contextWindow === undefined ? model : { ...model, contextWindow: config.contextWindow }
  return reconfigureModelMetadata({
    runtime,
    model: baseModel,
    config,
    costKnown: config.price !== undefined,
    thinkingLevels: [],
    dispose: () => {
      // ModelRuntime 没有显式关闭协议；凭据与目录由调用方管理，这里保持幂等空实现。
    },
  }, config.metadataOverride)
}
