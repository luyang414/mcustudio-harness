import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AccountApi } from '../../src/account-contract.js'
import { AccountView } from '../src/account/AccountView'

function api(): AccountApi {
  const fail = async (): Promise<never> => { throw new Error('not used') }
  return {
    state: async () => ({ authenticated: false }),
    login: fail,
    register: fail,
    sendMailCode: fail,
    validEmailCode: fail,
    forgetPassword: fail,
    updatePassword: fail,
    logout: fail,
  }
}

describe('AccountView', () => {
  it('renders an optional login form without forcing account state', () => {
    const html = renderToStaticMarkup(<AccountView api={api()} initialSession={{ authenticated: false }} />)
    expect(html).toContain('登录只用于账号服务')
    expect(html).toContain('账号')
    expect(html).toContain('密码')
    expect(html).toContain('登录')
    expect(html).toContain('注册')
  })

  it('renders a profile after login', () => {
    const html = renderToStaticMarkup(<AccountView api={api()} initialSession={{
      authenticated: true,
      user: { userName: 'alice', nickName: 'Alice', email: 'a@example.com', status: '0' },
    }} />)
    expect(html).toContain('Alice')
    expect(html).toContain('alice')
    expect(html).toContain('a@example.com')
    expect(html).toContain('退出登录')
  })
})
