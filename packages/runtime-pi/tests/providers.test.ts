import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  clearProviderCredential,
  createProviderRuntime,
  defaultProviderPaths,
  listCustomEndpoints,
  listModelCatalog,
  listProviderStatus,
  probeCustomEndpoint,
  refreshProviderCatalogs,
  removeCustomEndpoint,
  saveCustomEndpoint,
  setProviderApiKey,
} from '../src/providers.ts'
import { createModelBinding, thinkingLevelsOf } from '../src/model.ts'

function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'pi-providers-'))
  return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }))
}

describe('提供方设置：路径与状态', () => {
  it('defaultProviderPaths 落在 agentDir 下的 auth.json / models.json', () => {
    const paths = defaultProviderPaths('/tmp/agent-x')
    expect(paths.authPath).toBe(join('/tmp/agent-x', 'auth.json'))
    expect(paths.modelsPath).toBe(join('/tmp/agent-x', 'models.json'))
  })

  it('列出 Pi 内置提供方，未配置的排在已配置之后，且不泄露密钥', async () => {
    await withTempDir(async (dir) => {
      const paths = defaultProviderPaths(dir)
      const runtime = await createProviderRuntime(paths)
      const report = await listProviderStatus(runtime, paths)
      expect(report.providers.length).toBeGreaterThan(10)
      expect(report.authPath).toBe(paths.authPath)
      // 每行都有 id/name/configured；已配置项恒在未配置项之前。
      let seenUnconfigured = false
      for (const row of report.providers) {
        expect(typeof row.id).toBe('string')
        if (!row.configured) seenUnconfigured = true
        else expect(seenUnconfigured).toBe(false)
      }
      expect(JSON.stringify(report)).not.toContain('apiKey')
    })
  })
})

describe('提供方设置：API Key 持久化', () => {
  it('设置 API Key 写入 auth.json，状态变已配置，清除后回落', async () => {
    await withTempDir(async (dir) => {
      const paths = defaultProviderPaths(dir)
      const runtime = await createProviderRuntime(paths)
      // 选一个 Pi 内置、支持「普通 API Key 表单」的应用内登录提供方（避开多步流程的 bedrock）。
      const provider = runtime.getProviders().find((p) => p.id === 'anthropic' && p.auth?.apiKey?.login !== undefined)
        ?? runtime.getProviders().find((p) => p.id !== 'amazon-bedrock' && p.auth?.apiKey?.login !== undefined)
      expect(provider).toBeDefined()
      const id = provider!.id

      expect(await setProviderApiKey(runtime, id, '   ')).toBe(false)
      expect(await setProviderApiKey(runtime, 'definitely-not-a-provider', 'sk-x')).toBe(false)

      expect(await setProviderApiKey(runtime, id, 'sk-test-123')).toBe(true)
      expect(existsSync(paths.authPath)).toBe(true)
      const stored = JSON.parse(readFileSync(paths.authPath, 'utf8')) as Record<string, { type: string; key?: string }>
      expect(stored[id]).toMatchObject({ type: 'api_key', key: 'sk-test-123' })

      const configured = (await listProviderStatus(runtime, paths)).providers.find((p) => p.id === id)
      expect(configured?.configured).toBe(true)

      // 新建 runtime 也能读到已持久化的凭据（真实重开语义）。
      const reopened = await createProviderRuntime(paths)
      expect((await listProviderStatus(reopened, paths)).providers.find((p) => p.id === id)?.configured).toBe(true)

      expect(await clearProviderCredential(runtime, id)).toBe(true)
      expect((await listProviderStatus(runtime, paths)).providers.find((p) => p.id === id)?.configured).toBe(false)
    })
  })
})

describe('提供方设置：会话模型目录与推理能力', () => {
  it('thinkingLevelsOf 从 thinkingLevelMap 推导可用等级，非推理模型为空', () => {
    expect(thinkingLevelsOf(undefined)).toEqual([])
    expect(thinkingLevelsOf({ reasoning: false })).toEqual([])
    expect(thinkingLevelsOf({ reasoning: true, thinkingLevelMap: null })).toEqual(['minimal', 'low', 'medium', 'high'])
    expect(thinkingLevelsOf({ reasoning: true, thinkingLevelMap: { minimal: null, low: 'low', medium: null, high: 'high', max: 'max' } }))
      .toEqual(['low', 'high', 'max'])
  })

  it('listModelCatalog 只列有凭据的 provider，模型带真实 reasoningEfforts', async () => {
    await withTempDir(async (dir) => {
      const paths = defaultProviderPaths(dir)
      const runtime = await createProviderRuntime(paths)
      // 未配置任何凭据时目录为空。
      expect(await listModelCatalog(runtime)).toEqual([])
      // 给 anthropic 设置密钥后，其模型进入目录并带推理等级。
      await setProviderApiKey(runtime, 'anthropic', 'sk-ant-test')
      const catalog = await listModelCatalog(runtime)
      expect(catalog.length).toBeGreaterThan(0)
      expect(catalog.every((row) => row.providerId === 'anthropic')).toBe(true)
      const withReasoning = catalog.find((row) => row.reasoningEfforts.length > 0)
      expect(withReasoning).toBeDefined()
    })
  })

  it('绑定内置 provider 的真实模型可拿到非默认推理等级', async () => {
    await withTempDir(async (dir) => {
      // 用隔离 agentDir 建一个带凭据的 runtime；绑定读取同一目录。
      const paths = defaultProviderPaths(dir)
      const runtime = await createProviderRuntime(paths)
      await setProviderApiKey(runtime, 'anthropic', 'sk-ant-test')
      const binding = await createModelBinding({ providerId: 'anthropic', modelId: 'claude-sonnet-4-5', api: 'anthropic-messages' }, { agentDir: dir })
      expect(binding.model.provider).toBe('anthropic')
      // 真实目录下的 claude 模型应报告推理能力（至少不为空）。
      expect(binding.thinkingLevels.length).toBeGreaterThan(0)
      binding.dispose()
    })
  })
})

describe('提供方设置：自定义 OpenAI 兼容服务器', () => {
  it('保存/列出/删除写入 models.json，且被 Pi 目录识别', async () => {
    await withTempDir(async (dir) => {
      const paths = defaultProviderPaths(dir)
      expect(listCustomEndpoints(paths)).toEqual([])

      const saved = saveCustomEndpoint(paths, {
        name: '本地 Ollama',
        baseUrl: 'http://localhost:11434/v1/',
        apiKey: 'sk-local',
        models: [{ id: 'llama3', name: 'llama3' }, { id: 'qwen', contextWindow: 32000 }],
      })
      expect(saved.id.startsWith('mcu-custom-')).toBe(true)
      expect(saved.baseUrl).toBe('http://localhost:11434/v1')
      expect(saved.hasKey).toBe(true)
      expect(saved.models.map((m) => m.id)).toEqual(['llama3', 'qwen'])

      const raw = JSON.parse(readFileSync(paths.modelsPath, 'utf8')) as { providers: Record<string, { api?: string }> }
      expect(raw.providers[saved.id]?.api).toBe('openai-completions')

      expect(listCustomEndpoints(paths).map((e) => e.id)).toEqual([saved.id])

      // Pi 目录能识别该自定义 provider。
      const runtime = await createProviderRuntime(paths)
      expect(runtime.getModels(saved.id).map((m) => m.id)).toEqual(['llama3', 'qwen'])

      const remaining = removeCustomEndpoint(paths, saved.id)
      expect(remaining).toEqual([])
      expect(listCustomEndpoints(paths)).toEqual([])
    })
  })

  it('更新已有端点保留密钥（未重填时不丢），只读列表不返回明文', async () => {
    await withTempDir(async (dir) => {
      const paths = defaultProviderPaths(dir)
      const first = saveCustomEndpoint(paths, {
        name: '网关', baseUrl: 'http://gw/v1', apiKey: 'sk-keep', models: [{ id: 'm1' }],
      })
      const updated = saveCustomEndpoint(paths, {
        id: first.id, name: '网关2', baseUrl: 'http://gw2/v1', models: [{ id: 'm1' }, { id: 'm2' }],
      })
      expect(updated.id).toBe(first.id)
      expect(updated.hasKey).toBe(true)
      const raw = readFileSync(paths.modelsPath, 'utf8')
      // 内部 models.json 保留密钥（供 Pi 使用）；但列表视图只给 hasKey 布尔，不回读明文。
      expect(JSON.parse(raw).providers[first.id].apiKey).toBe('sk-keep')
      expect(JSON.stringify(listCustomEndpoints(paths))).not.toContain('sk-keep')
      expect(listCustomEndpoints(paths)[0]?.hasKey).toBe(true)
    })
  })

  it('探测端点把 OpenAI /models 归一化为模型列表', async () => {
    const fakeFetch = (async () => ({
      ok: true,
      json: async () => ({ data: [{ id: 'a' }, { id: 'b', name: 'B model' }, { nope: 1 }] }),
    })) as unknown as typeof fetch
    const models = await probeCustomEndpoint({ baseUrl: 'http://x/v1/' }, fakeFetch)
    expect(models).toEqual([{ id: 'a' }, { id: 'b', name: 'B model' }])

    const failing = (async () => ({ ok: false, status: 401, json: async () => ({}) })) as unknown as typeof fetch
    await expect(probeCustomEndpoint({ baseUrl: 'http://x' }, failing)).rejects.toThrow('HTTP 401')
    await expect(probeCustomEndpoint({ baseUrl: '' })).rejects.toThrow('baseUrl')
  })
})

describe('刷新提供方模型目录', () => {
  it('强制网络刷新并汇总失败 provider，不把单个失败抛给调用方', async () => {
    const calls: unknown[] = []
    const runtime = {
      refresh: async (options: unknown) => {
        calls.push(options)
        return { aborted: false, errors: new Map([['broken', new Error('catalog failed')]]) }
      },
    } as unknown as Awaited<ReturnType<typeof createProviderRuntime>>

    const result = await refreshProviderCatalogs(runtime, { providerId: 'opencode-go' })

    expect(calls).toEqual([{
      allowNetwork: true,
      force: true,
      providers: ['opencode-go'],
      signal: expect.any(AbortSignal),
    }])
    expect(result).toEqual({ aborted: false, failedProviders: ['broken'] })
  })
})
