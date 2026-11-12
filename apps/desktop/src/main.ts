/** Electron main：单实例、最小 preload、IPC 转发；Host 在独立 utilityProcess 里。 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { commandGoModel, matchesCodingContext, parseHostParams, type SessionMode } from '@agent-desktop/desktop-protocol'
import { createElectronHostTransport } from './electron-host.js'
import { createHostClient, type HostClient } from './host-client.js'
import { configureLocalDshSession, isLocalDshFrame, localDshEntry, localDshScheme } from './local-dsh.js'
import { UserTerminals } from './user-terminals.js'
import { NativeOpen } from './native-open.js'
import { LocalWorkspaces } from './local-workspaces.js'
import { readCodingSessionCatalog } from '@agent-desktop/desktop-host/session-catalog'
import { needsQuitConfirmation, quitPrompt } from './quit-guard.js'

const require = createRequire(import.meta.url)
const electron = require('electron') as typeof import('electron')
const { app, BrowserWindow, dialog, ipcMain, safeStorage } = electron
const here = dirname(fileURLToPath(import.meta.url))
const smoke = process.env.MCU_DESKTOP_SMOKE === '1'
/** Playwright _electron 门禁：同样不 show 窗口，但不自动跑冒烟脚本、不接管 IPC。 */
const e2e = process.env.MCU_DESKTOP_E2E === '1'
if (smoke || e2e) app.disableHardwareAcceleration()
const localDsh = !smoke && !process.argv.includes('--compat-desktop') && (app.isPackaged || !e2e || process.argv.includes('--dsh-local-host'))
if (localDsh) {
  electron.protocol.registerSchemesAsPrivileged([{ scheme: localDshScheme, privileges: { standard: true, secure: true, supportFetchAPI: true } }])
}

/** 打包后的 exe 是 GUI 子系统进程，stdout 不可捕获；冒烟时把输出同步落盘供证据核对。 */
const smokeLogPath = process.env.MCU_SMOKE_LOG
if (smoke && smokeLogPath !== undefined && smokeLogPath !== '') {
  const originalLog = console.log
  const originalError = console.error
  console.log = (...parts: unknown[]): void => {
    originalLog(...parts)
    appendFileSync(smokeLogPath, `${parts.map(String).join(' ')}\n`, 'utf8')
  }
  console.error = (...parts: unknown[]): void => {
    originalError(...parts)
    appendFileSync(smokeLogPath, `${parts.map(String).join(' ')}\n`, 'utf8')
  }
}

const sessionMode: SessionMode = localDsh ? 'coding' : process.env.MCU_SESSION_MODE === 'chat'
  ? 'chat'
  : process.env.MCU_SESSION_MODE === 'task'
    ? 'task'
    : 'coding'
const demo = !localDsh && process.env.MCU_DESKTOP_DEMO === '1'
let workspaceRoot = process.env.MCU_WORKSPACE_ROOT?.trim() || process.cwd()
const hostEntry = e2e && process.env.MCU_HOST_ENTRY !== undefined
  ? process.env.MCU_HOST_ENTRY
  : require.resolve('@agent-desktop/desktop-host/process')

let client: HostClient
let viewRevision = 0
let window: InstanceType<typeof BrowserWindow> | undefined
const defaultDshModel = localDsh && [process.env.MCU_MODEL_PROVIDER, process.env.MCU_MODEL_ID, process.env.MCU_MODEL_BASE_URL]
  .every(value => value === undefined || value.trim() === '')
const dshCredential = 'command-go/default-profile'
let cachedApiKey = defaultDshModel ? process.env.COMMAND_GO_API_KEY?.trim() ?? '' : process.env.MCU_MODEL_API_KEY ?? ''

function credentialFile(root: string): string {
  const digest = createHash('sha256').update(root, 'utf8').digest('hex').slice(0, 32)
  return join(app.getPath('userData'), 'credentials', `${digest}.bin`)
}

function encryptionAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

function loadCredential(root: string): string | undefined {
  const file = credentialFile(root)
  if (!existsSync(file) || !encryptionAvailable()) return undefined
  try {
    return safeStorage.decryptString(readFileSync(file))
  } catch {
    return undefined
  }
}

function saveCredential(root: string, apiKey: string): boolean {
  if (!encryptionAvailable()) return false
  try {
    mkdirSync(dirname(credentialFile(root)), { recursive: true })
    writeFileSync(credentialFile(root), safeStorage.encryptString(apiKey))
    cachedApiKey = apiKey
    return true
  } catch {
    return false
  }
}
const userTerminals = new UserTerminals()
let quitConfirmed = false
let quitting: Promise<void> | undefined

function pushView(): void {
  if (window === undefined || window.isDestroyed()) return
  window.webContents.send('desktop:view', client.view())
}

function createClient(mode: SessionMode): HostClient {
  const next = createHostClient({
    transport: createElectronHostTransport({
      entry: hostEntry,
      env: {
        ...process.env,
        MCU_SESSION_MODE: mode,
        ...(cachedApiKey === '' ? {} : { MCU_MODEL_API_KEY: cachedApiKey }),
        ...(defaultDshModel ? {
          MCU_MODEL_PROVIDER: commandGoModel.providerId, MCU_MODEL_ID: commandGoModel.modelId,
          MCU_MODEL_API: commandGoModel.api, MCU_MODEL_BASE_URL: commandGoModel.baseUrl, MCU_MODEL_SUPPORTS_IMAGES: '0',
        } : {}),
        ...(demo ? { MCU_DESKTOP_DEMO: '1' } : {}),
        ...(localDsh ? { MCU_DESKTOP_DEMO: '', MCU_SANDBOX_MODE: process.env.MCU_SANDBOX_MODE === 'read-only' ? 'read-only' : 'workspace-write', MCU_MODEL_API_KEY: cachedApiKey } : {}),
      },
    }),
    workspaceRoot,
    sessionId: process.env.MCU_SESSION_ID ?? 'desktop-session',
    mode,
    nextViewRevision: () => ++viewRevision,
    onView: () => { if (client === next) pushView() },
  })
  return next
}

/** 退出前任务查询：查询失败按“无法确认”处理，仍要询问。 */
async function activeTasks(): Promise<{ tasks: { sessionId: string; runId: string; state: string }[]; known: boolean }> {
  try {
    return { tasks: [...(await client.activeTasks())], known: true }
  } catch {
    return { tasks: [], known: false }
  }
}

async function confirmQuit(): Promise<boolean> {
  if (window === undefined) return true
  const { tasks, known } = await activeTasks()
  if (known && !needsQuitConfirmation(tasks, true)) return true
  if (window === undefined) return true
  const prompt = known
    ? quitPrompt(tasks)
    : { message: '无法确认 Host 状态', detail: '清理可能不完整，仍然退出？' }
  const choice = dialog.showMessageBoxSync(window, {
    type: 'warning',
    buttons: ['取消', '仍然退出'],
    defaultId: 0,
    cancelId: 0,
    title: known ? '任务仍在运行' : 'Host 无响应',
    message: prompt.message,
    detail: prompt.detail,
  })
  return choice === 1
}

async function requestQuit(): Promise<boolean> {
  if (quitting !== undefined) {
    await quitting
    return true
  }
  if (!(await confirmQuit())) return false
  quitConfirmed = true
  userTerminals.dispose()
  quitting = client.dispose()
  await quitting
  return true
}

/** 动作必须来自用户所见实例：旧窗口/旧实例的迟到动作一律拒绝。 */
function sameInstance(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null) return false
  const instance = (payload as { hostInstanceId?: unknown }).hostInstanceId
  return instance === client.instanceId
}

/** 冒烟：确认 preload、视图、审批 IPC 与 Host 进程都通。 */
async function runSmoke(created: InstanceType<typeof BrowserWindow>): Promise<void> {
  console.log('SMOKE_READY', created.webContents.getURL())
  await new Promise((done) => setTimeout(done, 600))
  const apiType = await created.webContents.executeJavaScript('typeof window.mcuDesktop')
  console.log('SMOKE_PRELOAD', apiType)
  // 等 Host 完成握手并推出演示快照，再截图并走一次真实 IPC + 审批决策。
  const view = await created.webContents.executeJavaScript(`
    (async () => {
      for (let i = 0; i < 100; i += 1) {
        const view = await window.mcuDesktop.getView()
        if (view.snapshot !== undefined) return view
        await new Promise((done) => setTimeout(done, 50))
      }
      return window.mcuDesktop.getView()
    })()
  `)
  const pending = view?.snapshot?.pending?.[0]
  console.log('SMOKE_VIEW', view?.connection, view?.snapshot?.pending?.length ?? -1)
  // 独立 Host 进程证据：与 spawn 出来的应用 PID 一起核对。
  console.log('SMOKE_HOST_PID', view?.host?.pid ?? 0)
  // 断言打包脚本真的执行：等 React 把审批卡与冻结差异行挂进 DOM 后再截图。
  const rendered = await created.webContents.executeJavaScript(`
    (async () => {
      for (let i = 0; i < 80; i += 1) {
        const card = document.querySelector('[data-approval-key]')
        if (card !== null) return {
          approvalId: card.getAttribute('data-approval-key'),
          runId: card.getAttribute('data-run-id'),
          diffLines: document.querySelectorAll('[data-diff-line]').length,
          decisions: document.querySelectorAll('[data-decision]').length,
        }
        await new Promise((done) => setTimeout(done, 50))
      }
      return null
    })()
  `)
  console.log('SMOKE_APPROVAL_CARD', JSON.stringify(rendered))
  const target = process.env.MCU_SMOKE_SCREENSHOT ?? join(here, '..', 'smoke.png')
  const image = await created.webContents.capturePage()
  await writeFile(target, image.toPNG())
  console.log('SMOKE_SCREENSHOT', target)
  const decided =
    pending === undefined
      ? false
      : await created.webContents.executeJavaScript(
          `window.mcuDesktop.decide(${JSON.stringify({
            runId: pending.runId,
            approvalId: pending.id,
            decision: 'approved',
            hostInstanceId: view.hostInstanceId,
          })})`,
        )
  const remaining = await created.webContents.executeJavaScript(
    'window.mcuDesktop.getView().then((view) => view.snapshot?.pending.length ?? -1)',
  )
  console.log('SMOKE_DECIDE', String(decided), String(remaining))
  const prompted = await created.webContents.executeJavaScript("window.mcuDesktop.prompt('smoke task')")
  console.log('SMOKE_PROMPT', String(prompted))
  app.quit()
}

function createWindow(): InstanceType<typeof BrowserWindow> {
  const created = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 860,
    minHeight: 560,
    show: false,
    backgroundColor: '#f6f7f9',
    title: 'McuStudio Harness',
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      ...(localDsh ? { session: electron.session.fromPartition(localDshScheme),
        additionalArguments: ['--local-dsh-host', ...(defaultDshModel ? ['--dsh-command-go-profile'] : [])] } : {}),
    },
  })

  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  created.webContents.on('will-navigate', (event) => event.preventDefault())
  if (localDsh) created.webContents.on('will-frame-navigate', (event) => event.preventDefault())
  created.webContents.on('did-fail-load', (_event, code, description, url) => {
    console.error('RENDERER_LOAD_FAILED', code, description, url)
  })
  created.webContents.on('render-process-gone', (_event, details) => {
    console.error('RENDERER_GONE', details.reason, details.exitCode)
  })
  created.webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error('PRELOAD_FAILED', preloadPath, error.message)
  })
  if (smoke) {
    created.webContents.on('console-message', (event) => {
      console.log('RENDERER_CONSOLE', event.message)
    })
    created.webContents.on('dom-ready', () => console.log('RENDERER_DOM_READY'))
    created.webContents.on('did-start-loading', () => console.log('RENDERER_LOAD_START'))
  }
  // 无显示环境里 ready-to-show 不会触发：加载完成即显示，冒烟也从这里开始。
  if (!localDsh || !e2e) created.once('ready-to-show', () => created.show())
  created.webContents.on('did-finish-load', () => {
    if (smoke) {
      // 冒烟不调用 show()：无显示环境里显示窗口会让加载流程挂住。
      void runSmoke(created).catch((error: unknown) => {
        console.error('SMOKE_FAILED', error instanceof Error ? error.message : String(error))
        app.exit(5)
      })
      return
    }
    // E2E 由外部驱动窗口，同样不 show()，也不自动发审批/任务。
    if (e2e) return
    if (!created.isDestroyed() && !created.isVisible()) created.show()
  })
  created.on('close', (event) => {
    if (quitConfirmed) return
    event.preventDefault()
    void requestQuit().then((ok) => {
      if (ok && !created.isDestroyed()) created.destroy()
    })
  })
  created.on('closed', () => {
    window = undefined
  })

  if (localDsh) void created.loadURL(localDshEntry)
  else void created.loadFile(join(here, '..', 'renderer-dist', 'index.html'))
  return created
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (window === undefined) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })

  client = createClient(sessionMode)

  ipcMain.handle('desktop:get-view', (event) => {
    if (localDsh && !isLocalDshFrame(event, window?.webContents)) throw new Error('Untrusted DSH frame')
    return client.view()
  })

  if (localDsh) {
    ipcMain.handle('desktop:dsh-terminal', (event, payload: unknown) => {
      if (workspaceBusy || !isLocalDshFrame(event, window?.webContents)) throw new Error('Inactive terminal frame')
      const coding = client.snapshot()?.coding
      if (coding === undefined || typeof payload !== 'object' || payload === null
        || (payload as Record<string, unknown>)['workspaceId'] !== coding.workspaceId) throw new Error('Inactive terminal workspace')
      return userTerminals.invoke(coding.workspaceRoot, coding.sessionId, payload)
    })
    let workspaces: LocalWorkspaces | undefined
    const registry = () => workspaces ??= new LocalWorkspaces(join(app.getPath('userData'), 'workspaces.json'), workspaceRoot)
    let workspaceBusy = false
    let configuringModel = false
    const fileContext = (payload: unknown) => {
      const input = parseHostParams('codingAction', { kind: 'createSession', context: payload })
      if (!input.ok || !matchesCodingContext(client.instanceId, client.snapshot()?.coding, input.value.context)) throw new Error('Inactive workspace context')
      return input.value.context
    }
    const nativeOpen = new NativeOpen(app, electron.shell)
      ipcMain.handle('desktop:dsh-copy-text', (event, text: unknown) => {
        if (!isLocalDshFrame(event, window?.webContents) || typeof text !== 'string' || text.length > 256 * 1024) return false
        electron.clipboard.writeText(text)
        return true
      })
    ipcMain.handle('desktop:dsh-native-open', async (event, payload: unknown) => {
      if (workspaceBusy || !isLocalDshFrame(event, window?.webContents) || typeof payload !== 'object' || payload === null) throw new Error('Inactive native frame')
      const request = payload as Record<string, unknown>
      fileContext(request['context'])
      const root = client.snapshot()!.coding!.workspaceRoot
      if (request['kind'] === 'catalog') return nativeOpen.catalog(root)
        if (request['kind'] === 'applications') return nativeOpen.applications(root, request['path'])
      if (request['kind'] !== 'open') throw new Error('Unsupported native operation')
      return nativeOpen.open(root, request)
    })
    if (defaultDshModel) ipcMain.handle('desktop:dsh-command-go-credential', async (event, input: unknown, context: unknown) => {
      if (workspaceBusy || configuringModel || !isLocalDshFrame(event, window?.webContents)) return false
      fileContext(context)
      if (typeof input !== 'string' || input.trim() === '' || input.length > 8192 || !encryptionAvailable()) return false
      configuringModel = true
      try {
        const apiKey = input.trim()
        const { providerId, modelId, api, baseUrl } = commandGoModel
        const configured = await client.call('configureModel', { providerId, modelId, api, baseUrl, apiKey })
        return configured && saveCredential(dshCredential, apiKey)
      } finally { configuringModel = false }
    })
    ipcMain.handle('desktop:dsh-workspaces', async event => {
      if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Untrusted DSH frame')
      const entries = registry().list()
      const rows = await Promise.all(entries.map(async entry => {
        try {
          const stats = statSync(entry.path)
          const sessions = await readCodingSessionCatalog(entry.path)
          const createdAt = Math.trunc(stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.mtimeMs)
          const updatedAt = Math.max(createdAt, ...sessions.map(row => row.updatedAt ?? createdAt))
          return { ...entry, sessions, createdAt, updatedAt }
        } catch { return { ...entry, sessions: [] } }
      }))
      if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Inactive DSH frame')
      return rows
    })
    ipcMain.handle('desktop:dsh-pick-workspace', async (event, context: unknown) => {
      if (!isLocalDshFrame(event, window?.webContents) || workspaceBusy) throw new Error('Workspace chooser is busy')
      fileContext(context)
      registry().clearPick()
      workspaceBusy = true
      try {
        const options = { title: '选择工作区', properties: ['openDirectory'] as Array<'openDirectory'> }
        const selected = window === undefined ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(window, options)
        fileContext(context)
        if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Inactive workspace chooser')
        return selected.canceled || selected.filePaths[0] === undefined ? null : registry().picked(selected.filePaths[0])
      } finally { workspaceBusy = false }
    })
    ipcMain.handle('desktop:dsh-open-workspace', async (event, payload: unknown) => {
      if (!isLocalDshFrame(event, window?.webContents) || workspaceBusy || configuringModel || typeof payload !== 'object' || payload === null) throw new Error('Workspace is unavailable')
      const input = payload as Record<string, unknown>
      fileContext(input['context'])
      const owner = client
      workspaceBusy = true
      try {
        const { tasks, known } = await activeTasks()
        fileContext(input['context'])
        if (!known || tasks.length > 0) throw new Error('Stop the active turn before switching workspace')
        const entry = input['path'] !== undefined && typeof input['path'] === 'string'
          ? registry().adopt(input['path']) : typeof input['workspaceId'] === 'string' ? registry().resolve(input['workspaceId']) : undefined
        if (entry === undefined) throw new Error('Unknown workspace')
        if (entry.path === workspaceRoot) return entry
        await owner.dispose()
        workspaceRoot = entry.path
        client = createClient('coding')
        await client.start()
        pushView()
        return entry
      } finally { workspaceBusy = false }
    })
    ipcMain.handle('desktop:workspace-files', async (event, payload: unknown) => {
      const input = parseHostParams('workspaceFiles', payload)
      const owner = client
      if (!input.ok || !isLocalDshFrame(event, window?.webContents)
        || !matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, input.value.context)) throw new Error('Inactive file context')
      const result = await owner.call('workspaceFiles', input.value)
      if (client !== owner || !isLocalDshFrame(event, window?.webContents)
        || !matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, input.value.context)) throw new Error('Inactive file context')
      return result
    })
    ipcMain.handle('desktop:coding-action', (event, payload: unknown) => {
      if (!isLocalDshFrame(event, window?.webContents) || workspaceBusy) throw new Error('Untrusted or busy DSH frame')
      const input = parseHostParams('codingAction', payload)
      if (!input.ok) throw new Error(input.error.message)
      if (!matchesCodingContext(client.instanceId, client.snapshot()?.coding, input.value.context)) throw new Error('Inactive Coding context')
      return client.call('codingAction', input.value)
    })
    ipcMain.handle('desktop:coding-attachment', async (event, payload: unknown) => {
      const input = parseHostParams('codingAttachment', payload)
      const owner = client
      if (!input.ok || workspaceBusy || !isLocalDshFrame(event, window?.webContents)
        || !matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, input.value.context)) throw new Error('Inactive attachment context')
      const result = await owner.call('codingAttachment', input.value)
      if (client !== owner || !isLocalDshFrame(event, window?.webContents)
        || !matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, input.value.context)) throw new Error('Inactive attachment context')
      return result
    })
  } else {

  ipcMain.handle('desktop:select-workspace', async (_event, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    const options: { title: string; properties: Array<'openDirectory'> } = {
      title: '选择工作区',
      properties: ['openDirectory'],
    }
    const selected = window === undefined
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(window, options)
    if (selected.canceled || selected.filePaths[0] === undefined) return false
    const next = selected.filePaths[0]
    const { tasks } = await activeTasks()
    if (tasks.length > 0) return false
    await client.dispose()
    workspaceRoot = next
    cachedApiKey = loadCredential(next) ?? process.env.MCU_MODEL_API_KEY ?? ''
    client = createClient(sessionMode)
    await client.start()
    pushView()
    return true
  })

  ipcMain.handle('desktop:prompt', async (_event, text: unknown, hostInstanceId: unknown, attachments: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    // 用户输入直接进模型：只做长度与非空校验，不做 Shell/路径解释。
    if (typeof text !== 'string' || text.trim() === '') throw new Error('invalid prompt')
    if (text.length > 8_000) throw new Error('prompt too long')
    if (attachments !== undefined && (!Array.isArray(attachments) || attachments.some((item) => typeof item !== 'string'))) {
      throw new Error('invalid attachments')
    }
    try {
      const result = await client.call('prompt', {
        text,
        ...(attachments === undefined || attachments.length === 0 ? {} : { attachments: attachments as string[] }),
      })
      return result.accepted
    } catch {
      return false
    }
  })

  ipcMain.handle('desktop:decide', async (_event, payload: unknown) => {
    const parsed = parseHostParams('decide', payload)
    if (!parsed.ok) throw new Error(parsed.error.message)
    if (!sameInstance(payload)) return false
    return client.call('decide', parsed.value)
  })

  ipcMain.handle('desktop:human', async (_event, payload: unknown) => {
    const parsed = parseHostParams('human', payload)
    if (!parsed.ok) throw new Error(parsed.error.message)
    if (!sameInstance(payload)) return false
    return client.call('human', parsed.value)
  })

  ipcMain.handle('desktop:abort', async (_event, payload: unknown) => {
    const parsed = parseHostParams('abort', payload)
    if (!parsed.ok) throw new Error(parsed.error.message)
    if (!sameInstance(payload)) return false
    return client.call('abort', parsed.value)
  })

  ipcMain.handle('desktop:build-log', async (_event, payload: unknown) => {
    const parsed = parseHostParams('buildLog', payload)
    if (!parsed.ok) throw new Error(parsed.error.message)
    if (!sameInstance(payload)) return undefined
    try {
      return await client.call('buildLog', parsed.value)
    } catch {
      // 日志不属于本实例/本 Run 或已被清理：UI 显示「不可用」而不是报错。
      return undefined
    }
  })

  ipcMain.handle('desktop:configure-model', async (_event, payload: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    if (typeof payload !== 'object' || payload === null) throw new Error('invalid model config')
    const record = payload as Record<string, unknown>
    const providerId = typeof record['providerId'] === 'string' ? record['providerId'].trim() : ''
    const modelId = typeof record['modelId'] === 'string' ? record['modelId'].trim() : ''
    const api = typeof record['api'] === 'string' ? record['api'].trim() : ''
    if (providerId === '' || modelId === '' || api === '') throw new Error('providerId, modelId and api are required')
    const optional = (key: string): string | undefined =>
      typeof record[key] === 'string' && record[key].trim() !== '' ? record[key].trim() : undefined
    const baseUrl = optional('baseUrl')
    const apiKey = optional('apiKey')
    const displayName = optional('displayName')
    if (apiKey !== undefined) saveCredential(workspaceRoot, apiKey)
    return client.call('configureModel', {
      providerId,
      modelId,
      api,
      ...(baseUrl === undefined ? {} : { baseUrl }),
      ...(apiKey === undefined ? {} : { apiKey }),
      ...(displayName === undefined ? {} : { displayName }),
    })
  })

  ipcMain.handle('desktop:create-session', async (_event, name: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return undefined
    if (name !== undefined && typeof name !== 'string') throw new Error('invalid session name')
    const result = await client.call('createSession', name === undefined || name.trim() === '' ? {} : { name: name.trim() })
    return result.sessionId === '' ? undefined : result.sessionId
  })

  ipcMain.handle('desktop:switch-session', async (_event, sessionId: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    if (typeof sessionId !== 'string' || sessionId === '') throw new Error('invalid session id')
    return client.call('switchSession', { sessionId })
  })

  ipcMain.handle('desktop:rename-session', async (_event, sessionId: unknown, name: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    if (typeof sessionId !== 'string' || sessionId === '') throw new Error('invalid session id')
    if (typeof name !== 'string' || name.trim() === '') throw new Error('invalid session name')
    return client.call('renameSession', { sessionId, name: name.trim() })
  })

  ipcMain.handle('desktop:remove-session', async (_event, sessionId: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    if (typeof sessionId !== 'string' || sessionId === '') throw new Error('invalid session id')
    return client.call('removeSession', { sessionId })
  })

  ipcMain.handle('desktop:list-files', async (_event, path: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return []
    if (path !== undefined && typeof path !== 'string') throw new Error('invalid path')
    const result = await client.call('listFiles', path === undefined || path === '' ? {} : { path })
    return result.entries
  })

  ipcMain.handle('desktop:read-file', async (_event, path: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return undefined
    if (typeof path !== 'string' || path === '') throw new Error('invalid path')
    return client.call('readFile', { path })
  })

  ipcMain.handle('desktop:revert-changes', async (_event, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) {
      return { reverted: [], conflicts: [] }
    }
    return client.call('revertChanges', undefined)
  })

  ipcMain.handle('desktop:compact-context', async (_event, instructions: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    if (instructions !== undefined && typeof instructions !== 'string') throw new Error('invalid instructions')
    return client.call('compactContext', instructions === undefined || instructions.trim() === '' ? {} : { instructions: instructions.trim() })
  })

  ipcMain.handle('desktop:terminal-open', async (_event, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return { id: '' }
    return client.call('terminalOpen', undefined)
  })

  ipcMain.handle('desktop:terminal-input', async (_event, data: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    if (typeof data !== 'string') throw new Error('invalid terminal input')
    return client.call('terminalInput', { data })
  })

  ipcMain.handle('desktop:terminal-resize', async (_event, cols: unknown, rows: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    if (typeof cols !== 'number' || typeof rows !== 'number') throw new Error('invalid terminal size')
    return client.call('terminalResize', { cols: Math.trunc(cols), rows: Math.trunc(rows) })
  })

  ipcMain.handle('desktop:terminal-close', async (_event, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    return client.call('terminalClose', undefined)
  })

  ipcMain.handle('desktop:git-status', async (_event, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return { status: '', diff: '' }
    return client.call('gitStatus', undefined)
  })

  ipcMain.handle('desktop:list-models', async (_event, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return []
    try {
      const result = await client.call('listModels', undefined)
      return result.models
    } catch {
      return []
    }
  })

  ipcMain.handle('desktop:read-command-output', async (_event, toolCallId: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return undefined
    if (typeof toolCallId !== 'string' || toolCallId === '') throw new Error('invalid toolCallId')
    try {
      return await client.call('readCommandOutput', { toolCallId })
    } catch {
      return undefined
    }
  })

  ipcMain.handle('desktop:search-files', async (_event, query: unknown, path: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return { matches: [], truncated: false }
    if (typeof query !== 'string' || query.trim() === '') return { matches: [], truncated: false }
    if (path !== undefined && typeof path !== 'string') throw new Error('invalid path')
    return client.call('searchFiles', {
      query: query.trim(),
      ...(path === undefined || path === '' ? {} : { path }),
    })
  })

  ipcMain.handle('desktop:switch-mode', async (_event, mode: unknown) => {
    // 会话模式在装配时固定：切换等于“结束当前会话，用另一模式开新会话”。
    if (mode !== 'chat' && mode !== 'task' && mode !== 'coding') throw new Error('invalid session mode')
    const { tasks } = await activeTasks()
    if (tasks.length > 0) return false
    await client.dispose()
    client = createClient(mode)
    await client.start()
    pushView()
    return true
  })

  ipcMain.handle('desktop:host-restart', async () => {
    await client.restart()
    pushView()
    return client.connected
  })
  }

  app.whenReady().then(async () => {
    if (localDsh) await configureLocalDshSession(electron.session.fromPartition(localDshScheme), app.isPackaged
      ? join(process.resourcesPath, 'dsh-desktop') : join(here, '../../..', '.dsh-reference', 'local-dist', 'desktop'))
    if (app.isPackaged && localDsh && !process.env.MCU_WORKSPACE_ROOT?.trim()) {
      workspaceRoot = join(app.getPath('documents'), 'Agent Desktop')
      mkdirSync(workspaceRoot, { recursive: true })
      client = createClient(sessionMode)
    }
    const stored = defaultDshModel && cachedApiKey === '' ? loadCredential(dshCredential) : localDsh ? undefined : loadCredential(workspaceRoot)
    if (stored !== undefined) {
      cachedApiKey = stored
      client = createClient(sessionMode)
    }
    window = createWindow()
    // Host 启动失败不阻塞开窗：状态只体现在视图的 connection 字段里。
    void client.start().catch((error: unknown) => {
      console.error('HOST_START_FAILED', error instanceof Error ? error.message : String(error))
      pushView()
    })
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) window = createWindow()
    })
  }).catch((error: unknown) => {
    console.error('MAIN_BOOT_FAILED', error instanceof Error ? error.message : String(error))
    if (localDsh) app.exit(1)
  })

  app.on('before-quit', (event) => {
    if (quitConfirmed) return
    event.preventDefault()
    void requestQuit().then((ok) => {
      if (ok) app.quit()
    })
  })

  app.on('window-all-closed', () => {
    app.quit()
  })
}
