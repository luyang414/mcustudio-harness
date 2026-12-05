import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import electron from 'electron'
import { prepareLocalReferenceAssets, prepareReferenceAssets } from './dsh-reference-preview.mjs'

const { app, BrowserWindow, nativeTheme, protocol, session } = electron
const scheme = 'dsh-reference'
const origin = `${scheme}://app`
const entry = `${origin}/index.html`
const windows = process.platform === 'win32'
const captionHeight = 40
const smoke = process.argv.includes('--reference-smoke')
const local = process.argv.includes('--local')

function isPreviewUrl(raw) {
  const url = new URL(raw)
  return url.protocol === `${scheme}:` && url.host === 'app' && !url.username && !url.password
}

protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, supportFetchAPI: true } }])
const profile = fileURLToPath(new URL(`../.cache/dsh-reference/electron${smoke ? '-smoke' : ''}-profile/`, import.meta.url))
mkdirSync(profile, { recursive: true })
app.setPath('userData', profile)
app.on('window-all-closed', () => app.quit())

app.whenReady().then(async () => {
  const assets = local ? await prepareLocalReferenceAssets()
    : await prepareReferenceAssets(process.env.DSH_SOURCE_ROOT, { useDomShortcuts: true })
  const previewSession = session.fromPartition('dsh-reference')
  previewSession.setPermissionCheckHandler(() => false)
  previewSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  previewSession.on('will-download', event => event.preventDefault())
  previewSession.webRequest.onBeforeRequest(({ url }, callback) => {
    callback({ cancel: !isPreviewUrl(url) && !url.startsWith(`blob:${origin}/`) && !url.startsWith('data:') })
  })
  previewSession.protocol.handle(scheme, request => isPreviewUrl(request.url) ? assets.handle(request) : new Response(null, { status: 404 }))

  const win = new BrowserWindow({
    title: 'McuStudio Harness · DSH 参考预览',
    width: 1440, height: 900, useContentSize: true, minWidth: 520, minHeight: 600,
    show: false, autoHideMenuBar: true,
    ...(windows ? {
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        height: captionHeight, color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#f9fafb' : '#0f1115',
      },
    } : {}),
    webPreferences: {
      session: previewSession, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
      ...(windows ? {
        preload: fileURLToPath(new URL('./dsh-reference-caption.cjs', import.meta.url)),
        additionalArguments: [`--dsh-reference-caption=${captionHeight}`],
      } : {}),
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  if (windows) {
    const sendFullscreen = () => win.webContents.send('dsh-reference:fullscreen', win.isFullScreen())
    win.webContents.on('did-finish-load', sendFullscreen)
    win.on('enter-full-screen', sendFullscreen)
    win.on('leave-full-screen', sendFullscreen)
  }
  if (!smoke) win.once('ready-to-show', () => win.show())
  await win.loadURL(entry)
  console.log(`DSH Electron 参考预览 (${assets.count} modules)：${entry}`)
}).catch(error => {
  console.error(error)
  app.exit(1)
})
