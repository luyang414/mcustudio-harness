import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createCodingService } from '../src/coding-service.ts'
import { createRequestEvidence } from '../../../packages/runtime-pi/src/request-evidence.ts'

interface WireRequest {
  messages: Array<{ role: string; content?: unknown; tool_call_id?: string }>
  tools: Array<{ function: { name: string; parameters: { properties: Record<string, unknown> } } }>
}

it('当前空闲会话采用已保存的图片能力和 API 档位，恢复默认后立即拒绝图片', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coding-model-settings-wire-'))
  const agentDir = join(root, 'agent')
  const preferencesDir = mkdtempSync(join(tmpdir(), 'coding-model-settings-prefs-'))
  const providerId = 'commandcode'
  const modelId = 'deepseek/deepseek-v4.1-flash'
  const key = randomUUID()
  const captured: { authorization?: string | undefined; body: unknown }[] = []
  let releaseResponse!: () => void
  const responseGate = new Promise<void>(resolve => { releaseResponse = resolve })
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    captured.push({ authorization: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
    const frame = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({
      id: 'fixture', object: 'chat.completion.chunk', created: 1, model: modelId, choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`
    await responseGate
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(frame({ role: 'assistant', content: 'ok' }, null) + frame({}, 'stop') + 'data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Missing loopback port')
  mkdirSync(agentDir)
  const modelsDocument = JSON.stringify({ providers: { [providerId]: {
    baseUrl: `http://127.0.0.1:${address.port}/v1`, api: 'openai-completions', apiKey: key,
    compat: { supportsReasoningEffort: true, maxTokensField: 'max_tokens' },
    models: [{ id: modelId, name: 'Directory Flash', input: ['text'], reasoning: false, contextWindow: 100_000, maxTokens: 2048 }],
  } } })
  writeFileSync(join(agentDir, 'models.json'), modelsDocument)
  const prefs = join(preferencesDir, 'preferences.json')
  const service = createCodingService({ workspaceRoot: root, sessionId: 'model-settings', runId: 'model-settings',
    model: { providerId, modelId, api: 'openai-completions' } },
  { MCU_SANDBOX_MODE: 'read-only', MCU_PREFERENCE_DIR: preferencesDir, MCU_PI_AGENT_DIR: agentDir, MCU_STATE_ROOT: join(root, '.mcu-desktop') })
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgEpH7DwABpAE8k4sOtwAAAABJRU5ErkJggg=='
  const upload = { name: 'pixel.png', mediaType: 'image/png', data } as const
  try {
    await service.start()
    expect(await service.stageAttachment(upload)).toEqual({ kind: 'error', reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' })
    writeFileSync(prefs, JSON.stringify({ uiModels: { overrides: [{ providerId, modelId,
      name: 'My Flash', contextWindow: 200_000, maxTokens: 4096, vision: true,
      reasoning: { medium: 'provider-medium', high: 'provider-high' },
    }] } }))
    const attachment = await service.stageAttachment(upload)
    if (attachment.kind !== 'image') throw new Error('Expected image receipt')
    expect(await service.modelCatalog()).toContainEqual(expect.objectContaining({
      providerId, modelId, modelName: 'My Flash', reasoningEfforts: ['medium', 'high'], defaultEffort: 'high',
      defaults: { name: 'Directory Flash', contextWindow: 100_000, maxTokens: 2048, vision: false, reasoning: false },
    }))
    expect(await service.selectModel(providerId, modelId)).toBe(true)
    expect(service.snapshot().coding?.sessionId).toBe('model-settings')
    expect(service.snapshot().coding?.model).toMatchObject({ displayName: 'My Flash', reasoningEfforts: ['medium', 'high'] })
    expect(await service.submitAttachments('Inspect the picture', [attachment.receiptId])).toMatchObject({ accepted: true })
    await expect.poll(() => captured.length).toBe(1)
    expect(captured).toEqual([{ authorization: `Bearer ${key}`, body: expect.objectContaining({
      model: modelId, max_tokens: 4096, reasoning_effort: 'provider-high',
      messages: expect.arrayContaining([expect.objectContaining({ role: 'user', content: expect.arrayContaining([
        expect.objectContaining({ type: 'image_url', image_url: { url: `data:image/png;base64,${data}` } }),
      ]) })]),
    }) }])
    writeFileSync(prefs, '{}')
    expect(await service.selectModel(providerId, modelId)).toBe(false)
    expect(service.snapshot().coding?.model).toMatchObject({ displayName: 'My Flash', reasoningEfforts: ['medium', 'high'] })
    releaseResponse()
    await expect.poll(() => service.snapshot().coding?.settlement?.outcome).toBe('completed')
    expect(await service.stageAttachment(upload)).toEqual({ kind: 'error', reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' })
    expect(service.snapshot().coding?.model).toMatchObject({ displayName: 'Directory Flash', reasoningEfforts: [] })
    expect(service.snapshot().coding?.sessionId).toBe('model-settings')
    expect(readFileSync(join(agentDir, 'models.json'), 'utf8')).toBe(modelsDocument)
  } finally {
    releaseResponse()
    await service.dispose()
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    rmSync(preferencesDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

it.each([
  { label: 'ASCII', line: 'x'.repeat(1000), end: 48 },
  { label: 'reserved markers', line: '[mcu-status]'.repeat(300), end: 10 },
])('真实 Chat Completions 序列化保留读取续读、目录截断及持久重复提醒（$label）', async ({ line, end }) => {
  const root = mkdtempSync(join(tmpdir(), 'coding-wire-'))
  writeFileSync(join(root, 'large.txt'), Array.from({ length: 200 }, () => line).join('\n'))
  mkdirSync(join(root, 'many'))
  for (let index = 0; index < 1001; index++) writeFileSync(join(root, 'many', `file-${index}`), '')
  const key = randomUUID()
  const requests: WireRequest[] = []
  const authorizations: Array<string | undefined> = []
  const server = createServer(async (req, res) => {
    authorizations.push(req.headers.authorization)
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as WireRequest)
    const step = requests.length
    const tool = step <= 3 ? { name: 'read_file', arguments: JSON.stringify({ path: 'large.txt', limit: 200 }) }
      : step === 4 ? { name: 'list_files', arguments: JSON.stringify({ path: 'many' }) } : undefined
    const delta = tool === undefined ? { content: 'loopback complete' }
      : { tool_calls: [{ index: 0, id: `call_${step}`, type: 'function', function: tool }] }
    const chunk = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({
      id: 'chatcmpl-loopback', object: 'chat.completion.chunk', model: 'deepseek/deepseek-v4.1-flash', created: 1,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(chunk({ role: 'assistant' }, null) + chunk(delta, null) + chunk({}, tool === undefined ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Missing loopback port')
  const service = createCodingService({ workspaceRoot: root, sessionId: 'wire', runId: 'wire', model: {
    providerId: 'command-go', modelId: 'deepseek/deepseek-v4.1-flash', api: 'openai-completions',
    baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: key, contextWindow: 1_000_000, maxTokens: 16384, reasoning: false,
  } }, { MCU_SANDBOX_MODE: 'read-only', MCU_PREFERENCE_DIR: join(root, 'preferences'), MCU_PI_AGENT_DIR: join(root, 'agent'), MCU_STATE_ROOT: join(root, '.mcu-desktop') })
  try {
    await service.start()
    await service.prompt('Inspect the file and directory, then finish.')
    expect(requests).toHaveLength(5)
    expect(authorizations.every(value => value === `Bearer ${key}`)).toBe(true)
    const read = requests[3]!.messages.filter(message => message.role === 'tool').at(-1)!
    expect(Object.keys(read).sort()).toEqual(['content', 'role', 'tool_call_id'])
    expect(String(read.content).match(/<file [^>]+>/u)?.[0]).toBe(`<file path="large.txt" lines="1-${end}" total="200">`)
    expect(read.content).toEqual(expect.stringContaining(`Use offset=${end + 1} to continue.`))
    expect(read.content).not.toEqual(expect.stringContaining('[truncated]'))
    if (line.includes('[mcu-status]')) {
      expect(read.content).toEqual(expect.stringContaining('[mcu-status-escaped]'))
      expect(read.content).not.toEqual(expect.stringContaining('[mcu-status]'))
    }
    expect(JSON.stringify(requests[2]!.messages)).not.toContain('repeating the exact same tool call')
    expect(requests[3]!.messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes('repeating the exact same tool call'))).toBe(true)
    const listing = requests[4]!.messages.filter(message => message.role === 'tool').at(-1)!
    expect(listing.content).toEqual(expect.stringContaining('Directory listing capped: showing 1000 of 1001 entries. Use find_files'))
    const readSchema = requests[0]!.tools.find(tool => tool.function.name === 'read_file')!.function.parameters.properties
    expect(readSchema['offset']).toMatchObject({ type: 'integer', minimum: 1, default: 1 })
    expect(readSchema['limit']).toMatchObject({ type: 'integer', maximum: 2000, default: 2000 })
    expect(service.snapshot().coding?.settlement?.outcome).toBe('completed')
    // 01′：确认真实 Chat Completions wire 的 system 消息能被请求证据的双视角提取。
    expect(requests[0]!.messages[0]?.role).toBe('system')
    const probeDir = mkdtempSync(join(tmpdir(), 'wire-evidence-'))
    try {
      const probe = createRequestEvidence({ keyDir: probeDir })
      const wireEvidence = probe.request({ messages: requests[0]!.messages, tools: requests[0]!.tools }, undefined) as Record<string, unknown>
      expect(wireEvidence['version']).toBe(2)
      expect(typeof wireEvidence['wireSystemVersion']).toBe('string')
    } finally {
      rmSync(probeDir, { recursive: true, force: true })
    }
  } finally {
    await service.dispose()
    const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    server.closeAllConnections()
    await closed
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
