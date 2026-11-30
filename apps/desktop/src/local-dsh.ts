import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { IpcMainInvokeEvent, Session, WebContents } from 'electron'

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

export interface LocalDshSessionOptions {
  /** 开发模式下每次请求重读 `routes.json`，重建后刷新页面即可拿到新的资源路径。 */
  readonly watchRoutes?: boolean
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
      return new Response(await readFile(join(directory, route.file)), { headers: {
        'Content-Type': route.type, 'Content-Security-Policy': routes.csp,
        'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
      } })
    } catch { return missing() }
  })
}

async function readRoutes(directory: string): Promise<DesktopRoutes> {
  return JSON.parse(await readFile(join(directory, 'routes.json'), 'utf8')) as DesktopRoutes
}
