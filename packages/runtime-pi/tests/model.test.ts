import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createModelBinding, defaultEffortOf, readModelConfig } from '../src/model.ts'

describe('模型上下文窗口覆盖', () => {
  it('按模型覆盖能力，同时保留 Pi 目录的路由和其他元数据', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-model-metadata-'))
    const route = { providerId: 'fixture', modelId: 'flash', api: 'openai-completions' }
    try {
      writeFileSync(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
        baseUrl: 'http://127.0.0.1:9', api: route.api,
        models: [{ id: 'flash', name: 'Original', input: ['text'], contextWindow: 100_000, maxTokens: 2048,
          reasoning: true, thinkingLevelMap: { high: 'original-high' }, cost: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0 } }],
      } } }))
      const binding = await createModelBinding({ ...route, metadataOverride: {
        name: 'Custom', vision: true, contextWindow: 200_000, maxTokens: 4096, reasoning: { low: 'api-low', xhigh: 'api-xhigh' },
      } }, { agentDir: root })
      expect(binding.model).toMatchObject({
        provider: 'fixture', id: 'flash', api: route.api, baseUrl: 'http://127.0.0.1:9',
        name: 'Custom', input: ['text', 'image'], contextWindow: 200_000, maxTokens: 4096,
        reasoning: true, cost: { input: 2, output: 3 },
      })
      expect(binding.thinkingLevels).toEqual(['low', 'xhigh'])
      expect(binding.model.thinkingLevelMap?.high).toBeNull()
      expect(binding.model.thinkingLevelMap?.xhigh).toBe('api-xhigh')
      binding.dispose()
      const restored = await createModelBinding(route, { agentDir: root })
      expect(restored.model).toMatchObject({ name: 'Original', input: ['text'], contextWindow: 100_000, maxTokens: 2048 })
      expect(restored.thinkingLevels).toEqual(['high'])
      restored.dispose()
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('已存在的 models.json 模型可按配置覆盖 contextWindow，不修改文件', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-model-context-'))
    try {
      writeFileSync(join(root, 'models.json'), JSON.stringify({ providers: { 'context-provider': {
        name: 'Context Provider', baseUrl: 'http://127.0.0.1:9', api: 'openai-completions',
        models: [{ id: 'context-model', name: 'Context Model', contextWindow: 100_000, maxTokens: 2_048, reasoning: false, input: ['text'] }],
      } } }), 'utf8')
      const binding = await createModelBinding({ providerId: 'context-provider', modelId: 'context-model',
        api: 'openai-completions', contextWindow: 500_000 }, { agentDir: root })
      expect(binding.model.contextWindow).toBe(500_000)
      binding.dispose()
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})

describe('目录默认推理等级', () => {
  it('优先 medium，否则第一个真实等级，无等级时 undefined', () => {
    expect(defaultEffortOf(['minimal', 'low', 'medium', 'high'])).toBe('medium')
    expect(defaultEffortOf(['low', 'high'])).toBe('low')
    expect(defaultEffortOf([])).toBeUndefined()
  })
  it('优先使用 DeepSeek V4.1 Flash 支持的 high 档', () => {
    const modelId = 'deepseek/deepseek-v4.1-flash'
    expect(defaultEffortOf(['low', 'medium', 'high'], modelId)).toBe('high')
    expect(defaultEffortOf(['low', 'medium'], modelId)).toBe('medium')
    expect(defaultEffortOf([], modelId)).toBeUndefined()
  })
})

describe('模型配置解析', () => {
  it('未配置模型时返回 undefined，桌面进入无会话模式', () => {
    expect(readModelConfig({})).toBeUndefined()
  })

  it('只配一半直接报错，避免“以为在用真模型”', () => {
    expect(() => readModelConfig({ MCU_MODEL_PROVIDER: 'p' })).toThrow('must be set together')
    expect(() => readModelConfig({ MCU_MODEL_ID: 'm' })).toThrow('must be set together')
  })

  it('完整配置解析出 provider / model / api 与可选参数', () => {
    expect(readModelConfig({
      MCU_MODEL_PROVIDER: 'openai',
      MCU_MODEL_ID: 'gpt-test',
      MCU_MODEL_API: 'openai-completions',
      MCU_MODEL_BASE_URL: 'https://example.test/v1',
      MCU_MODEL_API_KEY: 'test-key',
      MCU_MODEL_NAME: 'Test Model',
      MCU_MODEL_CONTEXT_WINDOW: '64000',
      MCU_MODEL_MAX_TOKENS: '2048',
    })).toEqual({
      providerId: 'openai',
      modelId: 'gpt-test',
      api: 'openai-completions',
      baseUrl: 'https://example.test/v1',
      apiKey: 'test-key',
      displayName: 'Test Model',
      contextWindow: 64_000,
      maxTokens: 2_048,
    })
  })

  it('Parses the one-million-token context advertised by Command Go', () => {
    const config = readModelConfig({ MCU_MODEL_PROVIDER: 'command-go', MCU_MODEL_ID: 'deepseek/deepseek-v4.1-flash',
      MCU_MODEL_API: 'openai-completions', MCU_MODEL_BASE_URL: 'https://api.commandcode.ai/provider/v1',
      MCU_MODEL_CONTEXT_WINDOW: '1000000' })
    expect(config?.contextWindow).toBe(1_000_000)
  })

  it('未指定 API 时由模型装配决定协议，空白可选值不进入配置', () => {
    const config = readModelConfig({
      MCU_MODEL_PROVIDER: 'p',
      MCU_MODEL_ID: 'm',
      MCU_MODEL_BASE_URL: '  ',
      MCU_MODEL_API_KEY: '',
    })
    expect(config).toEqual({ providerId: 'p', modelId: 'm' })
  })

  it('价目四项必须成对出现，负值与非数字都拒绝', () => {
    expect(() => readModelConfig({
      MCU_MODEL_PROVIDER: 'p',
      MCU_MODEL_ID: 'm',
      MCU_MODEL_PRICE_INPUT: '3',
    })).toThrow('must be set together')
    expect(() => readModelConfig({
      MCU_MODEL_PROVIDER: 'p',
      MCU_MODEL_ID: 'm',
      MCU_MODEL_PRICE_INPUT: '-1',
      MCU_MODEL_PRICE_OUTPUT: '1',
      MCU_MODEL_PRICE_CACHE_READ: '0',
      MCU_MODEL_PRICE_CACHE_WRITE: '0',
    })).toThrow('MCU_MODEL_PRICE_INPUT')
  })

  it('完整价目进入配置，未配置则不出现 price 字段', () => {
    const priced = readModelConfig({
      MCU_MODEL_PROVIDER: 'p',
      MCU_MODEL_ID: 'm',
      MCU_MODEL_PRICE_INPUT: '3',
      MCU_MODEL_PRICE_OUTPUT: '15',
      MCU_MODEL_PRICE_CACHE_READ: '0.3',
      MCU_MODEL_PRICE_CACHE_WRITE: '3.75',
    })
    expect(priced?.price).toEqual({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 })
    expect(readModelConfig({ MCU_MODEL_PROVIDER: 'p', MCU_MODEL_ID: 'm' })?.price).toBeUndefined()
  })

  it('数值越界直接报错', () => {
    expect(() => readModelConfig({
      MCU_MODEL_PROVIDER: 'p',
      MCU_MODEL_ID: 'm',
      MCU_MODEL_MAX_TOKENS: '1',
    })).toThrow('MCU_MODEL_MAX_TOKENS')
    expect(() => readModelConfig({
      MCU_MODEL_PROVIDER: 'p',
      MCU_MODEL_ID: 'm',
      MCU_MODEL_CONTEXT_WINDOW: '1.5',
    })).toThrow('MCU_MODEL_CONTEXT_WINDOW')
  })
})

describe('模型绑定装配', () => {
  it.each([undefined, 'http://127.0.0.1:9/custom'])('retains the catalog protocol when the launch only selects a model and optionally a base URL (%s)', async baseUrl => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-model-route-'))
    const catalogUrl = 'http://127.0.0.1:9/catalog'
    try {
      writeFileSync(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
        baseUrl: catalogUrl, api: 'openai-completions',
        models: [{ id: 'flash', name: 'Flash', contextWindow: 100_000, maxTokens: 2048, input: ['text'] }],
      } } }))
      const config = readModelConfig({ MCU_MODEL_PROVIDER: 'fixture', MCU_MODEL_ID: 'flash', MCU_MODEL_BASE_URL: baseUrl })!
      const binding = await createModelBinding(config, { agentDir: root })
      expect(binding.model).toMatchObject({ api: 'openai-completions', baseUrl: baseUrl ?? catalogUrl })
      binding.dispose()
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('registers the full one-million-token context on the Pi model', async () => {
    const config = readModelConfig({ MCU_MODEL_PROVIDER: 'command-go', MCU_MODEL_ID: 'deepseek/deepseek-v4.1-flash',
      MCU_MODEL_API: 'openai-completions', MCU_MODEL_BASE_URL: 'https://api.commandcode.ai/provider/v1',
      MCU_MODEL_CONTEXT_WINDOW: '1000000' })!
    const binding = await createModelBinding(config)
    expect(binding.model.contextWindow).toBe(1_000_000)
    binding.dispose()
  })

  it('按配置注册 provider 并取回 model，装配过程不发网络请求', async () => {
    const binding = await createModelBinding({
      providerId: 'offline-binding',
      modelId: 'offline-model',
      api: 'anthropic-messages',
      baseUrl: 'http://127.0.0.1:9',
      contextWindow: 8_192,
      maxTokens: 1_024,
    })
    expect(binding.model.id).toBe('offline-model')
    expect(binding.model.provider).toBe('offline-binding')
    expect(binding.model.contextWindow).toBe(8_192)
    expect(binding.model.input).toEqual(['text'])
    expect(binding.config.modelId).toBe('offline-model')
    // 没有价目 = 成本未知：调用方据此拒绝带 maxCost 的契约。
    expect(binding.costKnown).toBe(false)
    expect(() => binding.dispose()).not.toThrow()
  })

  it('exposes image input only when the configured provider supports it', async () => {
    const config = readModelConfig({ MCU_MODEL_PROVIDER: 'vision-binding', MCU_MODEL_ID: 'vision-model',
      MCU_MODEL_BASE_URL: 'http://127.0.0.1:9', MCU_MODEL_SUPPORTS_IMAGES: '1' })!
    const binding = await createModelBinding(config)
    expect(binding.model.input).toEqual(['text', 'image'])
    expect(binding.model.api).toBe('anthropic-messages')
    binding.dispose()
  })

  it('未知自定义 provider 缺少 baseUrl 时拒绝装配（由 Pi 给出明确错误）', async () => {
    await expect(createModelBinding({
      providerId: 'no-base',
      modelId: 'm',
      api: 'anthropic-messages',
    })).rejects.toThrow(/baseUrl/u)
  })

  it('配置价目后注册到 Model.cost，成本不再恒为零', async () => {
    const binding = await createModelBinding({
      providerId: 'priced-binding',
      modelId: 'priced-model',
      api: 'anthropic-messages',
      baseUrl: 'http://127.0.0.1:9',
      price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    })
    expect(binding.costKnown).toBe(true)
    expect(binding.model.cost).toMatchObject({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 })
  })
})
