import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { IpcMainInvokeEvent, Session, WebContents } from 'electron'
import { escapeHtml } from './home-view.js'
import type { ThemePreferences } from './preferences.js'

export const localDshScheme = 'dsh-local'
/** 持久分区：DSH 的草稿等 localStorage 必须跨进程重启保留；`persist:` 前缀不能省略。 */
export const localDshPartition = 'persist:dsh-local'
const origin = `${localDshScheme}://app`
export const localDshEntry = `${origin}/index.html`

function isLocalAsset(raw: string): boolean {
  const url = URL.parse(raw)
  return url?.protocol === `${localDshScheme}:` && url.host === 'app' && !url.username && !url.password
}

export function isLocalDshFrame(event: IpcMainInvokeEvent, contents: WebContents | undefined): boolean {
  if (contents === undefined || contents.isDestroyed() || event.sender !== contents) return false
  const frame = event.senderFrame
  return frame !== null && frame === contents.mainFrame && frame.url === localDshEntry
}

interface DesktopRoutes {
  csp: string
  files: Record<string, { file: string; type: string }>
}

interface LocalDshTheme {
  readonly preferences: ThemePreferences
  readonly dark: boolean
  readonly backgroundColor: string
}

export function localDshTheme(preferences: ThemePreferences, systemDark: boolean): LocalDshTheme {
  const dark = preferences.preference === 'dark' || (preferences.preference === 'system' && systemDark)
  return { preferences, dark, backgroundColor: dark ? '#151517' : '#fff' }
}

// Match the DSH theme runtime's font list format, including unquoted generic families.
const GENERIC_FONT_FAMILIES = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif',
  'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong', '-apple-system', 'blinkmacsystemfont',
])

function bootFontFamily(value: string): string {
  return value.split(',')
    .map(name => name.replace(/["'\\<>]/gu, '').replace(/\s+/gu, ' ').trim())
    .filter(Boolean)
    .map(name => GENERIC_FONT_FAMILIES.has(name.toLowerCase()) ? name : `"${name}"`)
    .join(', ')
}

function applyBootTheme(html: string, { preferences, dark, backgroundColor }: LocalDshTheme): string {
  const scheme = dark ? 'dark' : 'light'
  const styles = [
    `--dsh-content-font-size:${preferences.fontSize}px`,
    `--dsh-code-font-size:${preferences.codeFontSize}px`,
    `--dsh-terminal-font-size:${preferences.terminalFontSize}px`,
  ]
  for (const role of ['text', 'code', 'terminal'] as const) {
    const family = bootFontFamily(preferences[`${role}FontFamily`])
    if (family !== '') styles.push(`--dsh-font-family-${role}:${family}`)
  }
  const canvas = `body{background-color:var(--dsw-alias-bg-base,${backgroundColor})}`
  const palette = dark ? ' data-ds-dark-theme' : ''
  // ThemeRuntime reads these attributes and body variables before fetching settings.
  return html
    .replace(/<html(?=[\s>])/u, `<html data-ds-theme-source="${preferences.preference}" style="color-scheme:${scheme}"`)
    .replace('<head>', `<head>\n<style>${canvas}</style>`)
    .replace('<body>', () => `<body${palette} style="${escapeHtml(styles.join(';'))}">`)
}

export interface LocalDshSessionOptions {
  /** 开发模式下每次请求重读 `routes.json`，重建后刷新页面即可拿到新的资源路径。 */
  readonly watchRoutes?: boolean
  /** 每次打开或重载入口 HTML 时读取当前主题偏好。 */
  readonly getTheme?: () => LocalDshTheme
}

export async function configureLocalDshSession(session: Session, directory: string, options: LocalDshSessionOptions = {}): Promise<void> {
  let routes = await readRoutes(directory)
  const currentRoutes = async (): Promise<DesktopRoutes> => {
    if (options.watchRoutes !== true) return routes
    try {
      routes = await readRoutes(directory)
    } catch {
      // 构建写文件期间保持上一份可用路由。
    }
    return routes
  }
  session.setPermissionCheckHandler(() => false)
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.on('will-download', event => event.preventDefault())
  session.webRequest.onBeforeRequest(({ url }, callback) => {
    callback({ cancel: !isLocalAsset(url) && !url.startsWith(`blob:${origin}/`) && !url.startsWith('data:') })
  })
  session.protocol.handle(localDshScheme, async request => {
    const missing = () => new Response(null, { status: 404 })
    if (request.method !== 'GET' || !isLocalAsset(request.url)) return missing()
    const routes = await currentRoutes()
    const url = new URL(request.url)
    const exact = url.pathname + url.search
    const key = Object.hasOwn(routes.files, exact) ? exact : url.pathname
    if (!Object.hasOwn(routes.files, key)) return missing()
    const route = routes.files[key]!
    if (!/^[a-f0-9]{64}$/u.test(route.file)) return missing()
    try {
      const bytes = await readFile(join(directory, route.file))
      const theme = key === '/index.html' ? options.getTheme?.() : undefined
      const body = theme === undefined ? bytes : applyBootTheme(bytes.toString('utf8'), theme)
      return new Response(body, { headers: {
        'Content-Type': route.type, 'Content-Security-Policy': routes.csp,
        'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
      } })
    } catch { return missing() }
  })
}

async function readRoutes(directory: string): Promise<DesktopRoutes> {
  return JSON.parse(await readFile(join(directory, 'routes.json'), 'utf8')) as DesktopRoutes
}
