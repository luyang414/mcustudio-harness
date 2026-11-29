/**
 * 提供方（provider）能力：读 Pi 原生 auth.json / models.json，列出提供方状态、
 * 设置/清除 API Key、探测并增删自定义 OpenAI 兼容服务器。
 *
 * 这是唯一允许接触 Pi SDK 的边界内代码；上一层的 agent-host 只拿纯数据。
 * 契约命名参考 ThinkRail（Apache-2.0），算法为本仓库重写。
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ModelRuntime, getAgentDir } from '@earendil-works/pi-coding-agent'
import { applyModelMetadata, defaultEffortOf, thinkingLevelsOf, type ModelMetadataOverride } from './model.js'

/** 提供方认证类型。 */
export type ProviderAuthKind = 'api-key' | 'oauth' | 'env' | 'models-json' | 'other'

export interface ProviderStatusView {
  id: string
  name: string
  configured: boolean
  kind?: ProviderAuthKind
  detail?: string
  canApiKey?: boolean
  canLogout?: boolean
  modelCount?: number
}

export interface ProviderStatusReportView {
  providers: readonly ProviderStatusView[]
  modelsPath: string
  authPath: string
}

export interface CustomEndpointModelView {
  id: string
  name?: string
  contextWindow?: number | null
  reasoning?: boolean
  vision?: boolean
}

export interface CustomEndpointView {
  id: string
  name: string
  baseUrl: string
  models: readonly CustomEndpointModelView[]
  hasKey: boolean
}

export interface ProviderPaths {
  agentDir: string
  authPath: string
  modelsPath: string
}

/** 默认路径：与 Pi 的 getAgentDir() 保持一致（PI_AGENT_DIR 或 ~/.pi/agent）。 */
export function defaultProviderPaths(agentDir: string = getAgentDir()): ProviderPaths {
  return {
    agentDir,
    authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'),
  }
}

/** 自定义服务器 provider id 前缀：只有这些 id 才允许本产品增删。 */
const CUSTOM_PREFIX = 'mcu-custom-'

export function isCustomEndpointId(id: string): boolean {
  return id.startsWith(CUSTOM_PREFIX)
}

function sourceKind(source: string | undefined): ProviderAuthKind | undefined {
  if (source === undefined) return undefined
  if (source === 'stored' || source === 'runtime') return 'api-key'
  if (source === 'models_json_key' || source === 'models_json_command') return 'models-json'
  if (source === 'environment') return 'env'
  return 'other'
}

/**
 * 建一个只读刷新（不发起网络）的 runtime。调用方负责缓存/复用，避免每次 UI 读取都新建。
 */
export async function createProviderRuntime(paths: ProviderPaths): Promise<ModelRuntime> {
  return ModelRuntime.create({ refreshOnCreate: false, authPath: paths.authPath, modelsPath: paths.modelsPath })
}

/** 列出所有提供方状态，按「已配置优先、再按名称」排序（同 ThinkRail buildProviderReport）。 */
export async function listProviderStatus(runtime: ModelRuntime, paths: ProviderPaths): Promise<ProviderStatusReportView> {
  const credentials = await runtime.listCredentials().catch(() => [])
  const credentialType = new Map(credentials.map((row) => [row.providerId, row.type]))
  const providers: ProviderStatusView[] = runtime.getProviders().map((provider) => {
    const status = runtime.getProviderAuthStatus(provider.id)
    // 新 runtime 未做可用性刷新时 getProviderAuthStatus 可能仍报 false；已存凭据（auth.json/models.json）同样是“已配置”信号。
    const credential = credentialType.get(provider.id)
    const configured = status.configured || credential !== undefined
    const modelCount = runtime.getModels(provider.id).length
    const apiKeyLogin = Boolean(provider.auth?.apiKey?.login)
    const canLogout = credential !== undefined && (credential === 'api_key' || credential === 'oauth')
    const kind: ProviderAuthKind | undefined = configured
      ? (status.source === undefined ? (credential === 'oauth' ? 'oauth' : 'api-key') : sourceKind(status.source))
      : undefined
    return {
      id: provider.id,
      name: provider.name,
      configured,
      ...(kind === undefined ? {} : { kind }),
      ...(status.label === undefined ? {} : { detail: status.label }),
      // API Key 只对「支持应用内 api-key 登录、且当前不是 oauth 凭据」的提供方开放。
      ...(apiKeyLogin && credential !== 'oauth' ? { canApiKey: true } : {}),
      ...(canLogout ? { canLogout: true } : {}),
      modelCount,
    }
  })
  providers.sort((a, b) => {
    if (a.configured !== b.configured) return a.configured ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  return { providers, modelsPath: paths.modelsPath, authPath: paths.authPath }
}

/** 设置某提供方的 API Key：走 Pi login(api_key)，持久化到 auth.json。 */
export async function setProviderApiKey(runtime: ModelRuntime, providerId: string, apiKey: string): Promise<boolean> {
  const key = apiKey.trim()
  if (key === '') return false
  const provider = runtime.getProvider(providerId)
  if (provider === undefined || provider.auth?.apiKey?.login === undefined) return false
  try {
    await runtime.login(providerId, 'api_key', {
      prompt: async () => key,
      notify() { /* 无需进度提示 */ },
    })
    return true
  } catch {
    // 某些提供方（如 AWS Bedrock）的 api-key 登录是自定义多步流程，纯 Key 输入不适用。
    return false
  }
}

/** 清除某提供方的已存凭据（仅持久化的 api_key / oauth）。 */
export async function clearProviderCredential(runtime: ModelRuntime, providerId: string): Promise<boolean> {
  const credentials = await runtime.listCredentials().catch(() => [])
  const has = credentials.some((row) => row.providerId === providerId)
  if (!has) return false
  await runtime.logout(providerId)
  return true
}

function readModelsJson(modelsPath: string): Record<string, unknown> {
  if (!existsSync(modelsPath)) return { providers: {} }
  try {
    const parsed = JSON.parse(readFileSync(modelsPath, 'utf8')) as Record<string, unknown>
    if (typeof parsed !== 'object' || parsed === null) return { providers: {} }
    const providers = (parsed['providers'] ?? {}) as Record<string, unknown>
    return { ...parsed, providers: typeof providers === 'object' && providers !== null ? providers : {} }
  } catch {
    return { providers: {} }
  }
}

function writeModelsJson(modelsPath: string, value: Record<string, unknown>): void {
  mkdirSync(dirname(modelsPath), { recursive: true })
  const temporary = `${modelsPath}.tmp`
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  renameSync(temporary, modelsPath)
}

function customEndpointFromRaw(id: string, raw: unknown): CustomEndpointView {
  const entry = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const models = Array.isArray(entry['models']) ? entry['models'] : []
  const hasKey = typeof entry['apiKey'] === 'string' && (entry['apiKey'] as string).trim() !== ''
  return {
    id,
    name: typeof entry['name'] === 'string' ? (entry['name'] as string) : id,
    baseUrl: typeof entry['baseUrl'] === 'string' ? (entry['baseUrl'] as string) : '',
    models: models.map((model): CustomEndpointModelView => {
      const m = (typeof model === 'object' && model !== null ? model : {}) as Record<string, unknown>
      return {
        id: typeof m['id'] === 'string' ? (m['id'] as string) : '',
        ...(typeof m['name'] === 'string' ? { name: m['name'] as string } : {}),
        ...(typeof m['contextWindow'] === 'number' ? { contextWindow: m['contextWindow'] as number } : {}),
        ...(typeof m['reasoning'] === 'boolean' ? { reasoning: m['reasoning'] as boolean } : {}),
        ...(Array.isArray(m['input']) && (m['input'] as unknown[]).includes('image') ? { vision: true } : {}),
      }
    }),
    hasKey,
  }
}

/** 列出 models.json 里由本产品管理的自定义服务器（不动用户/其它来源的 provider）。 */
export function listCustomEndpoints(paths: ProviderPaths): CustomEndpointView[] {
  const providers = readModelsJson(paths.modelsPath)['providers'] as Record<string, unknown>
  return Object.entries(providers)
    .filter(([id]) => isCustomEndpointId(id))
    .map(([id, raw]) => customEndpointFromRaw(id, raw))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export interface SaveCustomEndpointInput {
  id?: string
  name: string
  baseUrl: string
  apiKey?: string
  models: readonly CustomEndpointModelView[]
}

/** 新建/更新一个自定义服务器并写入 models.json（密钥若给出则一并写入，永不回读明文）。 */
export function saveCustomEndpoint(paths: ProviderPaths, input: SaveCustomEndpointInput): CustomEndpointView {
  const name = input.name.trim()
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, '')
  if (name === '' || baseUrl === '') throw new Error('name and baseUrl are required')
  const root = readModelsJson(paths.modelsPath)
  const providers = root['providers'] as Record<string, unknown>
  const id = input.id !== undefined && isCustomEndpointId(input.id) ? input.id : `${CUSTOM_PREFIX}${slug(name)}`
  const existing = (providers[id] ?? {}) as Record<string, unknown>
  const apiKey = input.apiKey !== undefined && input.apiKey.trim() !== ''
    ? input.apiKey.trim()
    : (typeof existing['apiKey'] === 'string' ? existing['apiKey'] as string : undefined)
  const entry: Record<string, unknown> = {
    name,
    baseUrl,
    api: 'openai-completions',
    ...(apiKey === undefined ? {} : { apiKey }),
    models: input.models.map((model) => ({
      id: model.id,
      ...(model.name === undefined ? {} : { name: model.name }),
      ...(model.contextWindow === undefined || model.contextWindow === null ? {} : { contextWindow: model.contextWindow }),
      ...(model.reasoning === true ? { reasoning: true } : {}),
      ...(model.vision === true ? { input: ['text', 'image'] } : {}),
    })),
  }
  providers[id] = entry
  writeModelsJson(paths.modelsPath, root)
  return customEndpointFromRaw(id, entry)
}

/** 删除本产品管理的自定义服务器。 */
export function removeCustomEndpoint(paths: ProviderPaths, id: string): CustomEndpointView[] {
  if (!isCustomEndpointId(id)) return listCustomEndpoints(paths)
  const root = readModelsJson(paths.modelsPath)
  const providers = root['providers'] as Record<string, unknown>
  delete providers[id]
  writeModelsJson(paths.modelsPath, root)
  return listCustomEndpoints(paths)
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'endpoint'
}

/** 目录里的一个模型（供会话模型下拉使用）。 */
export interface ModelCatalogEntryView {
  providerId: string
  providerName: string
  modelId: string
  modelName: string
  api?: string
  baseUrl?: string
  /** Pi 目录中的上下文窗口；用于设置页显示与覆盖提示。 */
  contextWindow?: number
  /** 真实推理等级（来自 thinkingLevelMap）；无推理能力时为空。 */
  reasoningEfforts: readonly string[]
  /** 默认推理等级（若该模型支持推理）。 */
  defaultEffort?: string
  defaults?: ModelMetadataOverride
}

/**
 * 列出所有"已配置凭据"的 provider 及其模型，供会话模型下拉使用。
 * 只包含可实际调用的（有凭据的 provider）；模型 reasoning 等级取自 Pi 真实 thinkingLevelMap。
 */
export async function listModelCatalog(
  runtime: ModelRuntime, metadataFor?: (providerId: string, modelId: string) => ModelMetadataOverride | undefined,
): Promise<ModelCatalogEntryView[]> {
  const credentials = await runtime.listCredentials().catch(() => [])
  const configured = new Set(credentials.map((row) => row.providerId))
  const entries: ModelCatalogEntryView[] = []
  for (const provider of runtime.getProviders()) {
    const providerConfigured = configured.has(provider.id) || runtime.getProviderAuthStatus(provider.id).configured
    if (!providerConfigured) continue
    for (const original of runtime.getModels(provider.id)) {
      const model = applyModelMetadata(original, metadataFor?.(provider.id, original.id))
      const originalEfforts = thinkingLevelsOf(original)
      const originalMappings = new Map(Object.entries(original.thinkingLevelMap ?? {}))
      const efforts = thinkingLevelsOf(model)
      const defaultEffort = defaultEffortOf(efforts, model.id)
      entries.push({
        providerId: provider.id,
        providerName: provider.name,
        modelId: model.id,
        modelName: model.name ?? model.id,
        ...((model as { api?: string }).api === undefined ? {} : { api: (model as { api?: string }).api }),
        ...((model as { baseUrl?: string }).baseUrl === undefined ? {} : { baseUrl: (model as { baseUrl?: string }).baseUrl }),
        ...(typeof (model as { contextWindow?: unknown }).contextWindow === 'number' ? { contextWindow: (model as { contextWindow: number }).contextWindow } : {}),
        reasoningEfforts: efforts,
        ...(defaultEffort === undefined ? {} : { defaultEffort }),
        defaults: {
          name: original.name ?? original.id, contextWindow: original.contextWindow, maxTokens: original.maxTokens,
          vision: original.input.includes('image'),
          reasoning: originalEfforts.length === 0 ? false
            : Object.fromEntries(originalEfforts.map(level => [level, originalMappings.get(level) ?? level])),
        },
      })
    }
  }
  entries.sort((a, b) => a.providerName.localeCompare(b.providerName) || a.modelName.localeCompare(b.modelName))
  return entries
}

/** 刷新 provider 目录的结果：失败的 provider 不影响其余目录更新。 */
export interface ProviderCatalogRefreshView {
  aborted: boolean
  failedProviders: readonly string[]
}

/**
 * 强制刷新 Pi 的 provider 模型目录（pi.dev 远程目录叠加到内置静态模型）。
 * `providerId` 为空时刷新全部 provider；网络失败按 provider 汇总，不抛给调用方。
 * @param runtime - 与会话 binding 分离的只读 provider runtime。
 * @param options - 可选单 provider 过滤与取消信号。
 * @returns 是否超时中止及刷新失败的 provider id。
 */
export async function refreshProviderCatalogs(
  runtime: ModelRuntime,
  options: { providerId?: string; signal?: AbortSignal } = {},
): Promise<ProviderCatalogRefreshView> {
  const result = await runtime.refresh({
    allowNetwork: true,
    force: true,
    ...(options.providerId === undefined ? {} : { providers: [options.providerId] }),
    signal: options.signal ?? AbortSignal.timeout(20_000),
  })
  return { aborted: result.aborted, failedProviders: [...result.errors.keys()] }
}

/** 默认模型偏好顺序：优先 DeepSeek / Command Go 家的可用模型，否则第一个目录项。 */
const DEFAULT_PROVIDER_ORDER = ['deepseek', 'commandcode', 'command-go', 'openai', 'anthropic']
const DEFAULT_MODEL_HINTS = ['deepseek-v4-pro', 'deepseek-v4.1-flash', 'deepseek-v4-flash', 'deepseek-v4.1', 'deepseek']

/**
 * 没有任何显式模型配置时，从真实目录挑一个可用默认模型（凭据已配置者优先）。
 * 返回可直接装配的 ModelProviderConfig；目录为空时返回 undefined。
 */
export async function resolveDefaultModel(runtime: ModelRuntime): Promise<{ providerId: string; modelId: string; api?: string; baseUrl?: string } | undefined> {
  const catalog = await listModelCatalog(runtime)
  if (catalog.length === 0) return undefined
  const rank = (entry: ModelCatalogEntryView): number => {
    const p = DEFAULT_PROVIDER_ORDER.indexOf(entry.providerId)
    return p === -1 ? DEFAULT_PROVIDER_ORDER.length : p
  }
  const pick = [...catalog].sort((a, b) => {
    const byProvider = rank(a) - rank(b)
    if (byProvider !== 0) return byProvider
    const ai = DEFAULT_MODEL_HINTS.findIndex((hint) => a.modelId.includes(hint))
    const bi = DEFAULT_MODEL_HINTS.findIndex((hint) => b.modelId.includes(hint))
    return (ai === -1 ? DEFAULT_MODEL_HINTS.length : ai) - (bi === -1 ? DEFAULT_MODEL_HINTS.length : bi)
  })[0]
  if (pick === undefined) return undefined
  return {
    providerId: pick.providerId,
    modelId: pick.modelId,
    ...(pick.api === undefined ? {} : { api: pick.api }),
    ...(pick.baseUrl === undefined ? {} : { baseUrl: pick.baseUrl }),
  }
}

/** 探测一个 OpenAI 兼容端点：GET {baseUrl}/models，归一化为模型列表。 */
export async function probeCustomEndpoint(input: { baseUrl: string; apiKey?: string }, fetchImpl: typeof fetch = fetch): Promise<CustomEndpointModelView[]> {
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, '')
  if (baseUrl === '') throw new Error('baseUrl is required')
  const headers: Record<string, string> = { accept: 'application/json' }
  if (input.apiKey !== undefined && input.apiKey.trim() !== '') headers['authorization'] = `Bearer ${input.apiKey.trim()}`
  const response = await fetchImpl(`${baseUrl}/models`, { headers, signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new Error(`models endpoint returned HTTP ${response.status}`)
  const body = (await response.json()) as { data?: unknown }
  const rows = Array.isArray(body.data) ? body.data : []
  return rows
    .map((row): CustomEndpointModelView | undefined => {
      const m = (typeof row === 'object' && row !== null ? row : {}) as Record<string, unknown>
      const id = typeof m['id'] === 'string' ? m['id'] : undefined
      return id === undefined ? undefined : { id, ...(typeof m['name'] === 'string' ? { name: m['name'] as string } : {}) }
    })
    .filter((model): model is CustomEndpointModelView => model !== undefined)
}
