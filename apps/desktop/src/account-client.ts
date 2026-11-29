import type {
  AccountChangePasswordInput,
  AccountEmailCodeInput,
  AccountLoginInput,
  AccountMailCodeInput,
  AccountMailCodeResult,
  AccountRegisterInput,
  AccountResetPasswordInput,
  AccountSessionView,
  AccountUser,
} from './account-contract.js'

/** Main 进程持有 token；renderer 永远看不到原始 token。 */
export interface AccountTokenStore {
  get(): string | undefined
  set(token: string): void
  clear(): void
}

export interface AccountClientOptions {
  readonly baseUrl: string
  readonly tokenStore: AccountTokenStore
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

export class AccountApiError extends Error {
  readonly code: string
  readonly httpStatus: number

  constructor(message: string, code: string, httpStatus: number) {
    super(message)
    this.name = 'AccountApiError'
    this.code = code
    this.httpStatus = httpStatus
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function userFrom(raw: Record<string, unknown>): AccountUser | undefined {
  const source = isRecord(raw['user']) ? raw['user'] : isRecord(raw['data']) ? raw['data']['user'] : undefined
  if (!isRecord(source)) return undefined
  const userName = stringValue(source['userName'])
  if (userName === undefined) return undefined
  const nickName = stringValue(source['nickName'])
  const email = stringValue(source['email'])
  const avatar = stringValue(source['avatar'])
  const createTime = stringValue(source['createTime'])
  const loginDate = stringValue(source['loginDate'])
  return {
    userName,
    ...(nickName === undefined ? {} : { nickName }),
    ...(email === undefined ? {} : { email }),
    ...(source['status'] === undefined ? {} : { status: String(source['status']) }),
    ...(avatar === undefined ? {} : { avatar }),
    ...(createTime === undefined ? {} : { createTime }),
    ...(loginDate === undefined ? {} : { loginDate }),
  }
}

/**
 * 旧账号服务的 HTTP 客户端。只负责账号登录/注册/资料；不调用权限系统，
 * 也不参与工程、知识包、模型或本地功能的放行判断。
 */
export class AccountClient {
  private readonly baseUrl: string
  private readonly tokenStore: AccountTokenStore
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number

  constructor(options: AccountClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/u, '')
    this.tokenStore = options.tokenStore
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = options.timeoutMs ?? 30_000
  }

  async state(): Promise<AccountSessionView> {
    if (this.tokenStore.get() === undefined) return { authenticated: false }
    try {
      return await this.getInfo()
    } catch (error) {
      if (error instanceof AccountApiError && error.code === 'unauthorized') return { authenticated: false }
      return {
        authenticated: false,
        problem: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async login(input: AccountLoginInput): Promise<AccountSessionView> {
    const raw = await this.request('/login', {
      method: 'POST',
      body: JSON.stringify({
        username: input.username,
        password: input.password,
        ...(input.code === undefined ? {} : { code: input.code }),
        ...(input.uuid === undefined ? {} : { uuid: input.uuid }),
      }),
    }, false)
    const data = isRecord(raw['data']) ? raw['data'] : undefined
    const token = stringValue(raw['token']) ?? stringValue(data?.['token'])
    if (token === undefined) throw new AccountApiError('登录响应没有返回 token。', 'invalid_response', 200)
    this.tokenStore.set(token)
    try {
      return await this.getInfo()
    } catch (error) {
      this.tokenStore.clear()
      throw error
    }
  }

  async register(input: AccountRegisterInput): Promise<void> {
    await this.request(`/login/register?${new URLSearchParams({
      userName: input.userName,
      email: input.email,
      password: input.password,
      confirmPassword: input.confirmPassword,
      uuid: input.uuid,
      code: input.code,
    }).toString()}`, { method: 'POST' }, false)
  }

  async sendMailCode(input: AccountMailCodeInput): Promise<AccountMailCodeResult> {
    const raw = await this.request(`/login/sendCode/mail?${new URLSearchParams({
      type: input.type,
      email: input.email,
      uuid: input.uuid,
    }).toString()}`, { method: 'POST' }, false)
    const data = isRecord(raw['data']) ? raw['data'] : undefined
    const traceId = stringValue(data?.['traceId'])
    return traceId === undefined ? {} : { traceId }
  }

  async validEmailCode(input: AccountEmailCodeInput): Promise<void> {
    await this.request('/login/validEmailCode', {
      method: 'POST',
      body: JSON.stringify(input),
    }, false)
  }

  async forgetPassword(input: AccountResetPasswordInput): Promise<void> {
    await this.request('/login/forgetPwd', {
      method: 'POST',
      body: JSON.stringify(input),
    }, false)
  }

  async updatePassword(input: AccountChangePasswordInput): Promise<void> {
    await this.request(`/system/user/profile/updatePwd?${new URLSearchParams({
      oldPassword: input.oldPassword,
      newPassword: input.newPassword,
    }).toString()}`, { method: 'PUT' })
  }

  async getInfo(): Promise<AccountSessionView> {
    const raw = await this.request('/getInfo', { method: 'GET' })
    const user = userFrom(raw)
    if (user === undefined) throw new AccountApiError('账号响应缺少用户信息。', 'invalid_response', 200)
    return { authenticated: true, user }
  }

  async logout(): Promise<void> {
    try {
      await this.request('/logout', { method: 'POST' })
    } finally {
      this.tokenStore.clear()
    }
  }

  private async request(
    path: string,
    init: { method: 'GET' | 'POST' | 'PUT'; body?: string },
    auth = true,
  ): Promise<Record<string, unknown>> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    const token = auth ? this.tokenStore.get() : undefined
    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: init.method,
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
        },
        ...(init.body === undefined ? {} : { body: init.body }),
      })
    } catch (error) {
      const message = error instanceof Error && error.name === 'AbortError' ? '账号服务请求超时。' : `账号服务不可用：${error instanceof Error ? error.message : String(error)}`
      throw new AccountApiError(message, 'network', 0)
    } finally {
      clearTimeout(timer)
    }

    const text = await response.text()
    let raw: Record<string, unknown> = {}
    try {
      const parsed: unknown = text === '' ? {} : JSON.parse(text)
      if (isRecord(parsed)) raw = parsed
    } catch {
      throw new AccountApiError('账号服务返回了无效响应。', 'invalid_response', response.status)
    }
    const codeValue = raw['code'] ?? (response.ok ? 200 : response.status)
    const code = typeof codeValue === 'number' ? codeValue : Number(codeValue)
    if (response.status === 401 || code === 401) {
      this.tokenStore.clear()
      throw new AccountApiError(stringValue(raw['msg']) ?? '登录已过期，请重新登录。', 'unauthorized', response.status)
    }
    if (!response.ok || code !== 200) {
      throw new AccountApiError(stringValue(raw['msg']) ?? `账号服务返回错误（${String(code)}）。`, `http_${String(code)}`, response.status)
    }
    return raw
  }
}
