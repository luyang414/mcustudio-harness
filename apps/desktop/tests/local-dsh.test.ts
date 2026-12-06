import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Session } from 'electron'
import { expect, it } from 'vitest'
import { configureLocalDshSession, localDshPartition, localDshScheme, localDshTheme } from '../src/local-dsh.js'
import { DEFAULT_THEME, readPreferences, themePreferencesOf, writePreferences } from '../src/preferences.js'

it('DSH 使用持久会话分区，草稿等 localStorage 不随进程退出丢失', () => {
  expect(localDshScheme).toBe('dsh-local')
  expect(localDshPartition).toBe('persist:dsh-local')
})

interface FakeSession {
  readonly session: Session
  readonly handlers: Map<string, (request: Request) => Promise<Response>>
}

function fakeSession(): FakeSession {
  const handlers = new Map<string, (request: Request) => Promise<Response>>()
  const session = {
    setPermissionCheckHandler() {},
    setPermissionRequestHandler() {},
    on() {},
    webRequest: { onBeforeRequest() {} },
    protocol: {
      handle(scheme: string, handler: (request: Request) => Promise<Response>) {
        handlers.set(scheme, handler)
      },
    },
  }
  return { session: session as unknown as Session, handlers }
}

function writeRoutes(directory: string, file: string): void {
  writeFileSync(join(directory, 'routes.json'), JSON.stringify({
    csp: "default-src 'none'",
    files: { '/index.html': { file, type: 'text/html' } },
  }))
}

async function requestIndex(handler: (request: Request) => Promise<Response>): Promise<Response> {
  return handler({ method: 'GET', url: 'dsh-local://app/index.html' } as Request)
}

it('开发模式按请求重读 routes.json，重建后无需重启 Main', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'local-dsh-'))
  try {
    writeFileSync(join(directory, 'a'.repeat(64)), 'first')
    writeRoutes(directory, 'a'.repeat(64))
    const { session, handlers } = fakeSession()
    await configureLocalDshSession(session, directory, { watchRoutes: true })
    const handler = handlers.get(localDshScheme)!
    expect(await (await requestIndex(handler)).text()).toBe('first')

    writeFileSync(join(directory, 'b'.repeat(64)), 'second')
    writeRoutes(directory, 'b'.repeat(64))
    expect(await (await requestIndex(handler)).text()).toBe('second')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('打包模式保持启动时路由快照，请求不反复读取 routes.json', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'local-dsh-'))
  try {
    writeFileSync(join(directory, 'a'.repeat(64)), 'first')
    writeRoutes(directory, 'a'.repeat(64))
    const { session, handlers } = fakeSession()
    await configureLocalDshSession(session, directory)
    const handler = handlers.get(localDshScheme)!
    expect(await (await requestIndex(handler)).text()).toBe('first')

    writeFileSync(join(directory, 'b'.repeat(64)), 'second')
    writeRoutes(directory, 'b'.repeat(64))
    expect(await (await requestIndex(handler)).text()).toBe('first')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('首次加载 HTML 已带有保存的主题和三类字体，重载时读取最新设置', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'local-dsh-theme-'))
  try {
    const index = '<html lang="en"><head><script src="/app.js"></script></head><body><div id="root"></div></body></html>'
    const policy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'"
    writeFileSync(join(directory, 'a'.repeat(64)), index)
    writeFileSync(join(directory, 'b'.repeat(64)), 'window.ready = true')
    writeFileSync(join(directory, 'routes.json'), JSON.stringify({
      csp: policy,
      files: {
        '/index.html': { file: 'a'.repeat(64), type: 'text/html; charset=utf-8' },
        '/app.js': { file: 'b'.repeat(64), type: 'text/javascript' },
      },
    }))
    writePreferences(directory, {
      developerToolsEnabled: true,
      uiTheme: {
        preference: 'dark', fontSize: 18, codeFontSize: 13, terminalFontSize: 16,
        textFontFamily: 'Microsoft YaHei, sans-serif', codeFontFamily: 'Fira Code',
        terminalFontFamily: 'Terminal "font"; <tag> &\'name\'',
      },
    })
    const { session, handlers } = fakeSession()
    let systemDark = false
    await configureLocalDshSession(session, directory, {
      getTheme: () => localDshTheme(themePreferencesOf(readPreferences(directory)), systemDark),
    })
    const handler = handlers.get(localDshScheme)!
    const response = await requestIndex(handler)
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Security-Policy')).toBe(policy)
    const html = await response.text()
    expect(html).toContain('<html data-ds-theme-source="dark" style="color-scheme:dark" lang="en">')
    expect(html.indexOf('<style>')).toBeGreaterThan(-1)
    expect(html.indexOf('<style>')).toBeLessThan(html.indexOf('<script'))
    expect(html).toContain('body{background-color:var(--dsw-alias-bg-base,#151517)}')
    expect(html).toContain('<body data-ds-dark-theme style="')
    expect(html).toContain('--dsh-content-font-size:18px;--dsh-code-font-size:13px;--dsh-terminal-font-size:16px')
    expect(html).toContain('--dsh-font-family-text:&quot;Microsoft YaHei&quot;, sans-serif')
    expect(html).toContain('--dsh-font-family-code:&quot;Fira Code&quot;')
    expect(html).toContain('--dsh-font-family-terminal:&quot;Terminal font; tag &amp;name&quot;')
    expect(await (await handler(new Request('dsh-local://app/app.js'))).text()).toBe('window.ready = true')
    expect(await (await handler(new Request('dsh-local://app/not-found'))).text()).toBe('')

    writePreferences(directory, { developerToolsEnabled: true, uiTheme: { ...DEFAULT_THEME, preference: 'system' } })
    const light = await (await requestIndex(handler)).text()
    expect(light).toContain('data-ds-theme-source="system" style="color-scheme:light"')
    expect(light).not.toContain('data-ds-dark-theme')
    expect(light).not.toContain('--dsh-font-family-text:')
    expect(light).toContain('--dsh-content-font-size:14px;--dsh-code-font-size:11px;--dsh-terminal-font-size:13px')

    systemDark = true
    const dark = await (await requestIndex(handler)).text()
    expect(dark).toContain('data-ds-theme-source="system" style="color-scheme:dark"')
    expect(dark).toContain('data-ds-dark-theme')

    writePreferences(directory, { developerToolsEnabled: true, uiTheme: { ...DEFAULT_THEME, preference: 'light' } })
    const fixedLight = await (await requestIndex(handler)).text()
    expect(fixedLight).toContain('data-ds-theme-source="light" style="color-scheme:light"')
    expect(fixedLight).not.toContain('data-ds-dark-theme')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
