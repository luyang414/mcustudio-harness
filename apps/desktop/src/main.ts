/** Electron main：单实例、最小 preload、IPC 转发；Host 在独立 utilityProcess 里。 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { matchesCodingContext, parseHostParams, type SessionMode } from '@agent-desktop/desktop-protocol'
import { createElectronHostTransport } from './electron-host.js'
import { createHostClient, type HostClient } from './host-client.js'
import { startReplacementHost } from './workspace-host.js'
import { configureLocalDshSession, isLocalDshFrame, localDshEntry, localDshScheme } from './local-dsh.js'
import { UserTerminals } from './user-terminals.js'
import { mcpSettingsFileFor, readMcpSettings, removeMcpServer, saveMcpServer } from './mcp-settings.js'
import { deletePromptTemplate, installStarterPromptTemplates, listPromptTemplates, savePromptTemplate, type PromptTemplateScope } from './prompt-templates.js'
import { NativeOpen } from './native-open.js'
import { LocalWorkspaces } from './local-workspaces.js'
import { DEFAULT_CHAT_PREFERENCES, DEFAULT_NOTIFICATION_PREFERENCES, DEFAULT_TERMINAL_PREFERENCES, isLocalePreference, readPreferences, themePreferencesOf, writePreferences,
  type ChatPreferences, type DesktopPreferences, type HiddenModelRef, type ModelContextOverride, type NotificationPreferences, type TerminalPreferences, type ThemePreferences } from './preferences.js'
import { notificationStatus, parseNotificationEvent, shouldShowNotification, TEST_NOTIFICATION } from './notifications.js'
import { captionLabels, WINDOWS_APPEARANCE_CHANNEL, WINDOWS_MENU_CHANNEL, WINDOWS_TITLEBAR_HEIGHT } from './windows-layout.js'
import type { MenuItemConstructorOptions } from 'electron'
import { readSessionExport } from './session-export.js'
import { mutateSessionState, readSessionState, type SessionStateAction } from './session-state.js'
import { readCodingSessionCatalog } from '@agent-desktop/desktop-host/session-catalog'
import { bestHistoricalSessionId, lastSessionIdFor } from './session-start.js'
import { needsQuitConfirmation, quitPrompt } from './quit-guard.js'
import { createLifecycleDiagnostics, diagnosticError } from './lifecycle-diagnostics.js'

const require = createRequire(import.meta.url)
const electron = require('electron') as typeof import('electron')
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, safeStorage } = electron
const here = dirname(fileURLToPath(import.meta.url))
const smoke = process.env.MCU_DESKTOP_SMOKE === '1'
/** Playwright _electron 门禁：同样不 show 窗口，但不自动跑冒烟脚本、不接管 IPC。 */
const e2e = process.env.MCU_DESKTOP_E2E === '1'
// Windows 通知中心依赖稳定的 AppUserModelID；开发/打包使用同一 ID，避免通知来源显示为 electron.app。
app.setAppUserModelId('cn.mcustudio.harness')

/** Windows caption fallback before the DSH renderer reports its measured palette. */
function windowsCaptionFill(): string {
  return nativeTheme.shouldUseDarkColors ? '#1b1b1c' : '#f9fafb'
}

function windowsCaptionSymbol(): string {
  return nativeTheme.shouldUseDarkColors ? '#f9fafb' : '#0f1115'
}
const lifecycleDirectory = process.env.MCU_TEST_LIFECYCLE_DIR?.trim()
const diagnosticDirectory = e2e && lifecycleDirectory !== undefined && lifecycleDirectory !== ''
  ? lifecycleDirectory
  : join(app.getPath('userData'), 'logs')
const diagnostic = createLifecycleDiagnostics(diagnosticDirectory)
diagnostic('main.start')
process.on('uncaughtExceptionMonitor', (error, origin) => diagnostic('main.fatal', { ...diagnosticError(error), reason: origin }))
process.on('exit', exitCode => diagnostic('main.exit', { exitCode }))
app.on('child-process-gone', (_event, details) => diagnostic('child.gone', { reason: `${details.type}:${details.reason}`, exitCode: details.exitCode }))
if ((smoke || e2e) && process.env.MCU_DESKTOP_E2E_ENABLE_GPU !== '1') app.disableHardwareAcceleration()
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
// 模型配置统一走 Pi 原生目录（~/.pi/agent/auth.json / models.json）与工作区 config/model.json；
// 不再有 Command Go 专用默认路由或加密凭据旁路。
let cachedApiKey = process.env.MCU_MODEL_API_KEY ?? ''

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
const userTerminals = new UserTerminals(() => readPreferences(app.getPath('userData')))
let quitConfirmed = false
let quitting: Promise<void> | undefined
let workspaceBusy = false

function pushView(): void {
  if (window === undefined || window.isDestroyed()) return
  window.webContents.send('desktop:view', client.view())
}

/** 显示一条系统通知；点击后恢复并聚焦应用窗口。 */
function showDesktopNotification(title: string, body: string): boolean {
  if (!Notification.isSupported()) return false
  const notification = new Notification({ title, body, silent: false })
  notification.on('click', () => {
    if (window === undefined || window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  })
  notification.show()
  return true
}

/** Windows DSH 模式用 40 DIP 自绘标题栏，隐藏 Electron 默认菜单行；快捷键仍由隐藏菜单注册。 */
function installWindowsApplicationMenu(): void {
  if (process.platform !== 'win32') return
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'toggleDevTools', visible: false },
    { role: 'toggleDevTools', visible: false, accelerator: 'F12' },
  ]))
}

/** MCP 配置优先环境变量；Coding 模式默认使用工作区 `.mcu-desktop/mcp.json`（文件缺失时 Host 视为未配置）。 */
function mcpConfigPathFor(root: string, mode: SessionMode): string | undefined {
  const configured = process.env.MCU_MCP_CONFIG?.trim()
  if (configured !== undefined && configured !== '') return configured
  return mode === 'coding' ? join(root, '.mcu-desktop', 'mcp.json') : undefined
}

function createClient(mode: SessionMode, root = workspaceRoot): HostClient {
  const mcpConfigPath = mcpConfigPathFor(root, mode)
  const configuredAgentDir = readPreferences(app.getPath('userData')).uiEnvironment?.agentDir
  const piAgentDir = configuredAgentDir?.trim() || process.env.MCU_PI_AGENT_DIR?.trim()
  const next = createHostClient({
    transport: createElectronHostTransport({
      entry: hostEntry,
      diagnostic,
      env: {
        ...process.env,
        MCU_SESSION_MODE: mode,
        // 用户级偏好目录：Host 只读，Main 是唯一写入者（见 preferences.ts）。
        MCU_PREFERENCE_DIR: app.getPath('userData'),
        ...(piAgentDir === undefined || piAgentDir === '' ? {} : { MCU_PI_AGENT_DIR: piAgentDir }),
        ...(mcpConfigPath === undefined ? {} : { MCU_MCP_CONFIG: mcpConfigPath }),
        ...(cachedApiKey === '' ? {} : { MCU_MODEL_API_KEY: cachedApiKey }),
        ...(demo ? { MCU_DESKTOP_DEMO: '1' } : {}),
        ...(localDsh ? { MCU_DESKTOP_DEMO: '', MCU_SANDBOX_MODE: process.env.MCU_SANDBOX_MODE === 'read-only' ? 'read-only' : 'workspace-write', MCU_MODEL_API_KEY: cachedApiKey } : {}),
      },
    }),
    workspaceRoot: root,
    sessionId: process.env.MCU_SESSION_ID ?? lastSessionIdFor(root) ?? 'desktop-session',
    mode,
    nextViewRevision: () => ++viewRevision,
    onView: () => { if (client === next && !workspaceBusy) pushView() },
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
  diagnostic('quit.confirm', { accepted: choice === 1 })
  return choice === 1
}

async function requestQuit(): Promise<boolean> {
  diagnostic('quit.request', diagnosticError(new Error()))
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
    backgroundColor: localDsh && process.platform === 'win32' ? windowsCaptionFill() : '#f6f7f9',
    title: 'McuStudio Harness',
    ...(localDsh && process.platform === 'win32' ? {
      titleBarStyle: 'hidden' as const,
      titleBarOverlay: {
        height: WINDOWS_TITLEBAR_HEIGHT,
        color: windowsCaptionFill(),
        symbolColor: windowsCaptionSymbol(),
      },
    } : {}),
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      ...(localDsh ? { session: electron.session.fromPartition(localDshScheme),
        additionalArguments: ['--local-dsh-host'] } : {}),
    },
  })

  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  created.webContents.on('will-navigate', (event) => event.preventDefault())
  if (localDsh) created.webContents.on('will-frame-navigate', (event) => event.preventDefault())
  created.webContents.on('did-fail-load', (_event, code, description, url) => {
    console.error('RENDERER_LOAD_FAILED', code, description, url)
  })
  created.webContents.on('render-process-gone', (_event, details) => {
    diagnostic('renderer.gone', { reason: details.reason, exitCode: details.exitCode })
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
    diagnostic('window.close', diagnosticError(new Error()))
    if (quitConfirmed) return
    event.preventDefault()
    void requestQuit().then((ok) => {
      if (ok && !created.isDestroyed()) created.destroy()
    })
  })
  created.on('closed', () => {
    diagnostic('window.closed')
    window = undefined
  })

  if (localDsh) void created.loadURL(localDshEntry)
  else void created.loadFile(join(here, '..', 'renderer-dist', 'index.html'))
  return created
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  diagnostic('main.lock-denied')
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
    let configuringModel = false
    ipcMain.handle('desktop:dsh-terminal', (event, payload: unknown) => {
      if (workspaceBusy || !isLocalDshFrame(event, window?.webContents)) throw new Error('Inactive terminal frame')
      const coding = client.snapshot()?.coding
      if (coding === undefined || typeof payload !== 'object' || payload === null
        || (payload as Record<string, unknown>)['workspaceId'] !== coding.workspaceId) throw new Error('Inactive terminal workspace')
      return userTerminals.invoke(coding.workspaceRoot, coding.sessionId, payload)
    })
    let workspaces: LocalWorkspaces | undefined
    const registry = () => workspaces ??= new LocalWorkspaces(join(app.getPath('userData'), 'workspaces.json'), workspaceRoot)
    // The DSH renderer persists its selected session in localStorage; a stale blank
    // desktop-session there must not hide every older conversation on restart.
    ipcMain.on('desktop:dsh-initial-selection', (event) => {
      if (window === undefined || event.sender !== window.webContents) { event.returnValue = undefined; return }
      try {
        const all = [...registry().list(), ...registry().listDetached()]
        event.returnValue = bestHistoricalSessionId(all.map(entry => ({ workspaceId: entry.workspaceId, path: entry.path })))
      } catch {
        event.returnValue = undefined
      }
    })
    const fileContext = (payload: unknown) => {
      const input = parseHostParams('codingAction', { kind: 'createSession', context: payload })
      if (!input.ok || !matchesCodingContext(client.instanceId, client.snapshot()?.coding, input.value.context)) throw new Error('Inactive workspace context')
      return input.value.context
    }
    /** 原生打开只认当前登记工作区或未分组会话根：允许从其他工作区的会话行打开其目录，但路径仍由该根校验。 */
    const nativeContext = (payload: unknown) => {
      const input = parseHostParams('codingAction', { kind: 'createSession', context: payload })
      if (!input.ok) throw new Error('Inactive native context')
      const entry = registry().resolveAny(input.value.context.workspaceId)
      return { context: input.value.context, root: entry.path }
    }
    const nativeOpen = new NativeOpen(app, electron.shell)
    const userDataPath = app.getPath('userData')
    ipcMain.handle('desktop:dsh-preferences', event => {
      if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Untrusted DSH frame')
      return readPreferences(userDataPath)
    })
    ipcMain.handle('desktop:dsh-set-developer-tools', (event, enabled: unknown) => {
      if (!isLocalDshFrame(event, window?.webContents) || typeof enabled !== 'boolean') return false
      writePreferences(userDataPath, { ...readPreferences(userDataPath), developerToolsEnabled: enabled })
      return true
    })
    ipcMain.handle('desktop:dsh-set-default-permission', (event, mode: unknown) => {
      if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Untrusted DSH frame')
      if (mode !== 'read-only' && mode !== 'workspace-write' && mode !== 'danger-full-access') return false
      try {
        writePreferences(userDataPath, { ...readPreferences(userDataPath), defaultPermissionMode: mode })
        return true
      } catch {
        return false
      }
    })
    // 偏好命名空间补丁：只接受 locale/ui-theme/ui-conversation 的已知字段，逐字段校验后由 Main 单写者落盘。
    ipcMain.handle('desktop:dsh-set-preferences', (event, patch: unknown) => {
      if (!isLocalDshFrame(event, window?.webContents)) return false
      if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return false
      const input = patch as Record<string, unknown>
      if (!Object.keys(input).every(key => key === 'locale' || key === 'uiTheme' || key === 'uiConversation'
        || key === 'uiModels' || key === 'uiTerminal' || key === 'uiChat' || key === 'uiEnvironment'
        || key === 'uiNotifications')) return false
      try {
        const current = readPreferences(userDataPath)
        const next: DesktopPreferences = { ...current }
        if ('locale' in input) {
          const section = input['locale']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return false
          const record = section as Record<string, unknown>
          if (!Object.keys(record).every(key => key === 'preference')) return false
          if ('preference' in record) {
            const preference = record['preference']
            if (preference === null) next.locale = {}
            else if (isLocalePreference(preference)) next.locale = { preference }
            else return false
          }
        }
        if ('uiTheme' in input) {
          const section = input['uiTheme']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return false
          const record = section as Record<string, unknown>
          const theme: Partial<ThemePreferences> = {}
          for (const [field, value] of Object.entries(record)) {
            switch (field) {
              case 'preference':
                if (value !== 'light' && value !== 'dark' && value !== 'system') return false
                theme.preference = value
                break
              case 'fontSize':
                if (typeof value !== 'number' || !Number.isInteger(value) || value < 10 || value > 22) return false
                theme.fontSize = value
                break
              case 'codeFontSize':
                if (typeof value !== 'number' || !Number.isInteger(value) || value < 10 || value > 16) return false
                theme.codeFontSize = value
                break
              case 'terminalFontSize':
                if (typeof value !== 'number' || !Number.isInteger(value) || value < 10 || value > 20) return false
                theme.terminalFontSize = value
                break
              case 'textFontFamily':
              case 'codeFontFamily':
              case 'terminalFontFamily':
                if (typeof value !== 'string' || value.length > 1024) return false
                theme[field] = value
                break
              default:
                return false
            }
          }
          next.uiTheme = { ...themePreferencesOf(current), ...theme }
        }
        if ('uiConversation' in input) {
          const section = input['uiConversation']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return false
          const record = section as Record<string, unknown>
          if (!Object.keys(record).every(key => key === 'busyEnter')) return false
          const busyEnter = record['busyEnter']
          if (busyEnter !== undefined && busyEnter !== 'queue' && busyEnter !== 'steer') return false
          next.uiConversation = { busyEnter: busyEnter ?? current.uiConversation?.busyEnter ?? 'queue' }
        }
        if ('uiModels' in input) {
          const section = input['uiModels']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return false
          const record = section as Record<string, unknown>
          if (!Object.keys(record).every(key => key === 'hidden' || key === 'contextOverrides')) return false
          const parsed: HiddenModelRef[] = []
          if ('hidden' in record) {
            const hidden = record['hidden']
            if (!Array.isArray(hidden)) return false
            for (const entry of hidden) {
              if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return false
              const ref = entry as Record<string, unknown>
              if (!Object.keys(ref).every(key => key === 'providerId' || key === 'modelId')) return false
              const providerId = ref['providerId']
              const modelId = ref['modelId']
              if (typeof providerId !== 'string' || providerId.trim() === '' || providerId.length > 200) return false
              if (typeof modelId !== 'string' || modelId.trim() === '' || modelId.length > 200) return false
              parsed.push({ providerId, modelId })
            }
          } else {
            parsed.push(...(current.uiModels?.hidden ?? []))
          }
          const overrides: ModelContextOverride[] = []
          if ('contextOverrides' in record) {
            const rawOverrides = record['contextOverrides']
            if (!Array.isArray(rawOverrides)) return false
            for (const entry of rawOverrides) {
              if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return false
              const row = entry as Record<string, unknown>
              if (!Object.keys(row).every(key => key === 'providerId' || key === 'modelId' || key === 'contextWindow')) return false
              const providerId = row['providerId']
              const modelId = row['modelId']
              const contextWindow = row['contextWindow']
              if (typeof providerId !== 'string' || providerId.trim() === '' || providerId.length > 200) return false
              if (typeof modelId !== 'string' || modelId.trim() === '' || modelId.length > 200) return false
              if (typeof contextWindow !== 'number' || !Number.isInteger(contextWindow) || contextWindow < 1_024 || contextWindow > 4_000_000) return false
              overrides.push({ providerId, modelId, contextWindow })
            }
          } else {
            overrides.push(...(current.uiModels?.contextOverrides ?? []))
          }
          next.uiModels = { hidden: parsed, ...(overrides.length === 0 ? {} : { contextOverrides: overrides }) }
        }
        if ('uiTerminal' in input) {
          const section = input['uiTerminal']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return false
          const record = section as Record<string, unknown>
          if (!Object.keys(record).every(key => key === 'shell' || key === 'scrollbackLines')) return false
          const shell = record['shell']
          const scrollbackLines = record['scrollbackLines']
          if (shell !== undefined && shell !== 'auto' && shell !== 'pwsh' && shell !== 'powershell' && shell !== 'cmd') return false
          if (scrollbackLines !== undefined && (typeof scrollbackLines !== 'number' || !Number.isInteger(scrollbackLines)
            || scrollbackLines < 0 || scrollbackLines > 200_000)) return false
          const terminal: TerminalPreferences = {
            shell: shell ?? current.uiTerminal?.shell ?? DEFAULT_TERMINAL_PREFERENCES.shell,
            scrollbackLines: scrollbackLines ?? current.uiTerminal?.scrollbackLines ?? DEFAULT_TERMINAL_PREFERENCES.scrollbackLines,
          }
          next.uiTerminal = terminal
        }
        if ('uiChat' in input) {
          const section = input['uiChat']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return false
          const record = section as Record<string, unknown>
          if (!Object.keys(record).every(key => key === 'composerSize')) return false
          const composerSize = record['composerSize']
          if (composerSize !== undefined && composerSize !== 'compact' && composerSize !== 'roomy' && composerSize !== 'half-chat') return false
          const chat: ChatPreferences = {
            composerSize: composerSize ?? current.uiChat?.composerSize ?? DEFAULT_CHAT_PREFERENCES.composerSize,
          }
          next.uiChat = chat
        }
        if ('uiEnvironment' in input) {
          const section = input['uiEnvironment']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return false
          const record = section as Record<string, unknown>
          if (!Object.keys(record).every(key => key === 'agentDir')) return false
          const agentDir = record['agentDir']
          if (agentDir !== undefined && agentDir !== null && (typeof agentDir !== 'string' || agentDir.length > 1024
            || (agentDir.trim() !== '' && !isAbsolute(agentDir.trim())))) return false
          next.uiEnvironment = typeof agentDir === 'string' && agentDir.trim() !== '' ? { agentDir: agentDir.trim() } : {}
        }
        if ('uiNotifications' in input) {
          const section = input['uiNotifications']
          if (typeof section !== 'object' || section === null || Array.isArray(section)) return false
          const record = section as Record<string, unknown>
          if (!Object.keys(record).every(key => key === 'enabled' || key === 'turnComplete' || key === 'approval')) return false
          const notifications: NotificationPreferences = { ...DEFAULT_NOTIFICATION_PREFERENCES, ...current.uiNotifications }
          for (const [field, value] of Object.entries(record)) {
            if (typeof value !== 'boolean') return false
            notifications[field as keyof NotificationPreferences] = value
          }
          next.uiNotifications = notifications
        }
        writePreferences(userDataPath, next)
        return true
      } catch {
        return false
      }
    })
    ipcMain.handle('desktop:providers', async (event, request: unknown) => {
      if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Untrusted DSH frame')
      if (typeof request !== 'object' || request === null) throw new Error('invalid provider request')
      return client.call('providers', request as import('@agent-desktop/desktop-protocol').ProviderRequest)
    })
    ipcMain.handle('desktop:dsh-prompt-templates', async (event, request: unknown) => {
      if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Untrusted DSH frame')
      if (typeof request !== 'object' || request === null || Array.isArray(request)) throw new Error('invalid prompt template request')
      const input = request as Record<string, unknown>
      const activeRoot = client.snapshot()?.coding?.workspaceRoot ?? workspaceRoot
      const configuredAgentDir = readPreferences(app.getPath('userData')).uiEnvironment?.agentDir
      const agentDir = configuredAgentDir?.trim() || process.env.MCU_PI_AGENT_DIR?.trim() || undefined
      const scope = input['scope'] === 'project' ? 'project' : input['scope'] === 'global' ? 'global' : undefined
      switch (input['op']) {
        case 'list':
          return listPromptTemplates(activeRoot, agentDir)
        case 'save':
          if (scope === undefined) throw new Error('模板作用域无效。')
          return savePromptTemplate(scope as PromptTemplateScope, activeRoot, {
            name: input['name'], description: input['description'], argumentHint: input['argumentHint'], body: input['body'],
          }, agentDir)
        case 'delete':
          if (scope === undefined) throw new Error('模板作用域无效。')
          return deletePromptTemplate(scope as PromptTemplateScope, activeRoot, input['name'], agentDir)
        case 'install-starters':
          if (scope === undefined) throw new Error('模板作用域无效。')
          return installStarterPromptTemplates(scope as PromptTemplateScope, activeRoot, agentDir)
        default:
          throw new Error('unknown prompt template request')
      }
    })
    ipcMain.handle('desktop:dsh-notifications', (event, request: unknown) => {
      if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Untrusted DSH frame')
      if (typeof request !== 'object' || request === null || Array.isArray(request)) throw new Error('invalid notification request')
      const input = request as Record<string, unknown>
      const preferences = { ...DEFAULT_NOTIFICATION_PREFERENCES, ...readPreferences(userDataPath).uiNotifications }
      const supported = Notification.isSupported()
      if (input['op'] === 'status') return notificationStatus(supported, preferences)
      if (input['op'] === 'test') {
        return { supported, shown: showDesktopNotification(TEST_NOTIFICATION.title, TEST_NOTIFICATION.body) }
      }
      if (input['op'] !== 'event') throw new Error('unknown notification request')
      const parsed = parseNotificationEvent(input['event'])
      if (parsed === undefined) return false
      if (!shouldShowNotification(preferences, parsed.kind, window?.isFocused() ?? true, supported)) return false
      return showDesktopNotification(parsed.title, parsed.body)
    })
    if (process.platform === 'win32') {
      const editItem = (label: string, keyCode: string, modifiers: Array<'control'>, accelerator?: string): MenuItemConstructorOptions => ({
        label,
        ...(accelerator === undefined ? {} : { accelerator }),
        click: () => {
          const contents = window?.webContents
          if (contents === undefined || contents.isDestroyed()) return
          contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
          contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
        },
      })
      const captionMenuItems = (name: 'application' | 'edit', language: string): MenuItemConstructorOptions[] => {
        const labels = captionLabels(language)
        if (name === 'application') {
          return [
            { label: labels.about, click: () => {
              void dialog.showMessageBox({ type: 'info', title: labels.about, message: 'McuStudio Harness', detail: `版本 ${app.getVersion()}` })
            } },
            { type: 'separator' },
            { label: labels.exit, click: () => { app.quit() } },
          ]
        }
        return [
          editItem(labels.undo, 'Z', ['control'], 'Ctrl+Z'),
          editItem(labels.redo, 'Y', ['control'], 'Ctrl+Y'),
          { type: 'separator' },
          editItem(labels.cut, 'X', ['control'], 'Ctrl+X'),
          editItem(labels.copy, 'C', ['control'], 'Ctrl+C'),
          editItem(labels.paste, 'V', ['control'], 'Ctrl+V'),
          editItem(labels.delete, 'Delete', []),
          { type: 'separator' },
          editItem(labels.selectAll, 'A', ['control'], 'Ctrl+A'),
        ]
      }
      ipcMain.handle(WINDOWS_MENU_CHANNEL, (event, name: unknown, x: unknown, y: unknown, language: unknown) => {
        if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Untrusted DSH frame')
        const owner = window
        if (owner === undefined) throw new Error('Inactive window')
        if ((name !== 'application' && name !== 'edit')
          || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)
          || x < 0 || y < 0 || x > 100_000 || y > 100_000) throw new Error('invalid caption menu request')
        const zoom = owner.webContents.getZoomFactor()
        const items = captionMenuItems(name, typeof language === 'string' ? language : app.getLocale())
        return new Promise<void>((resolve) => {
          Menu.buildFromTemplate(items).popup({ window: owner, x: Math.round(x * zoom), y: Math.round(y * zoom), callback: resolve })
        })
      })
      ipcMain.on(WINDOWS_APPEARANCE_CHANNEL, (event, _language: unknown, color: unknown, symbolColor: unknown) => {
        if (window === undefined || event.sender !== window.webContents) return
        if (event.senderFrame === null || !event.senderFrame.url.startsWith(`${localDshScheme}://app/`)) return
        const validColor = (value: unknown): value is string => typeof value === 'string'
          && /^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\))$/iu.test(value)
        if (validColor(color) && validColor(symbolColor)) window.setTitleBarOverlay({ color, symbolColor })
      })
    }
    ipcMain.handle('desktop:dsh-mcp', async (event, request: unknown) => {
      if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Untrusted DSH frame')
      if (typeof request !== 'object' || request === null || Array.isArray(request)) throw new Error('invalid MCP request')
      const input = request as Record<string, unknown>
      const activeRoot = client.snapshot()?.coding?.workspaceRoot ?? workspaceRoot
      const file = process.env.MCU_MCP_CONFIG?.trim() || mcpSettingsFileFor(activeRoot)
      switch (input['op']) {
        case 'status': {
          const status = readMcpSettings(file)
          return { ...status, health: client.view().snapshot?.mcp ?? [] }
        }
        case 'save': return { ...saveMcpServer(file, input['server']), health: client.view().snapshot?.mcp ?? [] }
        case 'remove': return { ...removeMcpServer(file, String(input['id'] ?? '')), health: client.view().snapshot?.mcp ?? [] }
        default: throw new Error('unknown MCP request')
      }
    })
    ipcMain.handle('desktop:dsh-copy-text', (event, text: unknown) => {
      if (!isLocalDshFrame(event, window?.webContents) || typeof text !== 'string' || text.length > 256 * 1024) return false
      electron.clipboard.writeText(text)
      return true
    })
    let savingSessionLog = false
    ipcMain.handle('desktop:dsh-session-export', async (event, payload: unknown) => {
      if (workspaceBusy || !isLocalDshFrame(event, window?.webContents) || typeof payload !== 'object' || payload === null) throw new Error('Inactive export frame')
      const request = payload as Record<string, unknown>
      const context = fileContext(request['context'])
      if (request['kind'] !== 'save' && request['kind'] !== 'markdown') throw new Error('Unsupported export operation')
      if (request['kind'] === 'markdown') {
        const result = await readSessionExport(client.snapshot()!.coding!)
        fileContext(context)
        if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Inactive export frame')
        return { markdown: result.markdown }
      }
      if (savingSessionLog) throw new Error('Session log save is already open')
      savingSessionLog = true
      try {
        const options = { title: '保存会话日志', defaultPath: `mcustudio-session-${context.sessionId.replace(/[^A-Za-z0-9_-]/gu, '_')}.zip`, filters: [{ name: 'Session ZIP', extensions: ['zip'] }] }
        const selected = window === undefined ? await dialog.showSaveDialog(options) : await dialog.showSaveDialog(window, options)
        if (selected.canceled || selected.filePath === undefined) return { cancelled: true }
        fileContext(context)
        const result = await readSessionExport(client.snapshot()!.coding!)
        fileContext(context)
        if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Inactive export frame')
        await writeFile(selected.filePath, result.zip)
        return { cancelled: false }
      } finally { savingSessionLog = false }
    })
    ipcMain.handle('desktop:dsh-native-open', async (event, payload: unknown) => {
      if (workspaceBusy || !isLocalDshFrame(event, window?.webContents) || typeof payload !== 'object' || payload === null) throw new Error('Inactive native frame')
      const request = payload as Record<string, unknown>
      const { root } = nativeContext(request['context'])
      if (request['kind'] === 'catalog') return nativeOpen.catalog(root)
      if (request['kind'] === 'applications') return nativeOpen.applications(root, request['path'])
      if (request['kind'] !== 'open') throw new Error('Unsupported native operation')
      return nativeOpen.open(root, request)
    })
    ipcMain.handle('desktop:dsh-workspaces', async event => {
      if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Untrusted DSH frame')
      const entries = [
        ...registry().list().map(entry => ({ entry, detached: false })),
        ...registry().listDetached().map(entry => ({ entry, detached: true })),
      ]
      const rows = await Promise.all(entries.map(async ({ entry, detached }) => {
        if (detached && (!existsSync(entry.path) || !statSync(entry.path).isDirectory())) return undefined
        try {
          const stats = statSync(entry.path)
          const sessions = await readCodingSessionCatalog(entry.path)
          const createdAt = Math.trunc(stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.mtimeMs)
          const updatedAt = Math.max(createdAt, ...sessions.map(row => row.updatedAt ?? createdAt))
          return { ...entry, sessions, createdAt, updatedAt, ...(detached ? { detached: true } : {}) }
        } catch { return detached ? undefined : { ...entry, sessions: [] } }
      }))
      if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Inactive DSH frame')
      return rows.flatMap(row => row === undefined ? [] : [row])
    })
    const sessionStateActions = new Set<SessionStateAction>(['pin', 'unpin', 'archive', 'unarchive'])
    ipcMain.handle('desktop:dsh-session-state', event => {
      if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Untrusted DSH frame')
      return readSessionState(userDataPath)
    })
    ipcMain.handle('desktop:dsh-session-state-set', async (event, payload: unknown) => {
      if (!isLocalDshFrame(event, window?.webContents) || workspaceBusy) throw new Error('Session state is unavailable')
      if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) throw new Error('Invalid session state request')
      const request = payload as Record<string, unknown>
      const sessionId = request['sessionId']
      const action = request['action']
      if (typeof sessionId !== 'string' || typeof action !== 'string' || !sessionStateActions.has(action as SessionStateAction)) {
        throw new Error('Invalid session state request')
      }
      const separator = sessionId.indexOf(':')
      if (separator <= 0 || separator === sessionId.length - 1) throw new Error('Invalid session id')
      const workspaceId = sessionId.slice(0, separator)
      const localSessionId = sessionId.slice(separator + 1)
      const entry = registry().resolveAny(workspaceId)
      if (action === 'pin' || action === 'archive') {
        const sessions = await readCodingSessionCatalog(entry.path)
        if (!sessions.some(row => row.id === localSessionId)) throw new Error('Session is unavailable')
      }
      if (!isLocalDshFrame(event, window?.webContents)) throw new Error('Inactive DSH frame')
      return mutateSessionState(userDataPath, action as SessionStateAction, sessionId)
    })
    ipcMain.handle('desktop:dsh-rename-workspace', (event, workspaceId: unknown, title: unknown) => {
      if (!isLocalDshFrame(event, window?.webContents) || workspaceBusy) throw new Error('Workspace is unavailable')
      if (typeof workspaceId !== 'string' || typeof title !== 'string') throw new Error('Invalid workspace rename')
      const entry = registry().rename(workspaceId, title)
      pushView()
      return entry
    })
    ipcMain.handle('desktop:dsh-delete-workspace', (event, workspaceId: unknown) => {
      if (!isLocalDshFrame(event, window?.webContents) || workspaceBusy) throw new Error('Workspace is unavailable')
      if (typeof workspaceId !== 'string') throw new Error('Invalid workspace deletion')
      const coding = client.snapshot()?.coding
      if (coding === undefined) throw new Error('Workspace is unavailable')
      const removed = registry().remove(workspaceId)
      pushView()
      return removed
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
          ? registry().adopt(input['path'], workspaceRoot) : typeof input['workspaceId'] === 'string' ? registry().resolveAny(input['workspaceId']) : undefined
        if (entry === undefined) throw new Error('Unknown workspace')
        if (entry.path === workspaceRoot) return entry
        const replacement = await startReplacementHost(owner, createClient('coding', entry.path))
        workspaceRoot = entry.path
        client = replacement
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
    ipcMain.handle('desktop:coding-action', async (event, payload: unknown) => {
      if (!isLocalDshFrame(event, window?.webContents) || workspaceBusy) throw new Error('Untrusted or busy DSH frame')
      const input = parseHostParams('codingAction', payload)
      if (!input.ok) throw new Error(input.error.message)
      if (!matchesCodingContext(client.instanceId, client.snapshot()?.coding, input.value.context)) throw new Error('Inactive Coding context')
      const owner = client
      const details = { ...input.value.context, operation: input.value.kind === 'goal' ? input.value.operation : undefined, hostPid: owner.pid }
      if (input.value.kind === 'goal') diagnostic('goal.request', details)
      try {
        const result = await owner.call('codingAction', input.value)
        if (client !== owner) throw new Error('Inactive Coding Host')
        // 切换即默认：Host 成功切换后把同一模型路由写入全局偏好；失败不影响本次切换。
        if (input.value.kind === 'selectModel') {
          try {
            const model = owner.snapshot()?.coding?.model
            writePreferences(userDataPath, {
              ...readPreferences(userDataPath),
              defaultModelSelection: {
                providerId: input.value.providerId,
                modelId: input.value.modelId,
                ...(model?.api === undefined ? {} : { api: model.api }),
                ...(model?.baseUrl === undefined ? {} : { baseUrl: model.baseUrl }),
                ...(input.value.reasoningEffort === undefined ? {} : { reasoningEffort: input.value.reasoningEffort }),
              },
            })
          } catch {
            // 全局默认是附属记录：写入失败不影响本次模型切换，也不向 renderer 抛错。
          }
        }
        if (input.value.kind === 'goal') diagnostic('goal.result', { ...details, accepted: result.sessionId !== '' })
        return { ...result, viewRevision: owner.view().viewRevision }
      } catch (error) {
        if (input.value.kind === 'goal') diagnostic('goal.error', { ...details, ...diagnosticError(error) })
        throw error
      }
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
    const contextWindow = record['contextWindow']
    if (contextWindow !== undefined && (typeof contextWindow !== 'number' || !Number.isSafeInteger(contextWindow)
      || contextWindow < 1_024 || contextWindow > 4_000_000)) throw new Error('contextWindow must be an integer in [1024, 4000000]')
    if (apiKey !== undefined) saveCredential(workspaceRoot, apiKey)
    return client.call('configureModel', {
      providerId,
      modelId,
      api,
      ...(baseUrl === undefined ? {} : { baseUrl }),
      ...(apiKey === undefined ? {} : { apiKey }),
      ...(displayName === undefined ? {} : { displayName }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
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
      workspaceRoot = join(app.getPath('documents'), 'McuStudio Harness')
      mkdirSync(workspaceRoot, { recursive: true })
      client = createClient(sessionMode)
    }
    // 兼容桌面（--compat-desktop）仍可按工作区读取加密凭据；DSH 模式凭据由 Pi auth.json 管理。
    const stored = localDsh ? undefined : loadCredential(workspaceRoot)
    if (stored !== undefined) {
      cachedApiKey = stored
      client = createClient(sessionMode)
    }
    if (localDsh && process.platform === 'win32') installWindowsApplicationMenu()
    window = createWindow()
    // Host 启动失败不阻塞开窗：状态只体现在视图的 connection 字段里。
    void client.start().catch((error: unknown) => {
      diagnostic('host.start-failed', diagnosticError(error))
      console.error('HOST_START_FAILED', error instanceof Error ? error.message : String(error))
      pushView()
    })
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) window = createWindow()
    })
  }).catch((error: unknown) => {
    diagnostic('main.boot-failed', diagnosticError(error))
    console.error('MAIN_BOOT_FAILED', error instanceof Error ? error.message : String(error))
    if (localDsh) app.exit(1)
  })

  app.on('before-quit', (event) => {
    diagnostic('main.before-quit', diagnosticError(new Error()))
    if (quitConfirmed) return
    event.preventDefault()
    void requestQuit().then((ok) => {
      if (ok) app.quit()
    })
  })

  app.on('window-all-closed', () => {
    diagnostic('main.window-all-closed')
    app.quit()
  })
}
