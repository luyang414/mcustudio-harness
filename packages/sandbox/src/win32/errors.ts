/** Win32 调用失败与 ACL 后端不可用错误。 */

export class Win32Error extends Error {
  readonly api: string
  readonly win32Code: number

  constructor(api: string, win32Code: number, detail?: string) {
    super(`${api} failed (Win32 ${win32Code})${detail === undefined ? '' : `: ${detail}`}`)
    this.name = 'Win32Error'
    this.api = api
    this.win32Code = win32Code
  }
}

export type AclUnavailableReason = 'platform' | 'ffi-missing' | 'token' | 'job'

/** ACL 后端不可用：调用方必须显式降级或拒绝，不能静默按无隔离执行。 */
export class AclUnavailableError extends Error {
  readonly reason: AclUnavailableReason

  constructor(reason: AclUnavailableReason, detail: string, options?: { cause?: unknown }) {
    super(`ACL sandbox unavailable (${reason}): ${detail}`, options)
    this.name = 'AclUnavailableError'
    this.reason = reason
  }
}
