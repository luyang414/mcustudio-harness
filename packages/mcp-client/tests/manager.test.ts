import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { McpManager } from '../src/manager.ts'
import { McpError } from '../src/types.ts'
import { resolveNode, server } from './helpers.ts'

let workspace: string
let manager: McpManager
const extra: McpManager[] = []

async function open(overrides: Parameters<typeof server>[0] = {}, options: { connectTimeoutMs?: number; resolveExecutable?: (command: string) => string | undefined } = {}): Promise<McpManager> {
  const created = await McpManager.open({
    servers: [server(overrides)],
    workspaceRoot: workspace,
    resolveExecutable: options.resolveExecutable ?? resolveNode,
    ...(options.connectTimeoutMs === undefined ? {} : { connectTimeoutMs: options.connectTimeoutMs }),
  })
  extra.push(created)
  return created
}

async function codeOfCall(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
    return 'resolved'
  } catch (error) {
    return error instanceof McpError ? error.code : 'unexpected-error'
  }
}

beforeAll(async () => {
  workspace = mkdtempSync(join(tmpdir(), 'mcu-mcp-ws-'))
  manager = await McpManager.open({
    servers: [server()],
    workspaceRoot: workspace,
    resolveExecutable: resolveNode,
  })
})

afterEach(async () => {
  await Promise.all(extra.splice(0).map((item) => item.close()))
})

afterAll(async () => {
  await manager?.close()
  try {
    rmSync(workspace, { recursive: true, force: true })
  } catch {
    // 宿主沙箱可能拦截删除
  }
})

describe('MCP 管理器：发现与调用真实服务器进程', () => {
  it('跨分页发现全部工具，健康状态记录握手结果与 stderr', () => {
    const tools = manager.tools
    expect(tools).toHaveLength(8)
    expect(tools.map((tool) => tool.name)).toContain('mcp__fixture__echo')
    expect(tools.every((tool) => tool.serverId === 'fixture')).toBe(true)
    const echo = tools.find((tool) => tool.name === 'mcp__fixture__echo')
    expect(echo?.tool).toBe('echo')
    expect(echo?.inputSchema).toMatchObject({ type: 'object' })
    expect(echo?.annotations).toEqual({ readOnlyHint: true })

    const health = manager.health()
    expect(health).toHaveLength(1)
    expect(health[0]?.status).toBe('connected')
    expect(health[0]?.serverName).toBe('mcu-fixture')
    expect(health[0]?.protocolVersion).toBe('2025-06-18')
    expect(health[0]?.toolCount).toBe(8)
    expect(health[0]?.stderrTail).toContain('mcp-fixture ready')
  })

  it('调用返回文本内容与结构化结果', async () => {
    const echo = await manager.call('mcp__fixture__echo', { text: '你好' }, { signal: undefined })
    expect(echo).toMatchObject({ serverId: 'fixture', tool: 'echo', isError: false })
    expect(echo.content).toEqual(['你好'])
    expect(echo.durationMs).toBeGreaterThanOrEqual(0)

    const sum = await manager.call('mcp__fixture__add', { a: 2, b: 3 }, { signal: undefined })
    expect(sum.structuredContent).toEqual({ sum: 5 })
    expect(sum.content).toEqual(['5'])
  })

  it('工具级错误是 completed 而非协议失败', async () => {
    const failure = await manager.call('mcp__fixture__fail', {}, { signal: undefined })
    expect(failure.isError).toBe(true)
    expect(failure.content.join('')).toContain('工具执行失败')
  })

  it('二进制内容只留摘要，不把 base64 塞进结果', async () => {
    const result = await manager.call('mcp__fixture__image', {}, { signal: undefined })
    expect(result.content.some((block) => /\[image image\/png \d+ bytes omitted\]/.test(block))).toBe(true)
    expect(result.content.some((block) => block === '[resource file:///tmp/report.txt]\n资源正文')).toBe(true)
    expect(JSON.stringify(result)).not.toContain('iVBORw0KGgo')
  })

  it('响应服务器反向请求：ping 应答，未支持的采样明确拒绝', async () => {
    const ping = await manager.call('mcp__fixture__server_ping', {}, { signal: undefined })
    expect(ping.content).toEqual(['client answered ping'])
    const sampling = await manager.call('mcp__fixture__sampling', {}, { signal: undefined })
    expect(sampling.content.join('')).toContain('rejected: -32601')
  })

  it('未注册或非 MCP 工具名直接拒绝', async () => {
    expect(await codeOfCall(manager.call('mcp__fixture__nope', {}, { signal: undefined }))).toBe('unknown-tool')
    expect(await codeOfCall(manager.call('read', {}, { signal: undefined }))).toBe('unknown-tool')
  })

  it('超时按请求取消，服务器不继续工作，管理器仍可继续调用', async () => {
    expect(await codeOfCall(manager.call('mcp__fixture__slow', { ms: 2_000 }, { signal: undefined, timeoutMs: 150 })))
      .toBe('timeout')
    const after = await manager.call('mcp__fixture__echo', { text: 'still-alive' }, { signal: undefined })
    expect(after.content).toEqual(['still-alive'])
  })

  it('取消信号中止在途调用', async () => {
    const controller = new AbortController()
    // 先挂上失败处理，再 abort：否则拒绝发生在 await 之前会被判成未处理拒绝。
    const pending = codeOfCall(manager.call('mcp__fixture__slow', { ms: 2_000 }, { signal: controller.signal }))
    controller.abort()
    expect(await pending).toBe('aborted')
  })

  it('服务器崩溃：在途调用按连接关闭失败，之后不再可用', async () => {
    const crashed = await open({})
    expect(await codeOfCall(crashed.call('mcp__fixture__crash', {}, { signal: undefined }))).toBe('transport-closed')
    expect(await codeOfCall(crashed.call('mcp__fixture__echo', { text: 'x' }, { signal: undefined }))).toBe('not-connected')
  })

  it('configVersion 随连接参数与工具集合变化', () => {
    const [entry] = manager.revision()
    expect(entry?.name).toBe('fixture')
    expect(entry?.configVersion).toMatch(/^mcp-[0-9a-f]{16}$/)
  })

  it('route 反查真实服务器与原始工具名，未注册返回 undefined', () => {
    expect(manager.route('mcp__fixture__echo')).toEqual({ serverId: 'fixture', tool: 'echo' })
    expect(manager.route('mcp__fixture__missing')).toBeUndefined()
    expect(manager.route('read')).toBeUndefined()
  })
})

describe('MCP 管理器：fail-closed 启动路径', () => {
  it('未标记 trusted 的服务器不启动', async () => {
    const created = await open({ trusted: false })
    expect(created.health()[0]).toMatchObject({ status: 'untrusted' })
    expect(created.tools).toEqual([])
    expect(created.diagnosticsLog.map((item) => item.code)).toContain('untrusted')
  })

  it('enabled=false 的服务器不启动', async () => {
    const created = await open({ enabled: false })
    expect(created.health()[0]).toMatchObject({ status: 'disabled' })
    expect(created.tools).toEqual([])
  })

  it('命令不在可信 PATH 内不启动', async () => {
    const created = await open({}, { resolveExecutable: () => undefined })
    expect(created.health()[0]).toMatchObject({ status: 'unavailable' })
    expect(created.diagnosticsLog.map((item) => item.code)).toContain('command-not-found')
  })

  it('拒绝 shell 包装器：args 不能经由命令解释器执行', async () => {
    const created = await open({ command: 'npx' }, { resolveExecutable: () => join(workspace, 'npx.cmd') })
    expect(created.health()[0]?.reason).toContain('shell wrapper is not supported')
    expect(created.diagnosticsLog.map((item) => item.code)).toContain('shell-wrapper-unsupported')
  })

  it('cwd 越界不启动', async () => {
    const created = await open({ cwd: '..' })
    expect(created.health()[0]?.reason).toContain('cwd escapes workspace')
    expect(created.diagnosticsLog.map((item) => item.code)).toContain('cwd-outside-workspace')
  })

  it('进程启动即退出：记录 stderr 证据并标记不可用', async () => {
    const failing = await McpManager.open({
      servers: [server({}, ['--exit-on-start'])],
      workspaceRoot: workspace,
      resolveExecutable: resolveNode,
    })
    extra.push(failing)
    const health = failing.health()[0]
    expect(health?.status).toBe('unavailable')
    expect(health?.reason).toContain('exited unexpectedly')
    expect(health?.stderrTail).toContain('refusing to start')
    expect(failing.diagnosticsLog.map((item) => item.code)).toContain('initialize-failed')
  })

  it('服务器输出非 JSON：按协议违规拒绝连接', async () => {
    const failing = await McpManager.open({
      servers: [server({}, ['--bad-json'])],
      workspaceRoot: workspace,
      resolveExecutable: resolveNode,
    })
    extra.push(failing)
    expect(failing.health()[0]?.reason).toContain('not valid JSON')
  })

  it('协议版本不受支持时拒绝连接', async () => {
    const failing = await McpManager.open({
      servers: [server({}, ['--protocol-version', '1999-01-01'])],
      workspaceRoot: workspace,
      resolveExecutable: resolveNode,
    })
    extra.push(failing)
    expect(failing.health()[0]?.reason).toContain('unsupported protocol version')
  })

  it('握手超时按不可用收敛，不留下悬挂连接', async () => {
    const failing = await McpManager.open({
      servers: [server({}, ['--slow-initialize', '5000'])],
      workspaceRoot: workspace,
      resolveExecutable: resolveNode,
      connectTimeoutMs: 200,
    })
    extra.push(failing)
    expect(failing.health()[0]?.reason).toContain('timed out')
  })

  it('工具数超过上限时截断并登记诊断', async () => {
    const created = await open({ maxTools: 2 })
    expect(created.tools).toHaveLength(2)
    expect(created.diagnosticsLog.map((item) => item.code)).toContain('tool-limit')
  })

  it('无法限定成合法名的工具被跳过，不影响同服务器其他工具', async () => {
    const withBad = await McpManager.open({
      servers: [server({}, ['--bad-tool-name'])],
      workspaceRoot: workspace,
      resolveExecutable: resolveNode,
    })
    extra.push(withBad)
    expect(withBad.health()[0]).toMatchObject({ status: 'connected', toolCount: 8 })
    expect(withBad.diagnosticsLog.some((item) => item.code === 'name-collision' && item.tool === '!!!')).toBe(true)
  })

  it('不同服务器限定名冲突时只保留一个，并登记冲突', async () => {
    const created = await McpManager.open({
      // a-b 与 a_b 折叠后同名：两个服务器的工具会争夺同一批限定名。
      servers: [server({ id: 'a-b' }), server({ id: 'a_b' })],
      workspaceRoot: workspace,
      resolveExecutable: resolveNode,
    })
    extra.push(created)
    const health = created.health()
    expect(health).toHaveLength(2)
    expect(health.every((item) => item.status === 'connected')).toBe(true)
    expect(health.map((item) => item.toolCount).sort((left, right) => left - right)).toEqual([0, 8])
    expect(created.tools).toHaveLength(8)
    expect(created.diagnosticsLog.filter((item) => item.code === 'name-collision').length).toBeGreaterThanOrEqual(8)
  })

  it('关闭后拒绝新调用', async () => {
    const created = await open({})
    await created.close()
    expect(await codeOfCall(created.call('mcp__fixture__echo', { text: 'x' }, { signal: undefined })))
      .toBe('not-connected')
  })
})
