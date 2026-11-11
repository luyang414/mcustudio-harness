/** stdio 传输：spawn 子进程，按行收发 JSON-RPC；不经过 Shell，不继承宿主环境。 */

import { spawn, type ChildProcess } from 'node:child_process'
import {
  LineDecoder,
  encodeMessage,
  parseMessage,
  type JsonRpcMessage,
} from './protocol.js'
import { McpError } from './types.js'

export interface StdioTransportOptions {
  command: string
  args: readonly string[]
  cwd: string
  /** 显式环境：调用方负责白名单化，传输层不做继承。 */
  env: Record<string, string>
  onStderr?: (chunk: string) => void
  maxMessageBytes?: number
  /** 关闭时等待进程自行退出的时间；超时后 SIGKILL。 */
  closeTimeoutMs?: number
}

const DEFAULT_MAX_MESSAGE_BYTES = 4 * 1024 * 1024
const DEFAULT_CLOSE_TIMEOUT_MS = 2_000

export class StdioTransport {
  private child: ChildProcess | undefined
  private state: 'idle' | 'started' | 'closed' = 'idle'
  private readonly decoder: LineDecoder
  private readonly messageListeners = new Set<(message: JsonRpcMessage) => void>()
  private readonly errorListeners = new Set<(error: Error) => void>()
  private readonly closeListeners = new Set<() => void>()
  private closeEmitted = false
  private stderr = ''

  constructor(private readonly options: StdioTransportOptions) {
    this.decoder = new LineDecoder(options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES)
  }

  get pid(): number | undefined {
    return this.child?.pid
  }

  /** stderr 尾部（截断），服务器崩溃时用于诊断。 */
  get stderrTail(): string {
    return this.stderr
  }

  onMessage(listener: (message: JsonRpcMessage) => void): () => void {
    this.messageListeners.add(listener)
    return () => this.messageListeners.delete(listener)
  }

  onError(listener: (error: Error) => void): () => void {
    this.errorListeners.add(listener)
    return () => this.errorListeners.delete(listener)
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  async start(): Promise<void> {
    if (this.state === 'closed') throw new McpError('transport-error', 'transport is closed')
    if (this.state === 'started') throw new McpError('transport-error', 'transport already started')
    // shell:false 是关键：参数不被解释为命令行，配置里的 args 不会变成第二条命令。
    const child = spawn(this.options.command, [...this.options.args], {
      cwd: this.options.cwd,
      env: this.options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    })
    this.child = child
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => this.handleStdout(chunk))
    child.stderr?.on('data', (chunk: string) => this.handleStderr(chunk))
    // 服务器死亡后写 stdin 会 EPIPE；错误由 write 回调处理，这里再兜一层，
    // 否则流上的 'error' 事件没有监听者会直接终止宿主进程。
    child.stdin?.on('error', () => undefined)
    child.on('error', (error: Error) => {
      this.emitError(new McpError('transport-error', `mcp server process error: ${error.message}`))
      this.finish()
    })
    child.on('exit', (code, signal) => {
      const detail = signal === null ? `code ${code ?? 'null'}` : `signal ${signal}`
      // 正常关闭时 state 已是 closed，不再重复登记。
      if (this.state !== 'closed' && code !== 0) {
        this.emitError(new McpError('transport-closed', `mcp server exited unexpectedly (${detail})`))
      }
      this.finish()
    })
    await new Promise<void>((resolve, reject) => {
      const onSpawn = (): void => {
        cleanup()
        this.state = 'started'
        resolve()
      }
      const onError = (error: Error): void => {
        cleanup()
        reject(new McpError('transport-error', `failed to start mcp server: ${error.message}`))
      }
      const cleanup = (): void => {
        child.off('spawn', onSpawn)
        child.off('error', onError)
      }
      child.once('spawn', onSpawn)
      child.once('error', onError)
    })
  }

  async send(message: JsonRpcMessage): Promise<void> {
    const child = this.child
    if (child === undefined || this.state !== 'started' || child.stdin === null) {
      throw new McpError('not-connected', 'transport is not connected')
    }
    const text = encodeMessage(message)
    await new Promise<void>((resolve, reject) => {
      child.stdin?.write(text, 'utf8', (error) => {
        if (error) reject(new McpError('transport-closed', `write failed: ${error.message}`))
        else resolve()
      })
    })
  }

  async close(): Promise<void> {
    const child = this.child
    if (child === undefined || this.state === 'closed') {
      this.state = 'closed'
      this.emitClose()
      return
    }
    this.state = 'closed'
    const exited = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve()
        return
      }
      child.once('exit', () => resolve())
    })
    // 协议要求：stdin 关闭即视为客户端断开，服务器应自行退出。
    // 进程已退出时 stdin 可能已被销毁，再 end() 会抛 ERR_STREAM_DESTROYED。
    if (child.stdin !== null && !child.stdin.destroyed) child.stdin.end()
    const timeoutMs = this.options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS
    const first = await Promise.race([exited.then(() => 'exited' as const), delay(timeoutMs)])
    if (first !== 'exited') {
      child.kill('SIGTERM')
      const second = await Promise.race([exited.then(() => 'exited' as const), delay(timeoutMs)])
      if (second !== 'exited') {
        child.kill('SIGKILL')
        await Promise.race([exited, delay(timeoutMs)])
      }
    }
    this.emitClose()
  }

  private handleStdout(chunk: string): void {
    let lines: string[]
    try {
      lines = this.decoder.push(chunk)
    } catch (error) {
      this.emitError(error instanceof Error ? error : new McpError('invalid-message', String(error)))
      void this.close()
      return
    }
    for (const line of lines) {
      let message: JsonRpcMessage
      try {
        message = parseMessage(line)
      } catch (error) {
        this.emitError(error instanceof Error ? error : new McpError('invalid-message', String(error)))
        void this.close()
        return
      }
      for (const listener of Array.from(this.messageListeners)) listener(message)
    }
  }

  private handleStderr(chunk: string): void {
    // 只保留尾部：服务器日志可能无限增长，诊断只需要最后一段。
    this.stderr = (this.stderr + chunk).slice(-4_096)
    this.options.onStderr?.(chunk)
  }

  private finish(): void {
    const rest = this.decoder.flush()
    if (rest !== undefined) {
      this.emitError(new McpError('invalid-message', `connection closed with a partial message: ${rest.slice(0, 120)}`))
    }
    this.emitClose()
  }

  private emitError(error: Error): void {
    for (const listener of Array.from(this.errorListeners)) listener(error)
  }

  private emitClose(): void {
    if (this.closeEmitted) return
    this.closeEmitted = true
    for (const listener of Array.from(this.closeListeners)) listener()
  }
}

function delay(ms: number): Promise<'timeout'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), ms)
    timer.unref?.()
  })
}
