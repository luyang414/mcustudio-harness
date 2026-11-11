import { describe, expect, it } from 'vitest'
import { StdioTransport } from '../src/transport.ts'

function transport(args: readonly string[], overrides: { maxMessageBytes?: number; closeTimeoutMs?: number } = {}) {
  return new StdioTransport({
    command: process.execPath,
    args,
    cwd: process.cwd(),
    env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' },
    ...(overrides.maxMessageBytes === undefined ? {} : { maxMessageBytes: overrides.maxMessageBytes }),
    ...(overrides.closeTimeoutMs === undefined ? {} : { closeTimeoutMs: overrides.closeTimeoutMs }),
  })
}

describe('stdio 传输生命周期', () => {
  it('未启动时发送按 not-connected 拒绝', async () => {
    const t = transport(['-e', 'process.exit(0)'])
    await expect(t.send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }))
      .rejects.toMatchObject({ code: 'not-connected' })
  })

  it('重复启动被拒；未启动时关闭是幂等的', async () => {
    const idle = transport(['-e', 'process.exit(0)'])
    let closed = 0
    idle.onClose(() => { closed += 1 })
    await idle.close()
    expect(closed).toBe(1)
    await idle.close()
    expect(closed).toBe(1)
    await expect(idle.start()).rejects.toMatchObject({ code: 'transport-error' })

    const live = transport(['-e', 'setTimeout(() => process.exit(0), 50)'])
    await live.start()
    await expect(live.start()).rejects.toMatchObject({ code: 'transport-error' })
    await live.close()
  })

  it('服务器写出半条消息后退出：登记截断而不是丢弃', async () => {
    const t = transport(['-e', 'process.stdout.write("{\\"jsonrpc\\":\\"2.0\\""); process.exit(0)'])
    const errors: Error[] = []
    const closed = new Promise<void>((resolve) => t.onClose(resolve))
    t.onError((error) => errors.push(error))
    await t.start()
    await closed
    expect(errors.map((error) => (error as { code?: string }).code)).toContain('invalid-message')
    expect(errors.some((error) => error.message.includes('partial message'))).toBe(true)
    // 进程已自行退出后再关闭：直接走已退出分支，不重复发信号。
    await t.close()
  })

  it('关闭会升级信号：忽略 stdin EOF 与 SIGTERM 的服务器最终被 SIGKILL', async () => {
    const t = transport([
      '-e',
      'process.on("SIGTERM", () => {}); process.stdin.resume(); setInterval(() => {}, 1000)',
    ], { closeTimeoutMs: 80 })
    await t.start()
    const startedAt = Date.now()
    await t.close()
    // 必须先等满第一轮超时（stdin EOF 无效），再进入信号升级。
    // POSIX 会再等第二轮 SIGTERM 超时；Windows 的 SIGTERM 语义等同强制终止，故只断言下界。
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(80)
    expect(t.stderrTail).toBe('')
  })

  it('超长未换行消息按协议违规拒收并关闭连接', async () => {
    const t = transport(['-e', 'process.stdout.write("x".repeat(4096)); setTimeout(() => process.exit(0), 200)'], {
      maxMessageBytes: 128,
    })
    const errors: Error[] = []
    const closed = new Promise<void>((resolve) => t.onClose(resolve))
    t.onError((error) => errors.push(error))
    await t.start()
    await closed
    expect(errors.map((error) => (error as { code?: string }).code)).toContain('message-too-large')
  })

  it('正常握手后 stderr 尾部可读，关闭会让服务器自行退出', async () => {
    const t = transport(['-e', 'process.stderr.write("ready\\n"); process.stdin.resume(); process.stdin.on("end", () => process.exit(0))'], {
      closeTimeoutMs: 500,
    })
    const messages: unknown[] = []
    t.onMessage((message) => messages.push(message))
    await t.start()
    await t.send({ jsonrpc: '2.0', id: 1, method: 'ping', params: {} })
    await t.close()
    expect(t.stderrTail).toContain('ready')
    expect(messages).toEqual([])
  })
})
