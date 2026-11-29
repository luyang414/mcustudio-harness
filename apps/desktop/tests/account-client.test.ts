import { describe, expect, it } from 'vitest'
import { AccountApiError, AccountClient, type AccountTokenStore } from '../src/account-client.js'

function memoryToken(initial?: string): AccountTokenStore {
  let token = initial
  return {
    get: () => token,
    set: (value: string) => { token = value },
    clear: () => { token = undefined },
  }
}

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as Response
}

describe('AccountClient', () => {
  it('logs in, stores the token and reads the user profile', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    const tokens = memoryToken()
    const client = new AccountClient({
      baseUrl: 'http://account.test/stage-api/',
      tokenStore: tokens,
      fetchImpl: (async (url: string, init?: RequestInit) => {
        calls.push({ url, init })
        return calls.length === 1
          ? response({ code: 200, token: 'token-1' })
          : response({ code: 200, user: { userName: 'alice', nickName: 'Alice', email: 'a@example.com' } })
      }) as typeof fetch,
    })
    const session = await client.login({ username: 'alice', password: 'secret' })
    expect(session).toMatchObject({ authenticated: true, user: { userName: 'alice', email: 'a@example.com' } })
    expect(tokens.get()).toBe('token-1')
    expect(calls[0]?.url).toBe('http://account.test/stage-api/login')
    expect(calls[1]?.url).toBe('http://account.test/stage-api/getInfo')
    expect(calls[1]?.init?.headers).toMatchObject({ Authorization: 'Bearer token-1' })
  })

  it('clears the token on a business code 401 even when HTTP is 200', async () => {
    const tokens = memoryToken('old-token')
    const client = new AccountClient({
      baseUrl: 'http://account.test/stage-api',
      tokenStore: tokens,
      fetchImpl: (async () => response({ code: 401, msg: '登录已过期' })) as typeof fetch,
    })
    await expect(client.getInfo()).rejects.toMatchObject({ code: 'unauthorized' })
    expect(tokens.get()).toBeUndefined()
  })

  it('registers with the minimal query fields', async () => {
    let url = ''
    const client = new AccountClient({
      baseUrl: 'http://account.test/stage-api',
      tokenStore: memoryToken(),
      fetchImpl: (async (input: string) => {
        url = input
        return response({ code: 200 })
      }) as typeof fetch,
    })
    await client.register({
      userName: 'alice', email: 'a@example.com', password: 'pass', confirmPassword: 'pass',
      uuid: 'uuid-1', code: '123456',
    })
    expect(url).toContain('/login/register?')
    expect(url).toContain('userName=alice')
    expect(url).toContain('email=a%40example.com')
    expect(url).toContain('uuid=uuid-1')
  })

  it('updates the password through the profile query endpoint', async () => {
    let url = ''
    let method = ''
    const client = new AccountClient({
      baseUrl: 'http://account.test/stage-api',
      tokenStore: memoryToken('token'),
      fetchImpl: (async (input: string, init?: RequestInit) => {
        url = input
        method = init?.method ?? ''
        return response({ code: 200 })
      }) as typeof fetch,
    })
    await client.updatePassword({ oldPassword: 'old', newPassword: 'new' })
    expect(url).toContain('/system/user/profile/updatePwd?')
    expect(url).toContain('oldPassword=old')
    expect(url).toContain('newPassword=new')
    expect(method).toBe('PUT')
  })

  it('returns unauthenticated without a token and clears it even when logout fails', async () => {
    const tokens = memoryToken('token')
    const client = new AccountClient({
      baseUrl: 'http://account.test/stage-api',
      tokenStore: tokens,
      fetchImpl: (async () => response({ code: 500, msg: 'server' }, 500)) as typeof fetch,
    })
    await expect(client.logout()).rejects.toBeInstanceOf(AccountApiError)
    expect(tokens.get()).toBeUndefined()
  })
})
