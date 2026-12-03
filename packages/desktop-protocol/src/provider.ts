/**
 * 提供方（provider）设置契约。借 ThinkRail（Apache-2.0）的命名与字段精简而来，
 * 仅保留 McuStudio 需要的部分；解析与合并算法见 runtime-pi/providers。
 */
import type { ModelMetadataOverride } from './model-overrides.js'

/** 提供方认证类型。首期只做 api-key / models-json（OAuth/central 后续）。 */
export type ProviderAuthKind = 'api-key' | 'oauth' | 'env' | 'models-json' | 'other'

/** 一个提供方在设置页的一行。 */
export interface ProviderStatusView {
  id: string
  name: string
  configured: boolean
  /** 已配置时的认证来源（不泄露密钥）。 */
  kind?: ProviderAuthKind
  /** 展示用补充说明。 */
  detail?: string
  /** 是否支持在应用内设置 API Key。 */
  canApiKey?: boolean
  /** 是否显示「退出登录 / 清除密钥」。 */
  canLogout?: boolean
  /** 该提供方目录里的模型数。 */
  modelCount?: number
}

/** 提供方状态整表。 */
export interface ProviderStatusReportView {
  providers: readonly ProviderStatusView[]
  /** 只读展示：Pi 的 models.json 与 auth.json 位置。 */
  modelsPath: string
  authPath: string
}

/** 自定义（OpenAI 兼容）服务器的模型条目。 */
export interface CustomEndpointModelView {
  id: string
  name?: string
  contextWindow?: number | null
  maxTokens?: number | null
  reasoning?: boolean
  /** 模型支持的推理档位（探测端点或 models.json 的 thinkingLevelMap 回读）。 */
  reasoningEfforts?: readonly string[]
  vision?: boolean
}

/** 一个自定义 OpenAI 兼容服务器。 */
export interface CustomEndpointView {
  id: string
  name: string
  baseUrl: string
  models: readonly CustomEndpointModelView[]
  /** 是否已保存密钥；永不返回明文。 */
  hasKey: boolean
}

/** 探测自定义端点返回的模型（不含用户改动）。 */
export interface CustomEndpointProbeResultView {
  ok: true
  models: readonly CustomEndpointModelView[]
}

/** 会话模型下拉里的一项（来自 Pi 真实目录）。 */
export interface ModelCatalogEntryView {
  readonly providerId: string
  readonly providerName: string
  readonly modelId: string
  readonly modelName: string
  readonly api?: string
  readonly baseUrl?: string
  readonly reasoningEfforts: readonly string[]
  readonly defaultEffort?: string
  /** Original Pi metadata for the editor (before local overrides). */
  readonly defaults?: ModelMetadataOverride
}

/** 单个 provider 操作请求（Host `providers` 方法按 op 分发）。 */
export type ProviderRequest =
  | { readonly op: 'status' }
  | { readonly op: 'setApiKey'; readonly providerId: string; readonly apiKey: string }
  | { readonly op: 'clearCredential'; readonly providerId: string }
  | { readonly op: 'listEndpoints' }
  | { readonly op: 'saveEndpoint'; readonly endpoint: CustomEndpointSaveInput }
  | { readonly op: 'removeEndpoint'; readonly id: string }
  | { readonly op: 'probeEndpoint'; readonly baseUrl: string; readonly apiKey?: string }
  | { readonly op: 'modelCatalog' }
  | { readonly op: 'refreshModelCatalog'; readonly providerId?: string }

export interface CustomEndpointSaveInput {
  readonly id?: string
  readonly name: string
  readonly baseUrl: string
  readonly apiKey?: string
  readonly models: readonly CustomEndpointModelView[]
}

/** 单个 provider 操作结果（与请求 op 对应）。 */
export type ProviderResponse =
  | { readonly op: 'status'; readonly status: ProviderStatusReportView }
  | { readonly op: 'setApiKey'; readonly ok: boolean }
  | { readonly op: 'clearCredential'; readonly ok: boolean }
  | { readonly op: 'listEndpoints'; readonly endpoints: readonly CustomEndpointView[] }
  | { readonly op: 'saveEndpoint'; readonly endpoint: CustomEndpointView; readonly endpoints: readonly CustomEndpointView[] }
  | { readonly op: 'removeEndpoint'; readonly endpoints: readonly CustomEndpointView[] }
  | { readonly op: 'probeEndpoint'; readonly result: CustomEndpointProbeResultView }
  | { readonly op: 'modelCatalog'; readonly models: readonly ModelCatalogEntryView[] }
  | {
    readonly op: 'refreshModelCatalog'
    readonly models: readonly ModelCatalogEntryView[]
    readonly aborted: boolean
    readonly failedProviders: readonly string[]
  }
