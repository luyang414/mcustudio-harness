import { describe, expect, it, vi } from 'vitest'
import { McpClient, normalizeContent, type ClientTransport } from '../src/client.ts'
import type { JsonRpcMessage, JsonRpcRequest } from '../src/protocol.ts'
import { McpError } from '../src/types.ts'

/** 脚本化传输：同步应答，用来覆盖协议分支而不必起子进程。 */
class ScriptedTransport implements ClientTransport {
  readonly sent: JsonRpcMessage[] = []
  stderrTail = 'scripted-stderr'
  handler: ((message: JsonRpcRequest) => void) | undefined
  private readonly messages = new Set<(message: JsonRpcMessage) => void>()
  private readonly errors = new Set<(error: Error) => void>()
  private readonly closes = new Set<() => void>()

  async send(message: JsonRpcMessage): Promise<void> {
    this.sent.push(message)
    if (this.handler !== undefined && 'method' in message && 'id' in message) {
      this.handler(message as JsonRpcRequest)
    }
  }

  async close(): Promise<void> {
    for (const listener of Array.from(this.closes)) listener()
  }

  onMessage(listener: (message: JsonRpcMessage) => void): () => void {
    this.messages.add(listener)
    return () => this.messages.delete(listener)
  }

  onError(listener: (error: Error) => void): () => void {
    this.errors.add(listener)
    return () => this.errors.delete(listener)
  }

  onClose(listener: () => void): () => void {
    this.closes.add(listener)
    return () => this.closes.delete(listener)
  }

  receive(message: JsonRpcMessage): void {
    for (const listener of Array.from(this.messages)) listener(message)
  }

  fail(error: Error): void {
    for (const listener of Array.from(this.errors)) listener(error)
    // 真实传输在报错后必然关闭连接；脚本化传输保持同一语义。
    for (const listener of Array.from(this.closes)) listener()
  }

  requestOf(method: string): JsonRpcRequest | undefined {
    return this.sent.find((message): message is JsonRpcRequest => 'method' in message && message.method === method)
  }

  notifications(): JsonRpcMessage[] {
    return this.sent.filter((message) => 'method' in message && !('id' in message))
  }
}

const INIT = {
  protocolVersion: '2025-06-18',
  capabilities: { tools: {} },
  serverInfo: { name: 'scripted', version: '1.0.0' },
  instructions: 'test',
}

function client(transport: ScriptedTransport, overrides: { protocolVersion?: '2025-06-18'; defaultTimeoutMs?: number } = {}) {
  return new McpClient(transport, {
    clientInfo: { name: 'test-client', version: '0.0.0' },
    roots: [{ uri: 'file:///workspace', name: 'workspace' }],
    ...(overrides.protocolVersion === undefined ? {} : { protocolVersion: overrides.protocolVersion }),
    ...(overrides.defaultTimeoutMs === undefined ? {} : { defaultTimeoutMs: overrides.defaultTimeoutMs }),
  })
}

function autoInitialize(transport: ScriptedTransport, result: unknown = INIT): void {
  transport.handler = (message) => {
    if (message.method === 'initialize') transport.receive({ jsonrpc: '2.0', id: message.id, result })
  }
}

describe('MCP 客户端协议分支', () => {
  it('握手：发送 initialize → 收到协商结果 → 发送 initialized 通知', async () => {
    const transport = new ScriptedTransport()
    autoInitialize(transport)
    const mcp = client(transport)
    const result = await mcp.initialize()
    expect(result).toEqual({
      protocolVersion: '2025-06-18',
      serverInfo: { name: 'scripted', version: '1.0.0' },
      instructions: 'test',
    })
    expect(mcp.connectionState).toBe('ready')
    expect(transport.requestOf('initialize')?.params).toMatchObject({
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'test-client', version: '0.0.0' },
      capabilities: { roots: { listChanged: false } },
    })
    expect(transport.notifications().map((message) => (message as { method: string }).method))
      .toEqual(['notifications/initialized'])
  })

  it('握手结果缺字段时用安全默认值，不伪造服务器身份', async () => {
    const transport = new ScriptedTransport()
    autoInitialize(transport, { protocolVersion: '2025-03-26' })
    const mcp = client(transport)
    const result = await mcp.initialize()
    expect(result.serverInfo).toEqual({ name: 'unknown', version: 'unknown' })
    expect('instructions' in result).toBe(false)
  })

  it('协议版本不受支持直接拒绝', async () => {
    const transport = new ScriptedTransport()
    autoInitialize(transport, { ...INIT, protocolVersion: '1999-01-01' })
    await expect(client(transport).initialize()).rejects.toMatchObject({ code: 'unsupported-protocol-version' })
  })

  it('握手结果不是对象按协议违规拒绝', async () => {
    const transport = new ScriptedTransport()
    autoInitialize(transport, 'nope')
    await expect(client(transport).initialize()).rejects.toMatchObject({ code: 'invalid-message' })
  })

  it('重复 initialize 被拒', async () => {
    const transport = new ScriptedTransport()
    autoInitialize(transport)
    const mcp = client(transport)
    await mcp.initialize()
    await expect(mcp.initialize()).rejects.toMatchObject({ code: 'transport-error' })
  })

  it('应答服务器反向请求：ping 与 roots/list 答 result，采样类答 -32601', async () => {
    const transport = new ScriptedTransport()
    autoInitialize(transport)
    const mcp = client(transport)
    await mcp.initialize()

    transport.receive({ jsonrpc: '2.0', id: 'srv-1', method: 'ping' })
    transport.receive({ jsonrpc: '2.0', id: 'srv-2', method: 'roots/list' })
    transport.receive({ jsonrpc: '2.0', id: 'srv-3', method: 'sampling/createMessage' })
    await Promise.resolve()

    const replies = transport.sent.filter((message) => 'id' in message && typeof message.id === 'string')
    expect(replies[0]).toMatchObject({ id: 'srv-1', result: {} })
    expect(replies[1]).toMatchObject({ id: 'srv-2', result: { roots: [{ uri: 'file:///workspace', name: 'workspace' }] } })
    expect(replies[2]).toMatchObject({ id: 'srv-3', error: { code: -32601 } })
  })

  it('服务器日志与工具变更通知进入观察口', async () => {
    const transport = new ScriptedTransport()
    autoInitialize(transport)
    const logs: Array<[string, string]> = []
    const mcp = new McpClient(transport, {
      clientInfo: { name: 'test-client', version: '0.0.0' },
      onServerLog: (level, message) => logs.push([level, message]),
    })
    await mcp.initialize()
    transport.receive({
      jsonrpc: '2.0',
      method: 'notifications/message',
      params: { level: 'warning', data: 'disk low' },
    })
    transport.receive({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
    expect(logs).toEqual([['warning', 'disk low']])
    expect(mcp.toolsListChanged).toBe(true)
  })

  it('忽略未知 id 与 null id 的响应，不影响后续请求', async () => {
    const transport = new ScriptedTransport()
    autoInitialize(transport)
    const mcp = client(transport)
    await mcp.initialize()
    transport.receive({ jsonrpc: '2.0', id: 999, result: {} })
    transport.receive({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })
    transport.handler = (message) => {
      if (message.method === 'ping') transport.receive({ jsonrpc: '2.0', id: message.id, result: {} })
    }
    await expect(mcp.request('ping', {}, {})).resolves.toEqual({})
  })

  it('服务器错误响应转成 server-error 并带原始错误对象', async () => {
    const transport = new ScriptedTransport()
    autoInitialize(transport)
    const mcp = client(transport)
    await mcp.initialize()
    transport.handler = (message) => {
      if (message.method === 'tools/call') {
        transport.receive({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'bad params' } })
      }
    }
    await expect(mcp.callTool('x', {}, {})).rejects.toMatchObject({
      code: 'server-error',
      message: 'bad params (code -32602)',
    })
  })

  it('请求前已取消不发消息；关闭后请求按 not-connected 拒绝', async () => {
    const transport = new ScriptedTransport()
    autoInitialize(transport)
    const mcp = client(transport)
    await mcp.initialize()
    const controller = new AbortController()
    controller.abort()
    await expect(mcp.request('ping', {}, { signal: controller.signal })).rejects.toMatchObject({ code: 'aborted' })

    await mcp.close()
    expect(mcp.connectionState).toBe('closed')
    await expect(mcp.request('ping', {}, {})).rejects.toMatchObject({ code: 'not-connected' })
    // 关闭后通知静默丢弃，不再写传输。
    const before = transport.sent.length
    await mcp.notify('notifications/cancelled', {})
    expect(transport.sent).toHaveLength(before)
    // 重复关闭是幂等的。
    await expect(mcp.close()).resolves.toBeUndefined()
  })

  it('传输层报错/关闭时，在途请求按连接关闭收敛', async () => {
    const transport = new ScriptedTransport()
    autoInitialize(transport)
    const mcp = client(transport)
    await mcp.initialize()
    transport.handler = undefined
    const pending = mcp.request('ping', {}, {})
    transport.receive({ jsonrpc: '2.0', id: 12345, result: {} })
    transport.fail(new McpError('transport-closed', 'server exited'))
    await expect(pending).rejects.toMatchObject({ code: 'transport-closed' })
    expect(mcp.connectionState).toBe('closed')

    const second = new ScriptedTransport()
    autoInitialize(second)
    const other = client(second)
    await other.initialize()
    second.handler = undefined
    const hanging = other.request('ping', {}, {})
    await second.close()
    await expect(hanging).rejects.toMatchObject({ code: 'transport-closed' })
  })

  it('分页拉取工具列表，并对非法形状报协议错误', async () => {
    const transport = new ScriptedTransport()
    autoInitialize(transport)
    const mcp = client(transport)
    await mcp.initialize()
    const pages = [
      { tools: [{ name: 'a', description: 'A', inputSchema: { type: 'object' } }], nextCursor: 'p2' },
      { tools: [{ name: 'b' }] },
    ]
    let index = 0
    transport.handler = (message) => {
      if (message.method === 'tools/list') {
        transport.receive({ jsonrpc: '2.0', id: message.id, result: pages[index] })
        index += 1
      }
    }
    const tools = await mcp.listTools({})
    expect(tools.map((tool) => tool.name)).toEqual(['a', 'b'])
    expect(tools[1]?.inputSchema).toEqual({ type: 'object', properties: {} })
    expect(tools[1]?.description).toBe('')

    index = 0
    transport.handler = (message) => {
      if (message.method === 'tools/list') transport.receive({ jsonrpc: '2.0', id: message.id, result: { tools: 'nope' } })
    }
    await expect(mcp.listTools({})).rejects.toMatchObject({ code: 'invalid-message' })

    transport.handler = (message) => {
      if (message.method === 'tools/list') {
        transport.receive({ jsonrpc: '2.0', id: message.id, result: { tools: [{ description: 'no name' }] } })
      }
    }
    await expect(mcp.listTools({})).rejects.toMatchObject({ code: 'invalid-message' })
  })

  it('callTool 结果不是对象时报协议错误', async () => {
    const transport = new ScriptedTransport()
    autoInitialize(transport)
    const mcp = client(transport)
    await mcp.initialize()
    transport.handler = (message) => {
      if (message.method === 'tools/call') transport.receive({ jsonrpc: '2.0', id: message.id, result: [] })
    }
    await expect(mcp.callTool('x', {}, {})).rejects.toMatchObject({ code: 'invalid-message' })
  })

  it('发送失败：McpError 原样抛出，非 McpError 包成 transport-closed', async () => {
    const failing = new ScriptedTransport()
    autoInitialize(failing)
    const mcp = client(failing)
    await mcp.initialize()
    failing.send = async () => {
      throw new McpError('not-connected', 'pipe closed')
    }
    await expect(mcp.request('ping', {}, {})).rejects.toMatchObject({ code: 'not-connected' })

    const broken = new ScriptedTransport()
    autoInitialize(broken)
    const other = client(broken)
    await other.initialize()
    broken.send = async () => {
      throw new Error('EPIPE')
    }
    await expect(other.request('ping', {}, {})).rejects.toMatchObject({
      code: 'transport-closed',
      message: 'Error: EPIPE',
    })
  })

  it('在途请求被取消：立即拒绝并通知服务器取消', async () => {
    const transport = new ScriptedTransport()
    autoInitialize(transport)
    const mcp = client(transport)
    await mcp.initialize()
    transport.handler = undefined
    const controller = new AbortController()
    const pending = mcp.request('ping', {}, { signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'aborted' })
    expect(
      transport.notifications().some((message) => {
        const params = (message as { params?: { reason?: string } }).params
        return (message as { method: string }).method === 'notifications/cancelled' && params?.reason === 'aborted'
      }),
    ).toBe(true)
  })

  it('超时按 timeout 收敛，并向服务器发取消通知', async () => {
    vi.useFakeTimers()
    try {
      const transport = new ScriptedTransport()
      autoInitialize(transport)
      const mcp = client(transport)
      await mcp.initialize()
      transport.handler = undefined
      const pending = mcp.request('ping', {}, { timeoutMs: 50 })
      const assertion = expect(pending).rejects.toMatchObject({ code: 'timeout' })
      await vi.advanceTimersByTimeAsync(60)
      await assertion
      expect(transport.notifications().some((message) => (message as { method: string }).method === 'notifications/cancelled'))
        .toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('MCP 内容规范化', () => {
  it('文本透传，图片/音频/resource 只留摘要', () => {
    expect(normalizeContent([
      { type: 'text', text: 'hello' },
      { type: 'image', mimeType: 'image/png', data: 'AAAA' },
      { type: 'audio', mimeType: 'audio/wav', data: 'AAAA' },
      { type: 'resource', resource: { uri: 'file:///a.txt', text: 'body' } },
      { type: 'resource', resource: { uri: 'file:///b.bin' } },
      { type: 'resource_link', uri: 'file:///c.txt' },
      { type: 'video', data: 'x' },
      'garbage',
    ])).toEqual([
      'hello',
      '[image image/png 3 bytes omitted]',
      '[audio audio/wav 3 bytes omitted]',
      '[resource file:///a.txt]\nbody',
      '[resource file:///b.bin]',
      '[resource_link file:///c.txt]',
      '[unsupported content: video]',
    ])
  })

  it('非数组返回空；超量块被截断并标注', () => {
    expect(normalizeContent(undefined)).toEqual([])
    expect(normalizeContent('x')).toEqual([])
    const blocks = Array.from({ length: 300 }, () => ({ type: 'text', text: 'x' }))
    const normalized = normalizeContent(blocks)
    expect(normalized).toHaveLength(257)
    expect(normalized[256]).toBe('[44 blocks omitted]')
  })

  it('单个超大文本块被截断，避免挤爆上下文', () => {
    const text = 'x'.repeat(300_000)
    const [normalized] = normalizeContent([{ type: 'text', text }])
    expect(normalized?.length).toBeLessThan(text.length)
    expect(normalized).toContain('[truncated')
  })
})
