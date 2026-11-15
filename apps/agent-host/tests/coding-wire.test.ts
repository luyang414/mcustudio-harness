import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
  } }, { MCU_SANDBOX_MODE: 'read-only', MCU_PREFERENCE_DIR: join(root, 'preferences'), MCU_PI_AGENT_DIR: join(root, 'agent') })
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
