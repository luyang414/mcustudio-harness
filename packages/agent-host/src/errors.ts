/** Host 侧可判别的执行失败；错误码进入快照的 build.reason.code，不靠消息文本解析。 */

export interface CommandNotFoundDetail {
  readonly command: string
  readonly args: readonly string[]
}

export class CommandNotFoundError extends Error {
  readonly code = 'command-not-found'

  constructor(readonly detail: CommandNotFoundDetail) {
    super(`command not found in trusted PATH: ${detail.command}`)
    this.name = 'CommandNotFoundError'
  }
}
