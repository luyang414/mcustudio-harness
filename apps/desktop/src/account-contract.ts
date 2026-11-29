/** 独立账号模块的 main/renderer 契约；不参与本地工程、知识包或权限判断。 */

export interface AccountUser {
  readonly userName: string
  readonly nickName?: string
  readonly email?: string
  readonly status?: string
  readonly avatar?: string
  readonly createTime?: string
  readonly loginDate?: string
}

export interface AccountSessionView {
  readonly authenticated: boolean
  readonly user?: AccountUser
  /** 网络/服务不可用时的非阻断提示；不影响本地功能。 */
  readonly problem?: string
}

export interface AccountLoginInput {
  readonly username: string
  readonly password: string
  readonly code?: string
  readonly uuid?: string
}

export interface AccountRegisterInput {
  readonly userName: string
  readonly email: string
  readonly password: string
  readonly confirmPassword: string
  readonly uuid: string
  readonly code: string
}

export interface AccountMailCodeInput {
  readonly type: 'register' | 'change_password'
  readonly email: string
  readonly uuid: string
}

export interface AccountMailCodeResult {
  readonly traceId?: string
}

export interface AccountEmailCodeInput {
  readonly email: string
  readonly uuid: string
  readonly code: string
}

export interface AccountResetPasswordInput {
  readonly email: string
  readonly password: string
  readonly confirmPassword: string
  readonly uuid: string
  readonly code: string
}

export interface AccountChangePasswordInput {
  readonly oldPassword: string
  readonly newPassword: string
}

export interface AccountApi {
  state(): Promise<AccountSessionView>
  login(input: AccountLoginInput): Promise<AccountSessionView>
  register(input: AccountRegisterInput): Promise<void>
  sendMailCode(input: AccountMailCodeInput): Promise<AccountMailCodeResult>
  validEmailCode(input: AccountEmailCodeInput): Promise<void>
  forgetPassword(input: AccountResetPasswordInput): Promise<void>
  updatePassword(input: AccountChangePasswordInput): Promise<void>
  logout(): Promise<void>
}
