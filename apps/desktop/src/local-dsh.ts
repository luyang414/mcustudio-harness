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

export async function configureLocalDshSession(session: Session, directory: string): Promise<void> {
  const routes = JSON.parse(await readFile(join(directory, 'routes.json'), 'utf8')) as DesktopRoutes
  session.setPermissionCheckHandler(() => false)
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.on('will-download', event => event.preventDefault())
  session.webRequest.onBeforeRequest(({ url }, callback) => {
    callback({ cancel: !isLocalAsset(url) && !url.startsWith(`blob:${origin}/`) && !url.startsWith('data:') })
  })
  session.protocol.handle(localDshScheme, async request => {
    const missing = () => new Response(null, { status: 404 })
    if (request.method !== 'GET' || !isLocalAsset(request.url)) return missing()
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
