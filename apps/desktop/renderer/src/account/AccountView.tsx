import { useEffect, useState } from 'react'
import type { AccountApi, AccountSessionView } from '../../../src/account-contract.js'
import styles from './AccountView.module.css'

type Mode = 'login' | 'register'

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== '' ? error.message : fallback
}

export function AccountView({
  api,
  initialSession,
}: {
  readonly api: AccountApi
  readonly initialSession?: AccountSessionView
}) {
  const [session, setSession] = useState<AccountSessionView>(initialSession ?? { authenticated: false })
  const [mode, setMode] = useState<Mode>('login')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [login, setLogin] = useState({ username: '', password: '' })
  const [register, setRegister] = useState({ userName: '', email: '', password: '', confirmPassword: '', code: '', uuid: '' })

  useEffect(() => {
    if (initialSession !== undefined) return
    let active = true
    void api.state().then(next => { if (active) setSession(next) }).catch(error => {
      if (active) setError(errorText(error, '读取账号状态失败。'))
    })
    return () => { active = false }
  }, [api, initialSession])

  const submitLogin = async (): Promise<void> => {
    if (login.username.trim() === '' || login.password === '') {
      setError('请输入账号和密码。')
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      setSession(await api.login({ username: login.username.trim(), password: login.password }))
    } catch (failure) {
      setError(errorText(failure, '登录失败。'))
    } finally {
      setBusy(false)
    }
  }

  const sendCode = async (): Promise<void> => {
    if (register.email.trim() === '') {
      setError('请先填写邮箱。')
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      const uuid = crypto.randomUUID()
      setRegister(value => ({ ...value, uuid }))
      await api.sendMailCode({ type: 'register', email: register.email.trim(), uuid })
      setNotice('验证码已发送，请检查邮箱。')
    } catch (failure) {
      setError(errorText(failure, '验证码发送失败。'))
    } finally {
      setBusy(false)
    }
  }

  const submitRegister = async (): Promise<void> => {
    if (register.password !== register.confirmPassword) {
      setError('两次输入的密码不一致。')
      return
    }
    if (register.uuid === '' || register.code === '') {
      setError('请先获取并填写邮箱验证码。')
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      await api.validEmailCode({ email: register.email.trim(), uuid: register.uuid, code: register.code.trim() })
      await api.register({
        userName: register.userName.trim(),
        email: register.email.trim(),
        password: register.password,
        confirmPassword: register.confirmPassword,
        uuid: register.uuid,
        code: register.code.trim(),
      })
      setRegister({ userName: '', email: '', password: '', confirmPassword: '', code: '', uuid: '' })
      setMode('login')
      setNotice('注册成功，请登录。')
    } catch (failure) {
      setError(errorText(failure, '注册失败。'))
    } finally {
      setBusy(false)
    }
  }

  if (session.authenticated && session.user !== undefined) {
    return (
      <section className={styles.page} aria-label="账号">
        <header className={styles.header}><h1>账号</h1></header>
        <div className={styles.profile}>
          <h2>{session.user.nickName ?? session.user.userName}</h2>
          <dl>
            <dt>账号</dt><dd>{session.user.userName}</dd>
            <dt>邮箱</dt><dd>{session.user.email ?? '—'}</dd>
            <dt>状态</dt><dd>{session.user.status ?? '—'}</dd>
          </dl>
          <button type="button" disabled={busy} onClick={() => {
            setBusy(true)
            void api.logout().finally(() => {
              setSession({ authenticated: false })
              setBusy(false)
            })
          }}>退出登录</button>
        </div>
      </section>
    )
  }

  return (
    <section className={styles.page} aria-label="账号">
      <header className={styles.header}>
        <h1>账号</h1>
        <p className={styles.hint}>登录只用于账号服务；不影响本地工程、知识包和硬件视图。</p>
      </header>
      <div className={styles.tabs} role="tablist" aria-label="账号操作">
        <button type="button" role="tab" aria-selected={mode === 'login'} onClick={() => setMode('login')}>登录</button>
        <button type="button" role="tab" aria-selected={mode === 'register'} onClick={() => setMode('register')}>注册</button>
      </div>
      {error === undefined ? null : <p className={styles.error} role="alert">{error}</p>}
      {notice === undefined ? null : <p className={styles.notice} role="status">{notice}</p>}

      {mode === 'login' ? (
        <form className={styles.form} onSubmit={event => { event.preventDefault(); void submitLogin() }}>
          <label>账号<input value={login.username} autoComplete="username" onChange={event => setLogin(value => ({ ...value, username: event.target.value }))} /></label>
          <label>密码<input type="password" value={login.password} autoComplete="current-password" onChange={event => setLogin(value => ({ ...value, password: event.target.value }))} /></label>
          <button type="submit" disabled={busy}>{busy ? '登录中…' : '登录'}</button>
        </form>
      ) : (
        <form className={styles.form} onSubmit={event => { event.preventDefault(); void submitRegister() }}>
          <label>账号<input value={register.userName} autoComplete="username" onChange={event => setRegister(value => ({ ...value, userName: event.target.value }))} /></label>
          <label>邮箱<input type="email" value={register.email} autoComplete="email" onChange={event => setRegister(value => ({ ...value, email: event.target.value }))} /></label>
          <div className={styles.codeRow}>
            <label>验证码<input value={register.code} inputMode="numeric" onChange={event => setRegister(value => ({ ...value, code: event.target.value }))} /></label>
            <button type="button" disabled={busy} onClick={() => void sendCode()}>发送验证码</button>
          </div>
          <label>密码<input type="password" value={register.password} autoComplete="new-password" onChange={event => setRegister(value => ({ ...value, password: event.target.value }))} /></label>
          <label>确认密码<input type="password" value={register.confirmPassword} autoComplete="new-password" onChange={event => setRegister(value => ({ ...value, confirmPassword: event.target.value }))} /></label>
          <button type="submit" disabled={busy}>{busy ? '注册中…' : '注册'}</button>
        </form>
      )}
    </section>
  )
}
