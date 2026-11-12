/** 用户显式打开的交互终端；与模型命令工具分开，不注册为 Agent 工具。 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'

export interface CodingTerminalView {
  id: string
  output: string
  running: boolean
}

const OUTPUT_LIMIT = 200_000

/**
 * 最小交互 shell：以宿主用户权限运行，输入/输出按行管道转发。
 * 当前实现不宣称 PTY；UI 会显示它是“用户终端（管道模式）”，不冒充 Agent 沙箱。
 */
export class CodingTerminalManager {
  private child: ChildProcessWithoutNullStreams | undefined
  private currentId = ''
  private output = ''

  constructor(
    private readonly cwd: string,
    private readonly onData: () => void,
  ) {}

  open(): CodingTerminalView {
    if (this.child !== undefined) return this.view()!
    const shell = process.platform === 'win32'
      ? (process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe')
      : (process.env.SHELL ?? '/bin/sh')
    const args = process.platform === 'win32' ? ['/Q', '/K'] : ['-i']
    this.currentId = `terminal-${randomUUID()}`
    this.output = ''
    const child = spawn(shell, args, {
      cwd: this.cwd,
      env: process.env,
      windowsHide: true,
      stdio: 'pipe',
    })
    this.child = child
    child.stdout.on('data', (data: Buffer) => this.append(data))
    child.stderr.on('data', (data: Buffer) => this.append(data))
    child.on('exit', () => {
      if (this.child === child) {
        this.child = undefined
        this.onData()
      }
    })
    this.onData()
    return this.view()!
  }

  input(data: string): boolean {
    if (this.child === undefined) return false
    this.child.stdin.write(data)
    return true
  }

  resize(_cols: number, _rows: number): boolean {
    // 管道模式没有窗口尺寸可调；保留协议动作供未来 PTY 实现。
    return this.child !== undefined
  }

  close(): boolean {
    if (this.child === undefined) return false
    this.child.stdin.end()
    this.child.kill()
    this.child = undefined
    this.currentId = ''
    this.output = ''
    this.onData()
    return true
  }

  view(): CodingTerminalView | undefined {
    if (this.child === undefined && this.currentId === '') return undefined
    return { id: this.currentId, output: this.output, running: this.child !== undefined }
  }

  dispose(): void {
    this.close()
  }

  private append(data: Buffer): void {
    this.output += data.toString('utf8')
    if (this.output.length > OUTPUT_LIMIT) this.output = this.output.slice(-OUTPUT_LIMIT)
    this.onData()
  }
}
