import { createModelBinding } from '@agent-desktop/runtime-pi'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

function writeModels(agentDir: string, baseUrl: string, modelIds: readonly string[]): void {
  mkdirSync(agentDir, { recursive: true })
  writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: {
    'local-endpoint': {
      name: 'Local Endpoint', api: 'openai-completions', baseUrl,
      models: modelIds.map(id => ({ id, name: id, api: 'openai-completions', input: ['text'], contextWindow: 8192, maxTokens: 1024 })),
    },
  } }), 'utf8')
}

describe('回环免 key 模型的凭据占位', () => {
  it('无本地凭据的回环模型补占位凭据，使 Pi 发送前凭据门通过（非 -free 命名同样适用）', async () => {
    const agentDir = fixture.temp()
    writeModels(agentDir, 'http://127.0.0.1:9/v1', ['workbuddy/deepseek-v4.1-flash'])
    const binding = await createModelBinding({ providerId: 'local-endpoint', modelId: 'workbuddy/deepseek-v4.1-flash',
      api: 'openai-completions', baseUrl: 'http://127.0.0.1:9/v1' }, { agentDir })
    expect(binding.runtime.hasConfiguredAuth('local-endpoint')).toBe(true)
    binding.dispose()
  })

  it('非回环的远程模型不补占位凭据，避免掩盖缺失的凭据', async () => {
    const agentDir = fixture.temp()
    writeModels(agentDir, 'https://example.invalid/v1', ['demo/model-free', 'demo/paid-model'])
    for (const modelId of ['demo/model-free', 'demo/paid-model']) {
      const binding = await createModelBinding({ providerId: 'local-endpoint', modelId,
        api: 'openai-completions', baseUrl: 'https://example.invalid/v1' }, { agentDir })
      expect(binding.runtime.hasConfiguredAuth('local-endpoint')).toBe(false)
      binding.dispose()
    }
  })

  it('回环模型的首条消息写入历史，不再误报送达未知', async () => {
    const root = fixture.temp()
    const agentDir = fixture.temp()
    const preference = fixture.temp()
    writeModels(agentDir, 'http://127.0.0.1:9/v1', ['workbuddy/hy4flash-free'])
    const service = await fixture.open(root, undefined, { model: null, realModelBinding: true, env: {
      MCU_PI_AGENT_DIR: agentDir, MCU_PREFERENCE_DIR: preference,
      MCU_MODEL_PROVIDER: 'local-endpoint', MCU_MODEL_ID: 'workbuddy/hy4flash-free', MCU_MODEL_API: 'openai-completions',
      MCU_MODEL_BASE_URL: 'http://127.0.0.1:1/v1',
    } })
    await service.start()
    expect(service.snapshot().session.status).toBe('ready')
    expect(await service.submitRequest({ requestId: 'r1', text: '项目是干什么的' })).toMatchObject({ accepted: true })
    await expect.poll(() => service.snapshot().coding?.messages.some(message => message.role === 'user'), { timeout: 10_000 }).toBe(true)
    expect(service.snapshot().coding?.queue?.recovery).toBeUndefined()
  }, 30_000)

  it('会话内可切换到同一回环服务的非免费模型并保持已配置', async () => {
    const root = fixture.temp()
    const agentDir = fixture.temp()
    const preference = fixture.temp()
    writeModels(agentDir, 'http://127.0.0.1:1/v1', ['workbuddy/hy4flash-free', 'workbuddy/deepseek-v4.1-flash'])
    const service = await fixture.open(root, undefined, { model: null, realModelBinding: true, env: {
      MCU_PI_AGENT_DIR: agentDir, MCU_PREFERENCE_DIR: preference,
      MCU_MODEL_PROVIDER: 'local-endpoint', MCU_MODEL_ID: 'workbuddy/hy4flash-free', MCU_MODEL_API: 'openai-completions',
      MCU_MODEL_BASE_URL: 'http://127.0.0.1:1/v1',
    } })
    await service.start()
    expect(service.snapshot().coding?.model).toMatchObject({ providerId: 'local-endpoint', modelId: 'workbuddy/hy4flash-free', configured: true })
    expect(await service.selectModel('local-endpoint', 'workbuddy/deepseek-v4.1-flash')).toBe(true)
    expect(service.snapshot().coding?.model).toMatchObject({ providerId: 'local-endpoint', modelId: 'workbuddy/deepseek-v4.1-flash', configured: true })
    expect(service.snapshot().session.status).toBe('ready')
    // 切换后立刻发送也必须被受理，而不是“当前无法安全受理消息”。
    expect(await service.submitRequest({ requestId: 'after-switch', text: '切换后发送' })).toMatchObject({ accepted: true })
    await expect.poll(() => service.snapshot().coding?.messages.some(message => message.role === 'user'), { timeout: 10_000 }).toBe(true)
    expect(service.snapshot().coding?.queue?.recovery).toBeUndefined()
  }, 30_000)
})
