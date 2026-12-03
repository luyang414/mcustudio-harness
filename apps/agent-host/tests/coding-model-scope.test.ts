import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()
const preferenceRoots: string[] = []
const preferenceDirs = new Map<string, string>()

afterEach(() => {
  for (const directory of preferenceRoots.splice(0)) rmSync(directory, { recursive: true, force: true })
  preferenceDirs.clear()
})

/** 在工作区外搭一个全局偏好目录，模拟 Main 写的 `preferences.json`。 */
function preferencesDir(root: string, preferences: Record<string, unknown>): NodeJS.ProcessEnv {
  const directory = mkdtempSync(join(tmpdir(), 'agent-prefs-'))
  preferenceRoots.push(directory)
  preferenceDirs.set(root, directory)
  writeFileSync(join(directory, 'preferences.json'), JSON.stringify(preferences), 'utf8')
  return { MCU_PREFERENCE_DIR: directory }
}

function sessionFileOf(root: string): string {
  const directory = join(root, '.mcu-desktop', 'agent', 'sessions')
  const file = readdirSync(directory).find((name) => name.endsWith('.jsonl'))
  if (file === undefined) throw new Error('session file missing')
  return join(directory, file)
}

function lastCustomEntry(root: string, customType: string): Record<string, unknown> | undefined {
  const lines = readFileSync(sessionFileOf(root), 'utf8').split(/\r?\n/u).filter(Boolean)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const entry = JSON.parse(lines[index]!) as Record<string, unknown>
    if (entry['type'] === 'custom' && entry['customType'] === customType) {
      return typeof entry['data'] === 'object' && entry['data'] !== null ? entry['data'] as Record<string, unknown> : {}
    }
  }
  return undefined
}

function lastThinkingLevel(root: string): string | undefined {
  const lines = readFileSync(sessionFileOf(root), 'utf8').split(/\r?\n/u).filter(Boolean)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const entry = JSON.parse(lines[index]!) as Record<string, unknown>
    if (entry['type'] === 'thinking_level_change') return typeof entry['thinkingLevel'] === 'string' ? entry['thinkingLevel'] : undefined
  }
  return undefined
}

describe('Coding 模型作用域', () => {
  it('启动参数未指定协议时在会话中报告 Pi 目录实际使用的协议', async () => {
    const root = fixture.temp()
    const agentDir = join(root, 'pi-agent')
    mkdirSync(agentDir)
    writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: { 'catalog-provider': {
      baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions',
      models: [{ id: 'catalog-model', name: 'Catalog model', input: ['text'], contextWindow: 100_000, maxTokens: 2048 }],
    } } }))
    const service = await fixture.open(root, undefined, { model: null, realModelBinding: true, env: {
      MCU_PI_AGENT_DIR: agentDir, MCU_MODEL_PROVIDER: 'catalog-provider', MCU_MODEL_ID: 'catalog-model', MCU_MODEL_API_KEY: 'test-key',
    } })
    await service.start()
    expect(service.snapshot().session.status).toBe('ready')
    expect(service.snapshot().coding?.model).toMatchObject({ api: 'openai-completions', configured: true })
  })

  it('新会话使用全局默认模型与默认推理等级', async () => {
    const root = fixture.temp()
    const env = preferencesDir(root, {
      defaultModelSelection: { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages', reasoningEffort: 'high' },
    })
    const service = await fixture.open(root, undefined, { env, model: null, reasoning: true })
    await service.start()
    const model = service.snapshot().coding!.model!
    expect(model.providerId).toBe('fake-provider')
    expect(model.modelId).toBe('fake-model')
    expect(model.reasoningEffort).toBe('high')
  })

  it('首次保存 API Key 后启用尚未配置模型的 Host', async () => {
    const root = fixture.temp()
    const env = { MCU_PI_AGENT_DIR: join(root, 'pi-agent') }
    const service = await fixture.open(root, undefined, { env, model: null, realModelBinding: true })
    await service.start()
    expect(service.snapshot().session).toMatchObject({ status: 'idle', reason: 'model-not-configured' })

    expect(await service.setProviderApiKey('anthropic', 'sk-test-first-key')).toBe(true)

    expect(service.snapshot().session.status).toBe('ready')
    expect(service.snapshot().coding?.model).toMatchObject({ providerId: 'anthropic', configured: true })
  })

  it('免费模型不要求本地凭据即可完成绑定', async () => {
    const root = fixture.temp()
    const agentDir = join(root, 'pi-agent')
    mkdirSync(agentDir)
    writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: {
      'free-provider': {
        baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions',
        models: [{ id: 'demo-free', name: 'Demo free', input: ['text'], contextWindow: 100_000, maxTokens: 2048 }],
      },
    } }))
    const service = await fixture.open(root, undefined, { model: null, realModelBinding: true, env: {
      MCU_PI_AGENT_DIR: agentDir, MCU_MODEL_PROVIDER: 'free-provider', MCU_MODEL_ID: 'demo-free',
      MCU_MODEL_API: 'openai-completions', MCU_MODEL_BASE_URL: 'http://127.0.0.1:9/v1',
    } })
    await service.start()
    expect(service.snapshot().session.status).toBe('ready')
    expect(service.snapshot().coding?.model).toMatchObject({ providerId: 'free-provider', modelId: 'demo-free', configured: true })
  })

  it('全局默认提供方凭据失效时回退到已配置模型并可新建会话', async () => {
    const root = fixture.temp()
    const agentDir = join(root, 'pi-agent')
    mkdirSync(agentDir)
    writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: {
      'stale-provider': {
        // 远程且无凭据：才是真正的“凭据失效”路由（回环地址按产品约定免 key，不能用作失效样本）。
        baseUrl: 'https://stale.invalid/v1', api: 'openai-completions',
        models: [{ id: 'stale-model', name: 'Stale model', input: ['text'], contextWindow: 100_000, maxTokens: 2048 }],
      },
      'ready-provider': {
        baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions',
        models: [{ id: 'ready-model', name: 'Ready model', input: ['text'], contextWindow: 100_000, maxTokens: 2048 }],
      },
    } }))
    writeFileSync(join(agentDir, 'auth.json'), JSON.stringify({ 'ready-provider': { type: 'api_key', key: 'test-key' } }))
    const env = {
      ...preferencesDir(root, { defaultModelSelection: { providerId: 'stale-provider', modelId: 'stale-model', api: 'openai-completions' } }),
      MCU_PI_AGENT_DIR: agentDir,
    }
    const service = await fixture.open(root, undefined, { env, model: null, realModelBinding: true })
    await service.start()
    expect(service.snapshot().session.status).toBe('ready')
    expect(service.snapshot().coding?.model).toMatchObject({ providerId: 'ready-provider', modelId: 'ready-model', configured: true })

    const created = await service.createSession()
    expect(created).toBeDefined()
    expect(service.snapshot().session.status).toBe('ready')
    expect(service.snapshot().coding?.model).toMatchObject({ providerId: 'ready-provider', modelId: 'ready-model' })
  })

  it('没有显式 effort 时使用模型目录 defaultEffort，而不是静默 off', async () => {
    const root = fixture.temp()
    const env = preferencesDir(root, {
      defaultModelSelection: { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' },
    })
    const service = await fixture.open(root, undefined, { env, model: null, reasoning: true })
    await service.start()
    expect(service.snapshot().coding!.model!.reasoningEffort).toBeUndefined()
    await service.prompt('hello')
    // Pi 会话创建时先以 off 启动，Host open() 后按模型 defaultEffort 应用；medium 优先。
    expect(lastThinkingLevel(root)).toBe('medium')
  })

  it('selectModel 写 v2 完整三元组，重开仍可恢复', async () => {
    const root = fixture.temp()
    const env = preferencesDir(root, {
      defaultModelSelection: { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' },
    })
    const service = await fixture.open(root, undefined, { env, model: null, reasoning: true })
    await service.start()
    expect(await service.selectModel('fake-provider', 'fake-model', 'high')).toBe(true)
    await service.prompt('hello')
    expect(lastCustomEntry(root, 'desktop.model-selection')).toMatchObject({
      v: 2,
      providerId: 'fake-provider',
      modelId: 'fake-model',
      api: 'anthropic-messages',
      reasoningEffort: 'high',
    })
    await service.dispose()
    // 全局默认被别的会话改走：本会话仍必须按自己的 v2 记录恢复。
    writeFileSync(join(preferenceDirs.get(root)!, 'preferences.json'), JSON.stringify({
      defaultModelSelection: { providerId: 'other-provider', modelId: 'other-model', api: 'anthropic-messages' },
    }), 'utf8')

    const reopened = await fixture.open(root, undefined, { env, model: null, reasoning: true })
    await reopened.start()
    expect(reopened.snapshot().coding!.model!.providerId).toBe('fake-provider')
    expect(reopened.snapshot().coding!.model!.reasoningEffort).toBe('high')
  })

  it('会话内选择 Default 后不再继承全局 effort', async () => {
    const root = fixture.temp()
    const env = preferencesDir(root, {
      defaultModelSelection: { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages', reasoningEffort: 'high' },
    })
    const service = await fixture.open(root, undefined, { env, model: null, reasoning: true })
    await service.start()
    expect(service.snapshot().coding!.model!.reasoningEffort).toBe('high')
    expect(await service.selectModel('fake-provider', 'fake-model')).toBe(true)
    expect(service.snapshot().coding!.model!.reasoningEffort).toBeUndefined()
    await service.prompt('hello')
    expect(lastCustomEntry(root, 'desktop.model-selection')).toMatchObject({ v: 2, providerId: 'fake-provider', modelId: 'fake-model' })
    expect(lastCustomEntry(root, 'desktop.model-selection')).not.toHaveProperty('reasoningEffort')
  })

  it('旧 v1 effort-only 记录继续覆盖当前默认模型的推理等级', async () => {
    const root = fixture.temp()
    const env = preferencesDir(root, {
      defaultModelSelection: { providerId: 'fake-provider', modelId: 'fake-model', api: 'anthropic-messages' },
    })
    const first = await fixture.open(root, undefined, { env, model: null, reasoning: true })
    await first.start()
    await first.prompt('hello')
    await first.dispose()
    // 模拟旧版本只写 effort 的会话记录（没有 provider/model）。
    const file = sessionFileOf(root)
    const lines = readFileSync(file, 'utf8').split(/\r?\n/u).filter(Boolean)
    const last = JSON.parse(lines.at(-1)!) as { id?: string }
    appendFileSync(file, `${JSON.stringify({ type: 'custom', customType: 'desktop.model-selection', data: { reasoningEffort: 'low' },
      id: 'legacy-selection', parentId: last.id ?? null, timestamp: new Date().toISOString() })}\n`, 'utf8')

    const reopened = await fixture.open(root, undefined, { env, model: null, reasoning: true })
    await reopened.start()
    expect(reopened.snapshot().coding!.model!.reasoningEffort).toBe('low')
  })
})
