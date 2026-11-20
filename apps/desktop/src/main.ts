/** Electron main：单实例、最小 preload、IPC 转发；Host 在独立 utilityProcess 里。 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codingQueryAt, codingQueryResultAt, matchesCodingContext, parseHostParams, type SessionMode } from '@agent-desktop/desktop-protocol'
import { createElectronHostTransport } from './electron-host.js'
import { createHostClient, type HostClient } from './host-client.js'
import { startReplacementHost, waitForWorkspaceBoot } from './workspace-host.js'
import { restartHostWithLock } from './restart-host.js'
import { configureLocalDshSession, isLocalDshFrame, localDshEntry, localDshPartition, localDshScheme } from './local-dsh.js'
import { UserTerminals } from './user-terminals.js'
import { mcpSettingsFileFor, parseMcpServer, readMcpSettings, removeMcpServer, saveMcpServer } from './mcp-settings.js'
import { grantMcpTrust, mcpServerTrusted, revokeMcpTrust } from './mcp-trust.js'
import type { McpServerConfig } from '@agent-desktop/mcp-client'
import { deletePromptTemplate, installStarterPromptTemplates, listPromptTemplates, savePromptTemplate, type PromptTemplateScope } from './prompt-templates.js'
import { NativeOpen } from './native-open.js'
import { LocalWorkspaces, workspaceIdForPath } from './local-workspaces.js'
import { DEFAULT_NOTIFICATION_PREFERENCES, readPreferences, validatePreferencesPatch, writePreferences } from './preferences.js'
import { notificationStatus, parseNotificationEvent, shouldShowNotification, TEST_NOTIFICATION } from './notifications.js'
import { captionLabels, WINDOWS_APPEARANCE_CHANNEL, WINDOWS_MENU_CHANNEL, WINDOWS_TITLEBAR_HEIGHT } from './windows-layout.js'
import type { MenuItemConstructorOptions } from 'electron'
import type { BuildListResult, BuildSubmitResult, BuildSummaryView } from '@agent-desktop/desktop-protocol'
import { readSessionExport } from './session-export.js'
import { mutateSessionState, readSessionState, type SessionStateAction } from './session-state.js'
import { readCodingSessionCatalog } from '@agent-desktop/desktop-host/session-catalog'
import { bestHistoricalSessionId, lastSessionIdFor } from './session-start.js'
import { needsQuitConfirmation, quitPrompt } from './quit-guard.js'
import { createLifecycleDiagnostics, diagnosticError } from './lifecycle-diagnostics.js'
import { SettingsDocument } from './settings-document.js'
import { revertCodingChanges } from './change-revert.js'
import { queryCodingSessions, type CodingQueryWorkspace } from '@agent-desktop/desktop-host/coding-session-queries'
import { OperationHostLifecycle } from './operation-host-lifecycle.js'
import { createWindowsOperationJobControl, OperationJobRegistry } from './operation-job-registry.js'
import { ProjectWindowRegistry } from './project-window-registry.js'
import { mergePendingSources, projectIdForRoot, type PendingSource } from './pending-sources.js'
import { parseBuildSubmission, parseOperationListQuery, parseOperationQuery } from './build-submission.js'
import { readProjectConfig, readProjectDetails, saveProjectDetails, ProjectConfigRevisions, type ProjectConfig } from './project-config.js'
import { resolvePlatformProjectEntry } from './platform-project-entry.js'
import { allowsPlatformQuitAction, type PlatformQuitAction, type PlatformQuitView } from './platform-quit-review.js'
import { resolveBuildBinding } from './local-binding.js'
import { createBuildSnapshot, parseExternalRoots, parseMacros } from './build-snapshot.js'
import { buildRecordView, summarizeOperation } from './build-record-view.js'
import { resolveBuildFrameProject } from './build-frame.js'
import { resolveProjectSession, type ProjectSessionContext } from './session-binding.js'
import { planProjectCancellation, samePendingTurn } from './project-cancel.js'
import { checkOperationRelease, confirmJobRelease, releaseForApplicationExit, releaseForProjectClose } from './operation-release.js'
import { ShellLifecycle, type DiagnosticInput, type PendingAgentTurn, type PendingOperation, type PendingSnapshot, type ProjectCloseDecision, type ReleaseEvidence } from './shell-lifecycle.js'
import { renderHomeHtml, type HomeOperationView } from './home-view.js'
import { packagedKnowledgeEnvironment } from './knowledge-resources.js'
import { importKnowledgePackage, listKnowledgePackages, openKnowledgeBrowserStore, readKnowledgeDocument, readKnowledgeEvidence } from './knowledge-browser.js'

const require = createRequire(import.meta.url)
const electron = require('electron') as typeof import('electron')
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, safeStorage, utilityProcess } = electron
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
let workspaceRoot = resolve(process.env.MCU_WORKSPACE_ROOT?.trim() || process.cwd())
const hostEntry = e2e && process.env.MCU_HOST_ENTRY !== undefined
  ? process.env.MCU_HOST_ENTRY
  : require.resolve('@agent-desktop/desktop-host/process')
const operationHostEntry = require.resolve('@agent-desktop/operation-host/process')
/** 主进程持有构建 Job 的唯一实例：退出时需要它的活跃进程数作为释放证据。 */
const operationJobs = process.platform === 'win32' ? new OperationJobRegistry(createWindowsOperationJobControl()) : undefined
/** 操作 Host 的请求回执：id → 等待方。请求失败或超时都要让调用方看到 unknown。 */
const operationReplies = new Map<string, (message: unknown) => void>()
let operationSequence = 0
const operationHost = new OperationHostLifecycle({
  ...(operationJobs === undefined ? {} : { jobs: operationJobs }),
  spawn: () => {
    const child = utilityProcess.fork(operationHostEntry, [], {
      env: { ...process.env, MCU_OPERATION_DB_PATH: join(app.getPath('userData'), 'mcu', 'operations.sqlite') },
      serviceName: 'mcu-operation-host',
      stdio: 'pipe',
    })
    // stdout/stderr 必须持续消费：pipe 写满会阻塞子进程，Host 就再也处理不了请求。
    const relay = (chunk: Buffer): void => { process.stderr.write(`[operation-host] ${chunk.toString('utf8')}`) }
    child.stdout?.on('data', relay)
    child.stderr?.on('data', relay)
    return child
  },
  onExit: exitCode => diagnostic('operation-host.exit', { exitCode }),
  onJobError: error => diagnostic('operation-host.job-error', diagnosticError(error)),
  onMessage: message => {
    if (typeof message !== 'object' || message === null) return
    const frame = message as Record<string, unknown>
    // Host 在派发前重新核对当前会话与权限档：主进程按工程重新解析会话后回执。
    if (frame['type'] === 'build-authorization-request') {
      const requestId = frame['requestId']
      const requestedRoot = typeof frame['projectRoot'] === 'string' ? resolve(frame['projectRoot']) : ''
      if (typeof requestId !== 'string' || requestedRoot === '') return
      const known = [...projectWindows.knownProjectRoots(), ...projectRoots]
        .some(candidate => candidate.toLowerCase() === requestedRoot.toLowerCase())
      const session = known ? sessionContext(requestedRoot) : undefined
      operationHost.send({
        type: 'build-authorization',
        requestId,
        ...(session === undefined ? {} : { sessionId: session.sessionId, sessionTier: session.tier }),
      })
      return
    }
    const id = (message as { id?: unknown }).id
    if (typeof id !== 'string') return
    const reply = operationReplies.get(id)
    if (reply === undefined) return
    operationReplies.delete(id)
    reply(message)
  },
})

let client: HostClient
let initialCodingStart: Promise<void> | undefined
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
/** DSH 工作区登记；平台切换工程时也要登记目标根，避免首窗恢复旧工程会话。 */
let localWorkspaces: LocalWorkspaces | undefined
function workspaceRegistry(): LocalWorkspaces {
  return localWorkspaces ??= new LocalWorkspaces(join(app.getPath('userData'), 'workspaces.json'), workspaceRoot)
}
let quitConfirmed = false
let quitting: Promise<void> | undefined
let workspaceBusy = false
let platformSwitchInFlight = false
/** 工程窗与首页的登记表；窗口本身由 main 持有，登记表只做身份与去重。 */
const projectWindows = new ProjectWindowRegistry()
const windowsById = new Map<string, InstanceType<typeof BrowserWindow>>()
let homeWindow: InstanceType<typeof BrowserWindow> | undefined
/**
 * 已登记构建配置：键是 projectId，值是 Host 确认过的修订与摘要。
 * 页面提交只引用 `buildConfigId + revision`；这里没有可执行文件或参数入口。
 */
const registeredBuildConfigs = new Map<string, {
  config: ProjectConfig
  configRevision: number
  buildConfigId: string
  buildConfigRevision: number
  configDigest: string
}>()
/** 工程配置修订：按配置文件摘要递增，保存在应用 userData，不写共享配置。 */
const projectConfigRevisions = new ProjectConfigRevisions(
  () => {
    try {
      const file = join(app.getPath('userData'), 'mcu-project-config.json')
      return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as unknown : undefined
    } catch {
      return undefined
    }
  },
  value => {
    try {
      writeFileSync(join(app.getPath('userData'), 'mcu-project-config.json'), JSON.stringify(value, null, 2))
    } catch (error) {
      diagnostic('project.config-revision-write-failed', diagnosticError(error))
    }
  },
)/** 工程根持久化：重启后仍能把操作记录落回原工程。 */
const projectRoots = new Set<string>()
/** 退出流程开始后不再接收新的构建操作（同时管接收与派发闸口）。 */
let acceptingOperations = true
/** Playwright 门禁与冒烟仍按单窗旧行为跑：它们依赖「关窗即退出」，不在本切片改。 */
const shellWiring = !e2e && !smoke
/** 本地 DSH 默认在同一窗口显示平台首页。 */
let platformHome = false

const shell = new ShellLifecycle({
  windows: projectWindows,
  ensureHome: () => platformHome ? openPlatformWindow(workspaceRoot) : showHomeWindow(),
  confirmProjectWindowClose: input => confirmCloseProjectWindow(input),
  listProjectPending: projectRoot => collectPending({ projectRoot }),
  listAllPending: () => collectPending({ all: true }),
  stopProjectOperations: items => stopProjectOperations(items),
  stopOperations: items => stopForExit(items),
  projectReleaseEvidence: (root, items) => collectProjectReleaseEvidence(root, items),
  exitReleaseEvidence: () => collectExitReleaseEvidence(),
  confirmQuit: input => confirmExplicitQuit(input),
  reviewQuitRelease: snapshot => reviewPlatformQuitRelease(snapshot),
  closeWindow: windowId => {
    const target = windowsById.get(windowId)
    if (target !== undefined && !target.isDestroyed()) target.destroy()
  },
  focusWindow: windowId => focusWindowById(windowId),
  beginShutdown: () => {
    if (!acceptingOperations) return
    acceptingOperations = false
    diagnostic('shell.dispatch-closed')
  },
  endShutdown: () => {
    if (acceptingOperations) return
    acceptingOperations = true
    diagnostic('shell.dispatch-open')
  },
  showDiagnostic: input => showLifecycleDiagnostic(input),
  allowQuit: () => {
    quitConfirmed = true
    app.quit()
  },
  emit: event => {
    const detail = event.detail ?? {}
    diagnostic('shell.lifecycle', {
      reason: event.kind,
      ...(typeof detail['operationId'] === 'string' ? { operation: detail['operationId'] } : {}),
    })
  },
})

function focusWindowById(windowId: string): void {
  const target = windowsById.get(windowId)
  if (target === undefined || target.isDestroyed()) return
  if (target.isMinimized()) target.restore()
  target.focus()
}

/** IPC 只信任已登记窗口发来的帧；hostInstanceId 不是窗口或工程身份。 */
function registeredFrame(event: Electron.IpcMainInvokeEvent): Electron.WebContents | undefined {
  for (const candidate of windowsById.values()) {
    if (!candidate.isDestroyed() && candidate.webContents === event.sender) return event.sender
  }
  return undefined
}

function pushView(): void {
  const view = client.view()
  for (const candidate of windowsById.values()) {
    if (candidate.isDestroyed() || projectWindows.isHomeWindow(idOf(candidate))) continue
    candidate.webContents.send('desktop:view', view)
  }
}

function idOf(target: InstanceType<typeof BrowserWindow>): string {
  for (const [id, candidate] of windowsById) if (candidate === target) return id
  return ''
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

/** 平台窗沿用旧标题栏菜单，只保留应用与编辑；DSH 窗继续使用自己的自绘菜单。 */
function installPlatformWindowMenu(target: InstanceType<typeof BrowserWindow>): void {
  if (process.platform !== 'win32') return
  const labels = captionLabels(app.getLocale())
  target.setMenu(Menu.buildFromTemplate([
    {
      label: labels.application,
      submenu: [
        {
          label: labels.about,
          click: () => {
            void dialog.showMessageBox(target, {
              type: 'info',
              title: labels.about,
              message: 'McuStudio Harness',
              detail: `版本 ${app.getVersion()}`,
            })
          },
        },
        { type: 'separator' },
        { label: labels.exit, click: () => { app.quit() } },
      ],
    },
    {
      label: labels.edit,
      submenu: [
        { role: 'undo', label: labels.undo },
        { role: 'redo', label: labels.redo },
        { type: 'separator' },
        { role: 'cut', label: labels.cut },
        { role: 'copy', label: labels.copy },
        { role: 'paste', label: labels.paste },
        { role: 'delete', label: labels.delete },
        { type: 'separator' },
        { role: 'selectAll', label: labels.selectAll },
      ],
    },
  ]))
  target.setMenuBarVisibility(true)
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
  const packagedRg = app.isPackaged ? join(process.resourcesPath, 'rg.exe') : undefined
  // 打包后知识资源从安装目录读取；缺清单时不注入，知识调用按配置原因失败，普通 Coding 不受影响。
  const packagedKnowledge = app.isPackaged ? packagedKnowledgeEnvironment(process.resourcesPath, process.env) : { env: {} }
  if (app.isPackaged && process.env.MCU_KNOWLEDGE?.trim() === '1' && packagedKnowledge.problem !== undefined) {
    diagnostic('knowledge.resources-unavailable', { reason: packagedKnowledge.problem.slice(0, 300) })
  }
  const next = createHostClient({
    transport: createElectronHostTransport({
      entry: hostEntry,
      diagnostic,
      env: {
        ...process.env,
        ...packagedKnowledge.env,
        ...(packagedRg === undefined || !existsSync(packagedRg) ? {} : { MCU_RG_PATH: packagedRg }),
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

/** 重启 Host 必须重建客户端：createClient 会重新读取 uiEnvironment.agentDir。 */
function restartHostClient(): Promise<boolean> {
  if (!acceptingOperations) return Promise.resolve(false)
  return restartHostWithLock({
    owner: client,
    create: () => createClient(sessionMode),
    isBusy: () => workspaceBusy,
    setBusy: busy => { workspaceBusy = busy },
    current: () => client,
    workspace: () => workspaceRoot,
    activeTasks,
    adopt: next => { client = next },
    onView: pushView,
  })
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
  try {
    await operationHost.stop()
    await operationHost.stopRetainedJobs()
  } catch (error) {
    diagnostic('operation-host.stop-failed', diagnosticError(error))
    const options = {
      type: 'error' as const,
      title: '操作记录 Host 未能退出',
      message: '操作记录仍未确认关闭。应用保持打开，请检查后重试。',
      detail: '操作记录 Host 在限期内没有退出。请重试退出；若持续失败，结束残留的 McuStudio Harness 进程后再启动应用。',
    }
    if (window !== undefined && !window.isDestroyed()) await dialog.showMessageBox(window, options)
    else await dialog.showMessageBox(options)
    return false
  }
  quitConfirmed = true
  userTerminals.dispose()
  quitting = client.dispose()
  await quitting
  return true
}

function windowIdForSender(sender: Electron.WebContents): string | undefined {
  for (const [id, candidate] of windowsById) {
    if (!candidate.isDestroyed() && candidate.webContents === sender) return id
  }
  return undefined
}

/** 独立构建记录窗：窗口 → 工程归属；主框架之外一律不认。 */
const buildWindowProjects = new Map<string, string>()

function buildFrameProject(event: Electron.IpcMainInvokeEvent): string | undefined {
  const windowId = windowIdForSender(event.sender)
  if (windowId === undefined) return undefined
  const embedded = platformHome && platformWindow?.webContents === event.sender
  if (embedded && !isLocalDshFrame(event, registeredFrame(event))) return undefined
  const projectRoot = embedded ? projectWindows.projectRootForWindow(windowId) : buildWindowProjects.get(windowId)
  if (projectRoot === undefined) return undefined
  const frame = event.senderFrame
  if (frame === null || frame !== event.sender.mainFrame) return undefined
  return projectRoot
}

function isPlatformFrame(event: Electron.IpcMainInvokeEvent): boolean {
  return platformWindow !== undefined && !platformWindow.isDestroyed()
    && platformWindow.webContents === event.sender && buildFrameProject(event) !== undefined
}

/**
 * 构建请求的工程归属：DSH 工程窗或独立构建窗。
 * 两个入口都只给出工程根，参数仍然只来自 Host 已确认的配置快照。
 */
function buildProjectForSender(event: Electron.IpcMainInvokeEvent): string | undefined {
  const windowId = windowIdForSender(event.sender)
  if (windowId === undefined) return undefined
  const buildProject = buildFrameProject(event)
  const projectWindowProject = projectWindows.projectRootForWindow(windowId)
  return resolveBuildFrameProject({
    windowId,
    buildWindowFrame: buildProject !== undefined,
    ...(buildProject === undefined ? {} : { buildWindowProject: buildProject }),
    dshFrame: isLocalDshFrame(event, registeredFrame(event)),
    ...(projectWindowProject === undefined ? {} : { projectWindowProject }),
  })
}

/** 操作 Host 的请求/回执；失败或超时都抛错，由调用方标记为 unknown。 */
function operationRequest<T>(method: string, fields: Record<string, unknown> = {}, timeoutMs = 3000): Promise<T> {
  const id = `desktop-${(operationSequence += 1)}`
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      operationReplies.delete(id)
      reject(new Error(`operation host request timed out: ${method}`))
    }, timeoutMs)
    operationReplies.set(id, message => {
      clearTimeout(timer)
      const reply = message as { ok?: unknown; error?: unknown; result?: unknown; code?: unknown }
      if (reply.ok === true) resolve(reply.result as T)
      else reject(new Error(typeof reply.error === 'string'
        ? `${reply.error}${typeof reply.code === 'string' ? ` (${reply.code})` : ''}`
        : `operation host request failed: ${method}`))
    })
    if (!operationHost.send({ id, method, ...fields })) {
      clearTimeout(timer)
      operationReplies.delete(id)
      reject(new Error('operation host is not running'))
    }
  })
}
interface PendingOperationRecord {
  operationId: string
  projectId: string
  lifecycle: string
}

type PendingScope = { projectRoot: string } | { all: true }

async function collectBuildPending(scope: PendingScope): Promise<PendingSource> {
  const scoped = 'projectRoot' in scope
  const roots = scoped ? [scope.projectRoot] : [...new Set([...projectWindows.knownProjectRoots(), ...projectRoots])]
  const rootsByProject = new Map(roots.map(root => [projectIdForRoot(root), root]))
  try {
    const records = await operationRequest<PendingOperationRecord[]>('listPendingOperations',
      scoped ? { projectIds: [...rootsByProject.keys()] } : {}, 3000)
    return {
      known: true,
      items: records.map(record => ({
        operationId: record.operationId,
        projectRoot: rootsByProject.get(record.projectId) ?? workspaceRoot,
        phase: record.lifecycle,
        kind: 'build',
      })),
    }
  } catch (error) {
    diagnostic('shell.pending.builds-failed', diagnosticError(error))
    return { known: false, items: [] }
  }
}

function activeCodingTurn(owner: HostClient): PendingAgentTurn | undefined {
  const hostInstanceId = owner.instanceId
  const coding = owner.snapshot()?.coding
  if (hostInstanceId === undefined || coding?.activeTurnId === undefined) return undefined
  return { hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId, turnId: coding.activeTurnId }
}

async function collectCodingPending(scope: PendingScope): Promise<PendingSource> {
  const owner = client
  const root = workspaceRoot
  if ('projectRoot' in scope && projectIdForRoot(scope.projectRoot) !== projectIdForRoot(root)) return { known: true, items: [] }
  const hostInstanceId = owner.instanceId
  const turn = activeCodingTurn(owner)
  try {
    const tasks = await owner.activeTasks()
    if (client !== owner || owner.instanceId !== hostInstanceId || workspaceBusy) return { known: false, items: [] }
    const currentTurn = activeCodingTurn(owner)
    const stableTurn = turn !== undefined && samePendingTurn(turn, currentTurn) ? turn : undefined
    const items: PendingOperation[] = tasks.map(task => ({
      operationId: `agent:${task.runId}`, projectRoot: root, phase: task.state, kind: 'agent',
      ...(stableTurn?.sessionId === task.sessionId ? { turn: stableTurn } : {}),
    }))
    for (const approval of owner.snapshot()?.pending ?? []) {
      items.push({ operationId: `approval:${approval.id}`, projectRoot: root, phase: 'awaiting_approval', kind: 'approval' })
    }
    // 轮次正好在 RPC 期间变更时，不能把新轮次挂到旧清单里。
    const known = turn === undefined ? currentTurn === undefined : stableTurn !== undefined
    return { known, items }
  } catch (error) {
    diagnostic('shell.pending.agent-failed', diagnosticError(error))
    return { known: client === owner && !workspaceBusy && owner.instanceId === undefined && !owner.connected, items: [] }
  }
}

async function collectPending(scope: PendingScope): Promise<PendingSnapshot> {
  return mergePendingSources(await Promise.all([collectBuildPending(scope), collectCodingPending(scope)]))
}

/**
 * 读取工程配置并登记到操作 Host。只返回成功或具体原因：页面按原因显示，
 * 不把“配置缺失 / 工具缺失 / Host 不可用”合并成一句“不可用”。
 */
async function ensureBuildConfig(projectRoot: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const projectId = projectIdForRoot(projectRoot)
  const read = readProjectConfig(projectRoot)
  if (!read.ok) {
    registeredBuildConfigs.delete(projectId)
    diagnostic('build.config-unavailable', { reason: read.code })
    return { ok: false, error: read.error }
  }
  const selected = read.config.buildConfigs.find(config => config.id === read.config.defaultBuildConfigId)
    ?? read.config.buildConfigs[0]
  if (selected === undefined) return { ok: false, error: 'project declares no build config' }
  const binding = resolveBuildBinding({ projectRoot, config: selected })
  if (!binding.ok) {
    registeredBuildConfigs.delete(projectId)
    diagnostic('build.binding-unavailable', { reason: binding.code })
    return { ok: false, error: binding.error }
  }
  const request = createBuildSnapshot({
    projectId,
    projectRoot,
    config: selected,
    binding: binding.binding,
    projectConfigRevision: projectConfigRevisions.revisionFor(projectId, read.config.fileDigest),
    options: {
      externalRoots: parseExternalRoots(process.env['MCU_BUILD_EXTERNAL_ROOTS']),
      macros: parseMacros(process.env['MCU_BUILD_MACROS']),
    },
  })
  try {
    const confirmed = await operationRequest<{ revision: number; configDigest: string }>('registerBuildConfig', {
      snapshot: request.snapshot,
      envValues: request.envValues,
    }, 5_000)
    registeredBuildConfigs.set(projectId, {
      config: read.config,
      configRevision: request.snapshot.projectConfigRevision,
      buildConfigId: selected.id,
      buildConfigRevision: confirmed.revision,
      configDigest: confirmed.configDigest,
    })
    return { ok: true }
  } catch (error) {
    registeredBuildConfigs.delete(projectId)
    diagnostic('build.config-register-failed', diagnosticError(error))
    const message = error instanceof Error ? error.message : 'build config registration failed'
    const hint = message.includes('different digest')
      ? '；工程配置内容已变化，请递增 mcustudio.json 中该构建配置的 revision 后重试'
      : ''
    return { ok: false, error: message + hint }
  }
}

/** 会话权限档决定构建是否允许；未知档按只读处理，避免默认放行。 */
function sessionContext(projectRoot: string): ProjectSessionContext | undefined {
  const coding = client.snapshot()?.coding
  return resolveProjectSession({
    projectRoot,
    activeWorkspaceRoot: coding?.workspaceRoot,
    sessionId: coding?.sessionId,
    permissionMode: coding?.permissionMode,
  })
}

/** 记住工程根，重启后仍能把操作记录归回原工程。 */
function rememberProjectRoot(projectRoot: string): void {
  const resolvedRoot = resolve(projectRoot)
  if ([...projectRoots].some(candidate => candidate.toLowerCase() === resolvedRoot.toLowerCase())) return
  projectRoots.add(resolvedRoot)
  try {
    writeFileSync(join(app.getPath('userData'), 'mcu-project-roots.json'), JSON.stringify([...projectRoots], null, 2))
  } catch (error) {
    diagnostic('project.roots-write-failed', diagnosticError(error))
  }
}

function loadProjectRoots(): void {
  try {
    const file = join(app.getPath('userData'), 'mcu-project-roots.json')
    if (!existsSync(file)) return
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (!Array.isArray(parsed)) return
    for (const entry of parsed) if (typeof entry === 'string' && entry.trim() !== '') projectRoots.add(resolve(entry))
  } catch (error) {
    diagnostic('project.roots-read-failed', diagnosticError(error))
  }
}

/**
 * 停止或取消一个构建项。等待/待确认走取消，运行中走停止；
 * `result_unknown` 没有可停止的执行链，只能通过「重新核对」解除占用。
 */
async function stopBuildOperation(item: PendingOperation): Promise<void> {
  if (item.phase === 'result_unknown') return
  const method = item.phase === 'waiting' || item.phase === 'awaiting_confirmation' ? 'cancelWaiting' : 'stopRunning'
  await operationRequest(method, { operationId: item.operationId }, 5_000)
}

/**
 * 只停止该工程确认过的项：先核对归属与会话/轮次，验证通过后才动构建或 Agent。
 * 任何一项无法核实就整体拒绝，同工程的构建保持运行。
 */
async function stopProjectOperations(items: readonly PendingOperation[]): Promise<void> {
  const owner = client
  const plan = planProjectCancellation(items, { workspaceRoot, turn: activeCodingTurn(owner) })
  if (!plan.ok) {
    diagnostic('shell.close.cancel-rejected', { reason: plan.reason, operation: plan.operationId })
    throw new Error(plan.error)
  }
  // Coding Host 再核对确认时的轮次。校验失败时还未停止任何构建。
  if (plan.turn !== undefined) {
    const { turnId, ...context } = plan.turn
    await owner.call('codingAction', { kind: 'abort', context, turnId })
  }
  for (const item of plan.builds) {
    await stopBuildOperation(item)
  }
}

async function stopForExit(items: readonly PendingOperation[]): Promise<void> {
  try {
    if (workspaceBusy) throw new Error('工作区正在切换，请完成后重试退出')
    for (const item of items) {
      if (item.kind === 'build') await stopBuildOperation(item)
    }
  } catch (error) {
    if (platformQuitOwner !== undefined) sendPlatformQuitView(platformQuitOwner, null)
    platformQuitOwner = undefined
    throw error
  }
}

function collectProjectReleaseEvidence(projectRoot: string, items: readonly PendingOperation[]): Promise<ReleaseEvidence> {
  return releaseForProjectClose(projectRoot, items, {
    readProjectPending: root => collectPending({ projectRoot: root }),
    retainedJobs: () => operationJobs?.listOperationIds() ?? [],
  })
}

function collectExitReleaseEvidence(): Promise<ReleaseEvidence> {
  return releaseForApplicationExit({
    readPending: () => collectBuildPending({ all: true }),
    retainedJobs: () => operationJobs?.listOperationIds() ?? [],
    operationsRunning: () => operationHost.running,
    shutdownCoding: () => client.shutdownForExit(),
    shutdownOperations: async () => {
      await operationHost.stop()
      userTerminals.dispose()
    },
  })
}

function toOperationView(item: PendingOperation): HomeOperationView {
  return { operationId: item.operationId, shortId: `#${item.operationId.replace(/^op-/u, '').slice(0, 8)}`, phase: item.phase }
}

/** 最近构建：每工程取最近若干条，结论与 HEX 可用性只来自记录。 */
async function collectRecentOperations(): Promise<{ known: boolean; records: BuildSummaryView[] }> {
  const roots = [...new Set([...projectWindows.knownProjectRoots(), ...projectRoots])].slice(0, 8)
  const records: BuildSummaryView[] = []
  try {
    for (const root of roots) {
      const projectId = projectIdForRoot(root)
      const listed = await operationRequest<{ operations: Array<{ operationId: string }> }>('listOperations', {
        projectId,
        limit: 5,
      }, 3_000)
      for (const entry of listed.operations) {
        const read = await operationRequest<Parameters<typeof buildRecordView>[0]>('getOperation', {
          projectId, operationId: entry.operationId, limit: 1,
        }, 3_000)
        records.push(summarizeOperation(read))
      }
    }
    return { known: true, records }
  } catch (error) {
    diagnostic('shell.recent.builds-failed', diagnosticError(error))
    return { known: false, records }
  }
}

function homeWindowModel(
  pending: PendingSnapshot,
  recent: { known: boolean; records: BuildSummaryView[] },
): {
  generatedAt: string
  recentKnown: boolean
  projects: { root: string; operations: HomeOperationView[]; recent: BuildSummaryView[] }[]
} {
  const known = projectWindows.knownProjects()
  const projects = known.length === 0
    ? [{ root: workspaceRoot, operations: pending.items.map(toOperationView), recent: recent.records }]
    : known.map(project => ({
      root: project.root,
      operations: pending.items.filter(item => item.projectRoot === project.root).map(toOperationView),
      recent: recent.records.filter(record => record.projectId === projectIdForRoot(project.root)),
    }))
  return {
    generatedAt: new Date().toISOString(),
    recentKnown: recent.known,
    projects: projects.map(project => ({
      root: project.root,
      operations: project.operations,
      recent: project.recent.slice(0, 5),
    })),
  }
}


function describePending(item: PendingOperation): string {
  const label = item.kind === 'agent' ? 'Agent 轮次' : item.kind === 'approval' ? '待确认动作' : '构建'
  return `${label} ${item.operationId} · ${item.phase}`
}

/**
 * 关闭最后一个工程窗前确认：
 * - 只有普通构建：可以「关闭窗口，构建继续」；
 * - 有 Agent 轮次或待确认动作：只能「返回处理 / 等待结束 / 取消并停止」；
 * - 清单未知：默认保留窗口，允许用户显式选择仍然关闭。
 */
async function confirmCloseProjectWindow(input: { projectRoot: string; pending: PendingSnapshot }): Promise<ProjectCloseDecision> {
  const detail = input.pending.items.map(describePending)
  if (!input.pending.known) detail.push('无法确认未完成清单，关闭后可能丢失核对入口')
  const message = input.pending.known
    ? input.pending.items.length > 0 ? `工程有 ${input.pending.items.length} 项未完成操作。` : '工程仍有未确认的操作。'
    : '无法确认工程是否还有未完成操作。'
  const title = input.pending.known ? '工程仍有未完成操作' : '无法确认未完成操作'
  const owner = window !== undefined && !window.isDestroyed() ? window : undefined
  const agentLike = input.pending.items.some(item => item.kind === 'agent' || item.kind === 'approval')
  if (agentLike) {
    const options = {
      type: 'warning' as const,
      buttons: ['返回处理', '等待结束', '取消并停止'],
      defaultId: 0,
      cancelId: 0,
      title,
      message,
      detail: [...detail, '关闭窗口不会取消 Agent 轮次或待确认动作。'].join('\n'),
    }
    const choice = owner === undefined ? dialog.showMessageBoxSync(options) : dialog.showMessageBoxSync(owner, options)
    diagnostic('window.close.confirm', { accepted: choice === 2 })
    return choice === 2 ? 'stop' : 'keep'
  }
  const options = {
    type: 'warning' as const,
    buttons: input.pending.known ? ['保留窗口', '关闭窗口，构建继续'] : ['保留窗口', '仍然关闭（不停止）'],
    defaultId: 0,
    cancelId: 0,
    title,
    message: input.pending.known ? '关闭窗口不会停止这些操作，构建会继续。' : '关闭后无法核对未完成的操作。',
    detail: detail.join('\n'),
  }
  const choice = owner === undefined ? dialog.showMessageBoxSync(options) : dialog.showMessageBoxSync(owner, options)
  diagnostic('window.close.confirm', { accepted: choice === 1 })
  return choice === 1 ? 'close' : 'keep'
}

/** 显式退出确认：返回等待不停止任何东西。 */
async function confirmExplicitQuit(input: { known: boolean; items: readonly PendingOperation[] }): Promise<'return' | 'stop'> {
  if (localDsh && (platformHome || platformWindow !== undefined) && await openPlatformWindow()) {
    const target = platformWindow
    if (target !== undefined) {
      const action = await askPlatformQuit(target, 'confirm', input)
      return action === 'stop' ? 'stop' : 'return'
    }
  }
  const detail = input.items.map(item => `${item.projectRoot} · ${describePending(item)}`)
  if (!input.known) detail.push('无法确认操作 Host 或 Agent 状态，未完成清单可能不完整')
  const options = {
    type: 'warning' as const,
    buttons: ['返回等待', '停止操作后退出'],
    defaultId: 0,
    cancelId: 0,
    title: input.known ? '仍有未完成操作' : '无法确认未完成操作',
    message: input.items.length > 0 ? `有 ${input.items.length} 项操作尚未结束。` : '无法确认操作清单是否为空。',
    detail: detail.join('\n'),
  }
  const owner = window !== undefined && !window.isDestroyed() ? window : undefined
  const choice = owner === undefined ? dialog.showMessageBoxSync(options) : dialog.showMessageBoxSync(owner, options)
  diagnostic('quit.confirm.list', { accepted: choice === 1 })
  return choice === 1 ? 'stop' : 'return'
}

async function showLifecycleDiagnostic(input: DiagnosticInput): Promise<void> {
  diagnostic('shell.diagnostic', { reason: input.title })
  const options = {
    type: 'error' as const,
    title: input.title,
    message: input.message,
    ...(input.detail === undefined ? {} : { detail: input.detail }),
  }
  const owner = window !== undefined && !window.isDestroyed() ? window : undefined
  if (owner === undefined) await dialog.showMessageBox(options)
  else await dialog.showMessageBox(owner, options)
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

function createWindow(options: { fromPlatform?: boolean; studioDesktop?: boolean } = {}): InstanceType<typeof BrowserWindow> {
  // 同一工程只保留一个窗口；重复打开只聚焦原窗口，不再新建。
  const existingId = shellWiring ? projectWindows.windowForProject(workspaceRoot) : undefined
  if (existingId !== undefined) {
    const existing = windowsById.get(existingId)
    if (existing !== undefined && !existing.isDestroyed()) {
      focusWindowById(existingId)
      return existing
    }
  }
  const windowId = randomUUID()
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
      preload: join(here, 'preload.bundle.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      ...(localDsh ? { session: electron.session.fromPartition(localDshPartition),
        additionalArguments: [
          '--local-dsh-host',
          ...(options.fromPlatform === true || options.studioDesktop === true ? ['--dsh-platform-session'] : []),
          ...(options.studioDesktop === true ? ['--mcu-studio-shell'] : []),
        ] } : {}),
    },
  })

  windowsById.set(windowId, created)
  if (shellWiring) {
    shell.openProjectWindow(workspaceRoot, windowId)
    rememberProjectRoot(workspaceRoot)
    // 登记是异步的：页面在登记完成前看不到该修订，提交时还会再确认一次。
    void ensureBuildConfig(workspaceRoot)
  }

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
    if (created.isDestroyed()) return
    void dialog.showMessageBox(created, {
      type: 'error',
      title: '桌面桥接加载失败',
      message: 'McuStudio Harness 无法初始化安全桌面桥接，应用将关闭。',
      detail: `Preload: ${preloadPath}\n${error.message}`,
      buttons: ['关闭'],
      noLink: true,
    }).finally(() => {
      if (!created.isDestroyed()) created.destroy()
      app.quit()
    })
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
    if (!shellWiring) {
      void requestQuit().then((ok) => {
        if (ok && !created.isDestroyed()) created.destroy()
      })
      return
    }
    // 工程窗关闭只移除窗口映射与订阅；Host、构建和操作记录都不动。
    void shell.closeProjectWindow(windowId, projectWindows.projectRootForWindow(windowId) ?? workspaceRoot).then((outcome) => {
      if (outcome === 'closed' && !created.isDestroyed()) created.destroy()
    })
  })
  created.on('closed', () => {
    diagnostic('window.closed')
    windowsById.delete(windowId)
    projectWindows.detach(windowId)
    if (window === created) window = undefined
    if (platformWindow === created) {
      platformWindow = undefined
      platformProjectRoot = undefined
    }
  })

  if (localDsh) void created.loadURL(localDshEntry)
  else void created.loadFile(join(here, '..', 'renderer-dist', 'index.html'))
  return created
}
/** 独立构建记录窗：同一时刻只保留一个，切换工程时重建归属。 */
let buildWindow: InstanceType<typeof BrowserWindow> | undefined
let buildWindowProjectRoot: string | undefined

async function openBuildWindow(projectRoot: string, operationId?: string): Promise<boolean> {
  try {
    assertWorkspaceIdle()
    if (buildWindow !== undefined && !buildWindow.isDestroyed()) {
      const windowId = idOf(buildWindow)
      if (windowId !== '') buildWindowProjects.set(windowId, projectRoot)
      const changed = buildWindowProjectRoot !== undefined && buildWindowProjectRoot.toLowerCase() !== projectRoot.toLowerCase()
      buildWindowProjectRoot = projectRoot
      if (changed || operationId !== undefined) {
        // 指定记录或工程变化时重载页面；构建记录仍来自同一操作库。
        await buildWindow.loadFile(join(here, '..', 'renderer-dist', 'index.html'), {
          hash: 'build', ...(operationId === undefined ? {} : { query: { operationId } }),
        })
      }
      buildWindow.show()
      buildWindow.focus()
      return true
    }
    const created = new BrowserWindow({
      width: 960,
      height: 720,
      minWidth: 720,
      minHeight: 480,
      show: false,
      backgroundColor: '#f6f7f9',
      title: '构建记录 · McuStudio Harness',
      webPreferences: {
        preload: join(here, 'preload.bundle.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
      },
    })
    const windowId = randomUUID()
    windowsById.set(windowId, created)
    buildWindowProjects.set(windowId, projectRoot)
    buildWindowProjectRoot = projectRoot
    buildWindow = created
    installPlatformWindowMenu(created)
    created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    created.webContents.on('will-navigate', event => event.preventDefault())
    created.webContents.on('did-fail-load', (_event, code, description) => {
      diagnostic('build.window-load-failed', { exitCode: code, reason: description.slice(0, 120) })
    })
    created.on('closed', () => {
      windowsById.delete(windowId)
      buildWindowProjects.delete(windowId)
      if (buildWindow === created) {
        buildWindow = undefined
        buildWindowProjectRoot = undefined
      }
    })
    created.once('ready-to-show', () => { if (!created.isDestroyed()) created.show() })
    await created.loadFile(join(here, '..', 'renderer-dist', 'index.html'), {
      hash: 'build', ...(operationId === undefined ? {} : { query: { operationId } }),
    })
    return true
  } catch (error) {
    diagnostic('build.window-create-failed', diagnosticError(error))
    return false
  }
}

/** 独立工程概览窗：同一时刻只保留一个，切换工程时重建归属。 */
let overviewWindow: InstanceType<typeof BrowserWindow> | undefined
let overviewWindowProjectRoot: string | undefined

async function openOverviewWindow(projectRoot: string): Promise<boolean> {
  try {
    assertWorkspaceIdle()
    if (overviewWindow !== undefined && !overviewWindow.isDestroyed()) {
      const windowId = idOf(overviewWindow)
      if (windowId !== '') buildWindowProjects.set(windowId, projectRoot)
      const changed = overviewWindowProjectRoot !== undefined && overviewWindowProjectRoot.toLowerCase() !== projectRoot.toLowerCase()
      overviewWindowProjectRoot = projectRoot
      if (changed) {
        await overviewWindow.loadFile(join(here, '..', 'renderer-dist', 'index.html'), { hash: 'overview' })
      }
      overviewWindow.show()
      overviewWindow.focus()
      return true
    }
    const created = new BrowserWindow({
      width: 1000,
      height: 760,
      minWidth: 760,
      minHeight: 520,
      show: false,
      backgroundColor: '#f6f7f9',
      title: '工程概览 · McuStudio Harness',
      webPreferences: {
        preload: join(here, 'preload.bundle.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
      },
    })
    const windowId = randomUUID()
    windowsById.set(windowId, created)
    // 与构建窗共用“窗口 → 工程”登记：概览页只读配置与记录，仍由主进程校验归属。
    buildWindowProjects.set(windowId, projectRoot)
    overviewWindowProjectRoot = projectRoot
    overviewWindow = created
    installPlatformWindowMenu(created)
    created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    created.webContents.on('will-navigate', event => event.preventDefault())
    created.on('closed', () => {
      windowsById.delete(windowId)
      buildWindowProjects.delete(windowId)
      if (overviewWindow === created) {
        overviewWindow = undefined
        overviewWindowProjectRoot = undefined
      }
    })
    created.once('ready-to-show', () => { if (!created.isDestroyed()) created.show() })
    await created.loadFile(join(here, '..', 'renderer-dist', 'index.html'), { hash: 'overview' })
    return true
  } catch (error) {
    diagnostic('overview.window-create-failed', diagnosticError(error))
    return false
  }
}

/** 独立平台主页：列出已登记工程；与通用 Coding 首页并存。 */
let platformWindow: InstanceType<typeof BrowserWindow> | undefined
let platformProjectRoot: string | undefined
const platformOpenedFiles = new Map<string, string>()
let platformQuitPrompt: {
  readonly owner: InstanceType<typeof BrowserWindow>
  readonly view: PlatformQuitView
  decide(action: PlatformQuitAction): void
} | undefined
let platformQuitOwner: InstanceType<typeof BrowserWindow> | undefined
let platformQuitView: PlatformQuitView | null = null

function sendPlatformQuitView(target: InstanceType<typeof BrowserWindow>, view: PlatformQuitView | null): void {
  platformQuitView = view
  if (!target.isDestroyed()) target.webContents.send('desktop:platform-quit-view', view)
}

function askPlatformQuit(
  owner: InstanceType<typeof BrowserWindow>,
  phase: PlatformQuitView['phase'],
  snapshot: PendingSnapshot,
  detail?: string,
): Promise<PlatformQuitAction> {
  if (owner.isDestroyed()) return Promise.resolve('return')
  return new Promise(resolveAction => {
    const view: PlatformQuitView = {
      id: randomUUID(),
      phase,
      snapshot: {
        known: snapshot.known,
        items: snapshot.items.map(({ operationId, projectRoot, phase: status, kind }) => ({
          operationId, projectRoot, phase: status, ...(kind === undefined ? {} : { kind }),
        })),
      },
      ...(detail === undefined ? {} : { detail }),
    }
    const cancel = (): void => decide('return')
    function decide(action: PlatformQuitAction): void {
      owner.removeListener('closed', cancel)
      platformQuitPrompt = undefined
      if (action === 'stop' || action === 'recheck') {
        platformQuitOwner = owner
        sendPlatformQuitView(owner, { ...view, phase: 'checking' })
      } else {
        platformQuitOwner = undefined
        sendPlatformQuitView(owner, null)
      }
      resolveAction(action)
    }
    platformQuitPrompt = { owner, view, decide }
    owner.once('closed', cancel)
    sendPlatformQuitView(owner, view)
  })
}

async function reviewPlatformQuitRelease(initial: PendingSnapshot): Promise<boolean> {
  const owner = platformQuitOwner
  if (owner === undefined) return true
  try {
    const attempts = new Map(initial.items.map(item => [item.operationId, item]))
    let errors: string[] = []
    while (!owner.isDestroyed()) {
      const evidence = await checkOperationRelease({
        readPending: () => collectBuildPending({ all: true }),
        retainedJobs: () => operationJobs?.listOperationIds() ?? [],
      })
      const pending = await collectBuildPending({ all: true })
      for (const item of pending.items) attempts.set(item.operationId, item)
      const ready = evidence.known && pending.known && evidence.unresolved.length === 0 && pending.items.length === 0
      const snapshot = { known: evidence.known && pending.known, items: [...attempts.values()] }
      const detail = [
        !snapshot.known ? '无法核对最新的操作状态。' : undefined,
        evidence.unresolved.length === 0 ? undefined : `待核对：${evidence.unresolved.join('、')}`,
        ...errors,
      ].filter((line): line is string => line !== undefined).join('\n')
      const action = await askPlatformQuit(owner, ready ? 'ready' : 'blocked', snapshot, detail)
      if (action !== 'recheck') return action === 'continue'
      errors = []
      for (const item of pending.items) {
        if (item.phase !== 'result_unknown') continue
        try {
          await recheckBuildRelease(item.projectRoot, item.operationId)
        } catch (error) {
          errors.push(`${item.operationId}：${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
    return false
  } finally {
    platformQuitOwner = undefined
    sendPlatformQuitView(owner, null)
  }
}

async function recheckBuildRelease(projectRoot: string, operationId: string, stillOwned = (): boolean => true) {
  const projectId = projectIdForRoot(projectRoot)
  const record = await operationRequest<{
    operation?: { projectId?: unknown; lifecycle?: unknown }
    occupancy?: { state?: unknown; evidence?: unknown }
  }>('getOperation', { projectId, operationId, limit: 1 }, 5000)
  if (record.operation?.projectId !== projectId || !stillOwned()) throw new Error('Operation belongs to another project')
  if (record.operation.lifecycle !== 'result_unknown') throw new Error('Only operations with unknown results can be rechecked')
  if (record.occupancy?.state === 'released') {
    return { released: true, evidence: typeof record.occupancy.evidence === 'string' ? record.occupancy.evidence : 'already-released' }
  }
  const evidence = await confirmJobRelease(operationJobs, operationId, async releaseEvidence => {
    await operationRequest('confirmResourcesReleased', { operationId, evidence: releaseEvidence }, 5000)
  })
  diagnostic('operation.release-confirmed', { operation: operationId })
  return { released: true, evidence }
}

/** 切换工程期间关闭会创建新窗口/新构建的入口，避免旧根登记后 client 已被替换。 */
function switchingWorkspace(): boolean {
  return platformSwitchInFlight || workspaceBusy
}

function assertWorkspaceIdle(): void {
  if (switchingWorkspace()) throw new Error('工作区正在切换，请稍后重试')
}

/** 从平台页打开当前工程的通用 Coding 窗口；同一工程只保留一个窗口。 */
async function openProjectSession(projectRoot: string): Promise<boolean> {
  assertWorkspaceIdle()
  if (projectRoot.toLowerCase() !== workspaceRoot.toLowerCase()) return false
  if (window !== undefined && !window.isDestroyed()) {
    focusWindowById(idOf(window))
    return true
  }
  window = createWindow({ fromPlatform: true })
  return true
}

/** 平台切换与 DSH 切换共用：有未完成构建/确认时不能替换活动 Host。 */
async function assertNoPendingBuildSwitch(projectRoot: string): Promise<void> {
  if ((client.snapshot()?.pending?.length ?? 0) > 0) {
    throw new Error('当前会话仍有待处理确认，不能切换工程')
  }
  const builds = await collectBuildPending({ projectRoot })
  if (!builds.known) throw new Error('无法核对当前工程的构建状态，不能切换工程')
  if (builds.items.length > 0) throw new Error('当前工程仍有未完成的构建，请先处理后再切换')
}

/** DSH 切换工作区后，把平台窗同步到同一当前工程，不抢焦点。 */
async function syncPlatformProject(projectRoot: string): Promise<void> {
  if (platformWindow === undefined || platformWindow.isDestroyed()) return
  const windowId = idOf(platformWindow)
  if (windowId !== '') buildWindowProjects.set(windowId, projectRoot)
  const changed = platformProjectRoot === undefined || platformProjectRoot.toLowerCase() !== projectRoot.toLowerCase()
  platformProjectRoot = projectRoot
  if (changed) {
    platformWindow.webContents.send('desktop:platform-project-changed')
  }
}

/**
 * 平台页切换当前工程：没有工程窗时替换活动 Coding client，让后续会话和
 * 构建归属新工程；已有工程窗或待处置构建时拒绝，避免旧窗继续使用被替换的 client。
 */
async function switchPlatformProject(projectRoot: string): Promise<boolean> {
  const target = resolve(projectRoot)
  if (!acceptingOperations || quitConfirmed) throw new Error('应用正在退出，不能切换工程')
  if (platformSwitchInFlight || workspaceBusy) throw new Error('工作区正在切换，请稍后重试')
  if (target.toLowerCase() === workspaceRoot.toLowerCase()) return openPlatformWindow(target)
  const embeddedId = platformHome && platformWindow !== undefined ? idOf(platformWindow) : ''
  if (projectWindows.projectWindowIds().some(id => id !== embeddedId)) {
    throw new Error('请先关闭当前开发会话窗口，再切换平台工程')
  }
  if (buildWindow !== undefined && !buildWindow.isDestroyed()) {
    throw new Error('请先关闭构建记录窗口，再切换平台工程')
  }
  // 先同步占住切换闸口，activeTasks/构建查询期间不能被第二次点击穿透。
  platformSwitchInFlight = true
  workspaceBusy = true
  try {
    await initialCodingStart
    if (client.connected) await waitForWorkspaceBoot(client)
    const { tasks, known } = await activeTasks()
    if (!acceptingOperations) throw new Error('应用正在退出，不能切换工程')
    if (!known) throw new Error('暂时无法核对当前会话的活动任务，请稍后重试')
    if (tasks.length > 0) throw new Error('停止当前活动任务后才能切换平台工程')
    await assertNoPendingBuildSwitch(workspaceRoot)
    if (!acceptingOperations) throw new Error('应用正在退出，不能切换工程')
    const replacement = await startReplacementHost(client, createClient('coding', target))
    workspaceRoot = target
    client = replacement
    if (embeddedId !== '') shell.moveWindowToProject(embeddedId, target)
    rememberProjectRoot(target)
    try {
      workspaceRegistry().registerActive(target)
    } catch (error) {
      diagnostic('platform.workspace-register-failed', diagnosticError(error))
    }
    const opened = await openPlatformWindow(target)
    pushView()
    return opened
  } finally {
    platformSwitchInFlight = false
    workspaceBusy = false
  }
}

async function openPlatformWindow(projectRoot = workspaceRoot): Promise<boolean> {
  try {
    if (platformHome && (platformWindow === undefined || platformWindow.isDestroyed())) {
      platformProjectRoot = projectRoot
      window = platformWindow = createWindow({ studioDesktop: true })
      return true
    }
    if (platformWindow !== undefined && !platformWindow.isDestroyed()) {
      await syncPlatformProject(projectRoot)
      if (platformHome) platformWindow.webContents.send('desktop:platform-show')
      platformWindow.show()
      platformWindow.focus()
      return true
    }
    const created = new BrowserWindow({
      width: 1360,
      height: 860,
      minWidth: 760,
      minHeight: 560,
      show: false,
      backgroundColor: '#f5f6f7',
      title: 'MCU Studio',
      webPreferences: {
        preload: join(here, 'preload.bundle.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
      },
    })
    const windowId = randomUUID()
    windowsById.set(windowId, created)
    // 平台页只读该工程的登记配置与记录；概览/详情请求仍由主进程校验归属。
    buildWindowProjects.set(windowId, projectRoot)
    platformProjectRoot = projectRoot
    platformWindow = created
    installPlatformWindowMenu(created)
    created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    created.webContents.on('will-navigate', event => event.preventDefault())
    created.on('closed', () => {
      windowsById.delete(windowId)
      buildWindowProjects.delete(windowId)
      if (platformWindow === created) {
        platformWindow = undefined
        platformProjectRoot = undefined
      }
    })
    created.once('ready-to-show', () => { if (!created.isDestroyed()) created.show() })
    await created.loadFile(join(here, '..', 'renderer-dist', 'index.html'), { hash: 'platform' })
    return true
  } catch (error) {
    diagnostic('platform.window-create-failed', diagnosticError(error))
    return false
  }
}

/** 打开或聚焦唯一首页；返回 false 表示打不开，调用方必须保留现场。 */
async function showHomeWindow(): Promise<boolean> {
  try {
    const pending = await collectPending({ all: true })
    const recent = await collectRecentOperations()
    const url = `data:text/html;charset=utf-8,${encodeURIComponent(renderHomeHtml(homeWindowModel(pending, recent)))}`
    if (homeWindow !== undefined && !homeWindow.isDestroyed()) {
      projectWindows.openHome(idOf(homeWindow))
      await homeWindow.loadURL(url)
      homeWindow.show()
      homeWindow.focus()
      return true
    }
    const created = new BrowserWindow({
      width: 960,
      height: 680,
      minWidth: 720,
      minHeight: 480,
      show: false,
      backgroundColor: '#f6f7f9',
      title: '任务主页 · McuStudio Harness',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    })
    const windowId = randomUUID()
    windowsById.set(windowId, created)
    projectWindows.openHome(windowId)
    created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    created.on('close', (event) => {
      if (quitConfirmed) return
      event.preventDefault()
      void shell.closeHomeWindow(windowId).then(outcome => {
        if (outcome === 'closed' && !created.isDestroyed()) created.destroy()
      })
    })
    created.on('closed', () => {
      diagnostic('home.closed')
      windowsById.delete(windowId)
      projectWindows.detach(windowId)
      if (homeWindow === created) homeWindow = undefined
    })
    created.once('ready-to-show', () => { if (!created.isDestroyed()) created.show() })
    await created.loadURL(url)
    homeWindow = created
    return true
  } catch (error) {
    diagnostic('home.create-failed', diagnosticError(error))
    return false
  }
}


const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  diagnostic('main.lock-denied')
  app.quit()
} else {
  app.on('second-instance', () => {
    if (shellWiring) {
      const projectWindow = projectWindows.windowForProject(workspaceRoot)
      const home = projectWindows.homeWindowId()
      const anyProject = projectWindows.projectWindowIds()[0]
      const platform = platformWindow !== undefined && !platformWindow.isDestroyed() ? idOf(platformWindow) : undefined
      const target = platform ?? projectWindow ?? home ?? anyProject
      if (target !== undefined) focusWindowById(target)
      return
    }
    if (window === undefined) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })

  client = createClient(sessionMode)

  ipcMain.handle('desktop:get-view', (event) => {
    if (localDsh && !isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
    return client.view()
  })

  if (localDsh) {
    let configuringModel = false
    ipcMain.handle('desktop:dsh-terminal', (event, payload: unknown) => {
      if (workspaceBusy || !isLocalDshFrame(event, registeredFrame(event))) throw new Error('Inactive terminal frame')
      const coding = client.snapshot()?.coding
      if (coding === undefined || typeof payload !== 'object' || payload === null
        || (payload as Record<string, unknown>)['workspaceId'] !== coding.workspaceId) throw new Error('Inactive terminal workspace')
      return userTerminals.invoke(coding.workspaceRoot, coding.sessionId, payload)
    })
    let workspaces: LocalWorkspaces | undefined
    const registry = () => workspaces ??= workspaceRegistry()
    // The DSH renderer persists its selected session in localStorage; a stale blank
    // desktop-session there must not hide every older conversation on restart.
    ipcMain.on('desktop:dsh-initial-selection', (event) => {
      if (!isLocalDshFrame(event, registeredFrame(event))) { event.returnValue = undefined; return }
      try {
        const workspaceId = workspaceIdForPath(workspaceRoot)
        const sessionId = bestHistoricalSessionId([{ workspaceId, path: workspaceRoot }])
        event.returnValue = { workspaceId, sessionId }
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
    const confirmFullAccess = async (): Promise<boolean> => {
      if (window === undefined) return false
      const result = await dialog.showMessageBox(window, {
        type: 'warning', title: '确认启用完全权限？',
        message: '完全权限允许新会话直接执行文件修改、外部命令及敏感操作。',
        detail: '命令以当前用户权限运行，无操作系统隔离，且不再逐次审批。仅在信任后续任务时启用。',
        buttons: ['取消', '启用完全权限'], defaultId: 0, cancelId: 0, noLink: true,
      })
      return result.response === 1
    }
    const confirmMcpTrust = async (server: McpServerConfig): Promise<boolean> => {
      if (window === undefined) return false
      const invocation = [server.command, ...(server.args ?? [])].join(' ').slice(0, 500)
      const result = await dialog.showMessageBox(window, {
        type: 'warning', title: '确认信任 MCP 服务器？',
        message: `信任并启动 MCP 服务器“${server.id}”？`,
        detail: `该程序将作为本地 MCP 服务器启动并可访问工作区；MCP 工具调用仍需逐次审批。\n${invocation}`,
        buttons: ['取消', '信任并启用'], defaultId: 0, cancelId: 0, noLink: true,
      })
      return result.response === 1
    }
    const settingsDocument = new SettingsDocument(userDataPath, file => electron.shell.openPath(file), confirmFullAccess, process.env.MCU_SANDBOX_MODE === 'read-only')
    ipcMain.handle('desktop:dsh-settings-document', (event, request: unknown) =>
      settingsDocument.handle(request, () => isLocalDshFrame(event, registeredFrame(event))))
    ipcMain.handle('desktop:dsh-coding-query', async (event, payload: unknown) => {
      const query = codingQueryAt(payload, 'query')
      const owner = client
      if (!isLocalDshFrame(event, registeredFrame(event))
        || !matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, query.context)) throw new Error('Inactive Coding query context')
      let result: unknown
      if (query.kind === 'skills' || query.kind === 'recordContent' || (query.kind === 'history' && query.workspaceId === undefined || query.kind === 'history' && query.workspaceId === query.context.workspaceId)) {
        result = await owner.call('codingQuery', query)
      } else {
        const workspaces: CodingQueryWorkspace[] = registry().list().map(row => ({ workspaceId: row.workspaceId, workspaceName: row.title, workspaceRoot: row.path }))
        if (!workspaces.some(row => row.workspaceId === query.context.workspaceId)) {
          const active = owner.snapshot()?.coding
          if (active !== undefined) workspaces.push({ workspaceId: active.workspaceId, workspaceName: active.workspaceRoot.split(/[\\/]/u).filter(Boolean).at(-1) ?? active.workspaceId, workspaceRoot: active.workspaceRoot })
        }
        result = await queryCodingSessions(workspaces, query)
      }
      if (client !== owner || !isLocalDshFrame(event, registeredFrame(event))
        || !matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, query.context)) throw new Error('Coding query context changed')
      const parsed = codingQueryResultAt(result)
      if (parsed.kind === 'referenceCandidates') return { ...parsed, items: parsed.items.map(row => {
        const label = row.title.replace(/[\]\r\n]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 128) || 'Session'
        return { ...row, mention: `@[${label}](dsh-session:${row.workspaceId}:${row.sessionId})` }
      }) }
      return parsed
    })
    ipcMain.handle('desktop:dsh-coding-changes', async event => {
      const owner = client
      const context = owner.snapshot()?.coding
      const hostInstanceId = owner.instanceId
      if (!isLocalDshFrame(event, registeredFrame(event)) || context === undefined || hostInstanceId === undefined) throw new Error('Coding changes unavailable')
      const actionContext = { hostInstanceId, workspaceId: context.workspaceId, sessionId: context.sessionId }
      const result = await owner.call('codingChanges', actionContext)
      if (client !== owner || !isLocalDshFrame(event, registeredFrame(event))
        || !matchesCodingContext(hostInstanceId, owner.snapshot()?.coding, actionContext)) throw new Error('Coding changes context changed')
      return result
    })
    ipcMain.handle('desktop:dsh-revert-changes', (event, request: unknown) =>
      revertCodingChanges(request, () => client, () => isLocalDshFrame(event, registeredFrame(event)), async preview => {
        if (window === undefined) return false
        const paths = preview.files.filter(file => file.origin === 'file-tool' && file.revertible).map(file => file.path)
        const shown = paths.slice(0, 12).map(path => JSON.stringify(path).slice(0, 220))
        const { response } = await dialog.showMessageBox(window, {
          type: 'warning', title: '确认撤回本轮改动',
          message: `撤回本轮文件工具改动（${paths.length} 项）？`,
          detail: [...shown, ...(paths.length > shown.length ? [`另有 ${paths.length - shown.length} 项，完整列表见预览。`] : []),
            '', '仅恢复可信快照，不修改暂存区；命令、外部工具及轮次前已有改动不能自动撤回。'].join('\n'),
          buttons: ['取消', '撤回改动'], defaultId: 0, cancelId: 0,
        })
        return response === 1
      }, () => !workspaceBusy))
    ipcMain.handle('desktop:dsh-preferences', event => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      return readPreferences(userDataPath)
    })
    ipcMain.handle('desktop:dsh-set-developer-tools', (event, enabled: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event)) || typeof enabled !== 'boolean') return false
      writePreferences(userDataPath, { ...readPreferences(userDataPath), developerToolsEnabled: enabled })
      return true
    })
    ipcMain.handle('desktop:dsh-set-default-permission', async (event, mode: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      if (mode !== 'read-only' && mode !== 'workspace-write' && mode !== 'danger-full-access') return false
      if (process.env.MCU_SANDBOX_MODE === 'read-only' && mode !== 'read-only') return false
      try {
        // 原版设置行已持有完全权限风险确认；这里只重读并覆盖本字段，避免二次弹窗。
        writePreferences(userDataPath, { ...readPreferences(userDataPath), defaultPermissionMode: mode })
        return true
      } catch {
        return false
      }
    })
    // 偏好命名空间补丁：只接受 locale/ui-theme/ui-conversation 的已知字段，逐字段校验后由 Main 单写者落盘。
    ipcMain.handle('desktop:dsh-set-preferences', (event, patch: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event))) return false
      try {
        const next = validatePreferencesPatch(readPreferences(userDataPath), patch)
        if (next === undefined) return false
        writePreferences(userDataPath, next)
        return true
      } catch { return false }
    })
    ipcMain.handle('desktop:providers', async (event, request: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      if (typeof request !== 'object' || request === null) throw new Error('invalid provider request')
      return client.call('providers', request as import('@agent-desktop/desktop-protocol').ProviderRequest)
    })
    ipcMain.handle('desktop:dsh-prompt-templates', async (event, request: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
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
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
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
          const contents = BrowserWindow.getFocusedWindow()?.webContents ?? window?.webContents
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
        if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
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
        if (registeredFrame(event) === undefined) return
        if (event.senderFrame === null || !event.senderFrame.url.startsWith(`${localDshScheme}://app/`)) return
        const validColor = (value: unknown): value is string => typeof value === 'string'
          && /^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\))$/iu.test(value)
        if (validColor(color) && validColor(symbolColor)) {
          // 只改发起窗口的标题栏覆盖色，不再依赖全局单窗引用。
          BrowserWindow.fromWebContents(event.sender)?.setTitleBarOverlay({ color, symbolColor })
        }
      })
    }
    ipcMain.handle('desktop:dsh-mcp', async (event, request: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      if (typeof request !== 'object' || request === null || Array.isArray(request)) throw new Error('invalid MCP request')
      const input = request as Record<string, unknown>
      const activeRoot = client.snapshot()?.coding?.workspaceRoot ?? workspaceRoot
      const file = process.env.MCU_MCP_CONFIG?.trim() || mcpSettingsFileFor(activeRoot)
      const trustFile = join(userDataPath, 'mcp-trust.json')
      const workspaceId = workspaceIdForPath(activeRoot)
      const effective = (status: ReturnType<typeof readMcpSettings>) => ({
        ...status,
        servers: status.servers.map(server => ({ ...server, trusted: mcpServerTrusted(trustFile, workspaceId, server) })),
      })
      switch (input['op']) {
        case 'status': {
          return { ...effective(readMcpSettings(file)), health: client.view().snapshot?.mcp ?? [] }
        }
        case 'save': {
          const parsed = parseMcpServer(input['server'])
          let server = parsed
          let trusted = server.trusted === true
          if (trusted) {
            trusted = await confirmMcpTrust(server)
            if (!trusted) server = { ...server, trusted: false }
          }
          const status = saveMcpServer(file, server)
          if (trusted) grantMcpTrust(trustFile, workspaceId, server)
          else revokeMcpTrust(trustFile, workspaceId, server.id)
          return { ...effective(status), health: client.view().snapshot?.mcp ?? [] }
        }
        case 'remove': {
          const status = removeMcpServer(file, String(input['id'] ?? ''))
          revokeMcpTrust(trustFile, workspaceId, String(input['id'] ?? ''))
          return { ...effective(status), health: client.view().snapshot?.mcp ?? [] }
        }
        default: throw new Error('unknown MCP request')
      }
    })
    ipcMain.handle('desktop:dsh-copy-text', (event, text: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event)) || typeof text !== 'string' || text.length > 256 * 1024) return false
      electron.clipboard.writeText(text)
      return true
    })
    let savingSessionLog = false
    ipcMain.handle('desktop:dsh-session-export', async (event, payload: unknown) => {
      if (workspaceBusy || !isLocalDshFrame(event, registeredFrame(event)) || typeof payload !== 'object' || payload === null) throw new Error('Inactive export frame')
      const request = payload as Record<string, unknown>
      const context = fileContext(request['context'])
      if (request['kind'] !== 'save' && request['kind'] !== 'markdown') throw new Error('Unsupported export operation')
      if (request['kind'] === 'markdown') {
        const result = await readSessionExport(client.snapshot()!.coding!)
        fileContext(context)
        if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Inactive export frame')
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
        if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Inactive export frame')
        await writeFile(selected.filePath, result.zip)
        return { cancelled: false }
      } finally { savingSessionLog = false }
    })
    ipcMain.handle('desktop:dsh-native-open', async (event, payload: unknown) => {
      if (workspaceBusy || !isLocalDshFrame(event, registeredFrame(event)) || typeof payload !== 'object' || payload === null) throw new Error('Inactive native frame')
      const request = payload as Record<string, unknown>
      const { root } = nativeContext(request['context'])
      if (request['kind'] === 'catalog') return nativeOpen.catalog(root)
      if (request['kind'] === 'applications') return nativeOpen.applications(root, request['path'])
      if (request['kind'] !== 'open') throw new Error('Unsupported native operation')
      return nativeOpen.open(root, request)
    })
    ipcMain.handle('desktop:dsh-workspaces', async event => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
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
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Inactive DSH frame')
      return rows.flatMap(row => row === undefined ? [] : [row])
    })
    const sessionStateActions = new Set<SessionStateAction>(['pin', 'unpin', 'archive', 'unarchive'])
    ipcMain.handle('desktop:dsh-session-state', event => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      return readSessionState(userDataPath)
    })
    ipcMain.handle('desktop:dsh-session-state-set', async (event, payload: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event)) || workspaceBusy) throw new Error('Session state is unavailable')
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
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Inactive DSH frame')
      return mutateSessionState(userDataPath, action as SessionStateAction, sessionId)
    })
    ipcMain.handle('desktop:dsh-rename-workspace', (event, workspaceId: unknown, title: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event)) || workspaceBusy) throw new Error('Workspace is unavailable')
      if (typeof workspaceId !== 'string' || typeof title !== 'string') throw new Error('Invalid workspace rename')
      const entry = registry().rename(workspaceId, title)
      pushView()
      return entry
    })
    ipcMain.handle('desktop:dsh-delete-workspace', (event, workspaceId: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event)) || workspaceBusy) throw new Error('Workspace is unavailable')
      if (typeof workspaceId !== 'string') throw new Error('Invalid workspace deletion')
      const coding = client.snapshot()?.coding
      if (coding === undefined) throw new Error('Workspace is unavailable')
      const removed = registry().remove(workspaceId)
      pushView()
      return removed
    })
    ipcMain.handle('desktop:dsh-pick-workspace', async (event, context: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event)) || workspaceBusy) throw new Error('Workspace chooser is busy')
      fileContext(context)
      registry().clearPick()
      workspaceBusy = true
      try {
        const options = { title: '选择工作区', properties: ['openDirectory'] as Array<'openDirectory'> }
        const selected = window === undefined ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(window, options)
        fileContext(context)
        if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Inactive workspace chooser')
        return selected.canceled || selected.filePaths[0] === undefined ? null : registry().picked(selected.filePaths[0])
      } finally { workspaceBusy = false }
    })
    ipcMain.handle('desktop:build-config-info', async (event) => {
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined) throw new Error('Unregistered build frame')
      const registration = await ensureBuildConfig(projectRoot)
      if (!registration.ok) return { available: false, reason: registration.error }
      const registered = registeredBuildConfigs.get(projectIdForRoot(projectRoot))
      if (registered === undefined) return { available: false, reason: 'build config is not registered' }
      const selected = registered.config.buildConfigs.find(config => config.id === registered.buildConfigId)
      return {
        available: true,
        configId: registered.buildConfigId,
        revision: registered.buildConfigRevision,
        displayName: selected?.displayName ?? registered.buildConfigId,
      }
    })

    ipcMain.handle('desktop:open-build-window', async (event, selection: unknown) => {
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined) throw new Error('Unregistered build frame')
      if (selection !== undefined && (typeof selection !== 'string' || selection.length > 128 || !/^op-[A-Za-z0-9-]+$/u.test(selection))) {
        throw new Error('Invalid build operation')
      }
      return openBuildWindow(projectRoot, selection)
    })

    // 平台工程概览是独立窗口；旧 Coding 首页/会话保持原样，两者互不替换。
    ipcMain.handle('desktop:open-overview-window', async (event) => {
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined) throw new Error('Unregistered build frame')
      if (platformHome && platformWindow?.webContents === event.sender) return openPlatformWindow(projectRoot)
      return openOverviewWindow(projectRoot)
    })
    ipcMain.handle('desktop:overview-info', async (event) => {
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined) throw new Error('Unregistered build frame')
      const read = readProjectConfig(projectRoot)
      const openedFile = platformOpenedFiles.get(projectIdForRoot(projectRoot))
      const source = openedFile === undefined ? {} : { openedFile }
      if (!read.ok) return { root: projectRoot, projectId: projectIdForRoot(projectRoot), configError: read.error, ...source }
      const selected = read.config.buildConfigs.find(config => config.id === read.config.defaultBuildConfigId)
        ?? read.config.buildConfigs[0]
      const binding = selected === undefined ? undefined : resolveBuildBinding({ projectRoot, config: selected })
      return {
        root: projectRoot,
        projectId: projectIdForRoot(projectRoot),
        ...source,
        details: readProjectDetails(projectRoot),
        displayName: read.config.displayName,
        defaultBuildConfigId: read.config.defaultBuildConfigId,
        configs: read.config.buildConfigs.map(config => ({
          ...config,
          default: config.id === read.config.defaultBuildConfigId,
        })),
        ...(binding?.ok === true ? { tool: { path: binding.binding.executable.path, version: binding.binding.executable.version } } : {}),
        ...(binding?.ok === false ? { toolError: binding.error } : {}),
        externalRoots: parseExternalRoots(process.env['MCU_BUILD_EXTERNAL_ROOTS']),
      }
    })
    ipcMain.handle('desktop:project-details-save', (event, input: unknown) => {
      const projectRoot = buildFrameProject(event)
      const overviewFrame = overviewWindow !== undefined && !overviewWindow.isDestroyed() && overviewWindow.webContents === event.sender
      if (projectRoot === undefined || (!isPlatformFrame(event) && !overviewFrame)) {
        throw new Error('Unregistered project details frame')
      }
      if (!acceptingOperations || switchingWorkspace()) throw new Error('当前无法保存工程资料')
      return saveProjectDetails(projectRoot, input)
    })
    ipcMain.handle('desktop:overview-focus-project', async (event) => {
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined) throw new Error('Unregistered build frame')
      const windowId = projectWindows.windowForProject(projectRoot)
      if (windowId === undefined) return false
      focusWindowById(windowId)
      return true
    })

    const knowledgeStoreFor = (event: Electron.IpcMainInvokeEvent) => {
      if (!isPlatformFrame(event)) throw new Error('只有平台窗口可以读取知识库')
      return openKnowledgeBrowserStore(userDataPath, process.env)
    }
    ipcMain.handle('desktop:knowledge-list', event => listKnowledgePackages(knowledgeStoreFor(event)))
    ipcMain.handle('desktop:knowledge-read', (event, ref: unknown, document: unknown) =>
      readKnowledgeDocument(knowledgeStoreFor(event), ref, document))
    ipcMain.handle('desktop:knowledge-evidence', (event, ref: unknown, id: unknown) =>
      readKnowledgeEvidence(knowledgeStoreFor(event), ref, id))
    let knowledgeImportActive = false
    ipcMain.handle('desktop:knowledge-import', async (event) => {
      const owner = platformWindow
      if (!isPlatformFrame(event) || owner === undefined) throw new Error('只有平台窗口可以导入知识包')
      if (knowledgeImportActive) throw new Error('已有知识包正在导入')
      knowledgeImportActive = true
      try {
        const selected = await dialog.showOpenDialog(owner, { title: '选择包含 manifest.json 的系列包目录', properties: ['openDirectory'] })
        const directory = selected.filePaths[0]
        if (selected.canceled || directory === undefined || !isPlatformFrame(event)) return { status: 'cancelled' }
        const store = knowledgeStoreFor(event)
        return await importKnowledgePackage(store, directory, async (plan, record) => {
          if (!isPlatformFrame(event)) return false
          const title = record.package?.title ?? record.id
          const details = [
            title + ' · ' + record.version,
            record.content_fingerprint,
            record.distribution.status === 'local_only' ? '仅限本机使用' : '来源允许分发',
            String(plan.staged_files) + ' 个文件',
            ...plan.issues.slice(0, 6).map(issue => issue.message),
          ]
          const { response } = await dialog.showMessageBox(owner, {
            title: '确认导入知识包', type: 'question',
            message: plan.action === 'reuse' ? '使用已安装的相同版本？' : '将此系列包加入本地知识库？',
            detail: details.join('\n'), buttons: ['取消', '确认'], cancelId: 0, defaultId: 0,
          })
          return response === 1 && isPlatformFrame(event)
        })
      } finally {
        knowledgeImportActive = false
      }
    })

    // 平台主页：只列已登记工程；打开概览/聚焦会话都按登记根校验。
    ipcMain.handle('desktop:open-platform-window', async (event) => {
      const windowId = windowIdForSender(event.sender)
      const platformId = platformWindow !== undefined && !platformWindow.isDestroyed() ? idOf(platformWindow) : ''
      const dshFrame = isLocalDshFrame(event, registeredFrame(event))
      if (windowId === undefined || (!dshFrame && windowId !== platformId)) throw new Error('Only a DSH or platform window can open the platform')
      return openPlatformWindow(buildProjectForSender(event) ?? workspaceRoot)
    })
    ipcMain.handle('desktop:platform-info', async (event) => {
      if (buildFrameProject(event) === undefined) throw new Error('Unregistered platform frame')
      const rootsByKey = new Map<string, string>()
      for (const root of [workspaceRoot, ...projectRoots]) {
        const absolute = resolve(root)
        const key = absolute.toLowerCase()
        if (!rootsByKey.has(key)) rootsByKey.set(key, absolute)
      }
      const roots = [...rootsByKey.values()]
      return await Promise.all(roots.map(async root => {
        const read = readProjectConfig(root)
        const selected = read.ok
          ? read.config.buildConfigs.find(config => config.id === read.config.defaultBuildConfigId) ?? read.config.buildConfigs[0]
          : undefined
        let recent: BuildSummaryView | undefined
        try {
          const listed = await operationRequest<{ operations: Array<{ operationId: string }> }>('listOperations', {
            projectId: projectIdForRoot(root), limit: 1,
          }, 3_000)
          const entry = listed.operations[0]
          if (entry !== undefined) {
            const record = await operationRequest<Parameters<typeof buildRecordView>[0]>('getOperation', {
              projectId: projectIdForRoot(root), operationId: entry.operationId, limit: 1,
            }, 3_000)
            recent = summarizeOperation(record)
          }
        } catch {
          // 最近记录取不到不影响工程本身；页面显示“未取得”而不是伪造结论。
        }
        return {
          root,
          projectId: projectIdForRoot(root),
          displayName: read.ok ? read.config.displayName : (root.split(/[\\/]/u).filter(Boolean).at(-1) ?? root),
          configLabel: selected === undefined ? '' : `${selected.displayName}@${selected.revision}`,
          ...(read.ok ? {} : { configError: read.error }),
          open: projectWindows.windowForProject(root) !== undefined,
          ...(recent === undefined ? {} : { recent }),
        }
      }))
    })
    ipcMain.handle('desktop:platform-open-overview', async (event, root: unknown) => {
      if (buildFrameProject(event) === undefined) throw new Error('Unregistered platform frame')
      const requested = typeof root === 'string' ? resolve(root) : ''
      const known = [...projectRoots, workspaceRoot].some(candidate => candidate.toLowerCase() === requested.toLowerCase() && requested !== '')
      if (!known) throw new Error('Unknown project')
      return openOverviewWindow(requested)
    })
    ipcMain.handle('desktop:platform-open-build', async (event, root: unknown, operationId: unknown) => {
      if (buildFrameProject(event) === undefined) throw new Error('Unregistered platform frame')
      const requested = typeof root === 'string' ? resolve(root) : ''
      const known = [...projectRoots, workspaceRoot].some(candidate => candidate.toLowerCase() === requested.toLowerCase() && requested !== '')
      if (!known) throw new Error('Unknown project')
      if (typeof operationId !== 'string' || !/^op-[A-Za-z0-9-]+$/u.test(operationId)) throw new Error('Invalid build operation')
      return openBuildWindow(requested, operationId)
    })
    ipcMain.handle('desktop:platform-focus-project', async (event, root: unknown) => {
      if (buildFrameProject(event) === undefined) throw new Error('Unregistered platform frame')
      const requested = typeof root === 'string' ? resolve(root) : ''
      const known = [...projectRoots, workspaceRoot].some(candidate => candidate.toLowerCase() === requested.toLowerCase() && requested !== '')
      if (!known) throw new Error('Unknown project')
      const windowId = projectWindows.windowForProject(requested)
      if (windowId === undefined) return false
      focusWindowById(windowId)
      return true
    })
    ipcMain.handle('desktop:platform-open-session', async (event, root: unknown) => {
      const senderRoot = buildFrameProject(event)
      if (senderRoot === undefined) throw new Error('Unregistered platform frame')
      const requested = typeof root === 'string' ? resolve(root) : ''
      if (requested === '' || requested.toLowerCase() !== senderRoot.toLowerCase()) {
        throw new Error('Session 只能打开发送窗口归属的工程')
      }
      return openProjectSession(requested)
    })
    ipcMain.handle('desktop:platform-select-project', async (event, root: unknown) => {
      if (!isPlatformFrame(event)) throw new Error('Only the platform window can switch projects')
      const requested = typeof root === 'string' ? resolve(root) : ''
      const known = [...projectRoots, workspaceRoot].some(candidate => candidate.toLowerCase() === requested.toLowerCase() && requested !== '')
      if (!known) throw new Error('Unknown project')
      return switchPlatformProject(requested)
    })
    ipcMain.handle('desktop:platform-pick-project', async (event, kind: unknown) => {
      if (!isPlatformFrame(event) || platformWindow === undefined) throw new Error('Unregistered platform frame')
      if (kind !== 'directory' && kind !== 'file') throw new Error('Invalid project entry')
      if (!acceptingOperations) throw new Error('应用正在退出，不能打开工程')
      assertWorkspaceIdle()
      const owner = platformWindow
      workspaceBusy = true
      const checkFrame = (): void => {
        if (!isPlatformFrame(event) || !acceptingOperations) throw new Error('工程选择已失效')
      }
      let entry: ReturnType<typeof resolvePlatformProjectEntry>
      try {
        const selected = await dialog.showOpenDialog(owner, {
          title: kind === 'directory' ? '打开工程目录' : '打开工程文件',
          properties: [kind === 'directory' ? 'openDirectory' : 'openFile'],
        })
        checkFrame()
        if (selected.canceled || selected.filePaths[0] === undefined) return false
        entry = resolvePlatformProjectEntry(selected.filePaths[0], kind)
        if (entry.root === undefined) {
          const confirmed = await dialog.showOpenDialog(owner, {
            title: '未识别出工程根，请选择包含该文件的工程目录',
            defaultPath: dirname(entry.file),
            properties: ['openDirectory'],
          })
          checkFrame()
          if (confirmed.canceled || confirmed.filePaths[0] === undefined) return false
          entry = resolvePlatformProjectEntry(entry.file, 'file', confirmed.filePaths[0])
        }
      } finally {
        workspaceBusy = false
      }
      if (entry.root === undefined) throw new Error('未能确认工程根')
      const switched = await switchPlatformProject(entry.root)
      if (!switched) return false
      rememberProjectRoot(entry.root)
      const key = projectIdForRoot(entry.root)
      if (entry.file === undefined) platformOpenedFiles.delete(key)
      else platformOpenedFiles.set(key, entry.file)
      return true
    })
    ipcMain.handle('desktop:platform-request-quit', (event) => {
      if (!isPlatformFrame(event)) throw new Error('Unregistered platform frame')
      app.quit()
    })
    ipcMain.handle('desktop:platform-quit-state', (event) => {
      if (!isPlatformFrame(event)) throw new Error('Unregistered platform frame')
      return platformQuitView
    })
    ipcMain.handle('desktop:platform-quit-action', (event, id: unknown, action: unknown) => {
      const prompt = platformQuitPrompt
      if (!isPlatformFrame(event) || prompt === undefined || prompt.owner.webContents !== event.sender
        || id !== prompt.view.id || !allowsPlatformQuitAction(prompt.view.phase, action)) {
        throw new Error('退出核对已变化，请使用当前页面上的操作')
      }
      prompt.decide(action)
    })
    ipcMain.handle('desktop:platform-quit-record', async (event, id: unknown, operationId: unknown) => {
      const prompt = platformQuitPrompt
      if (!isPlatformFrame(event) || prompt === undefined || prompt.owner.webContents !== event.sender || id !== prompt.view.id) {
        throw new Error('退出核对已变化')
      }
      const item = prompt.view.snapshot.items.find(value => value.kind === 'build' && value.operationId === operationId)
      if (item === undefined) throw new Error('该构建不在本次退出清单中')
      const projectId = projectIdForRoot(item.projectRoot)
      const record = await operationRequest<Parameters<typeof buildRecordView>[0]>('getOperation', {
        projectId, operationId: item.operationId, limit: 200,
      }, 5000)
      if (platformQuitPrompt !== prompt || record.operation?.projectId !== projectId) throw new Error('退出核对已变化')
      return buildRecordView(record)
    })

    // 用户确认后才会派发：确认对象是页面展示过的计划摘要，不是“点过提交”这件事。
    ipcMain.handle('desktop:confirm-operation', async (event, payload: unknown) => {
      if (typeof payload !== 'object' || payload === null) throw new Error('Invalid build confirmation')
      const input = payload as Record<string, unknown>
      const operationId = typeof input['operationId'] === 'string' ? input['operationId'].trim() : ''
      const planDigestValue = typeof input['planDigest'] === 'string' ? input['planDigest'].trim() : ''
      if (operationId === '' || operationId.length > 128 || !/^[a-f0-9]{64}$/u.test(planDigestValue)) {
        throw new Error('Invalid build confirmation')
      }
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined) throw new Error('Unregistered build frame')
      const owner = projectIdForRoot(projectRoot)
      const record = await operationRequest<{ operation?: { projectId?: unknown; lifecycle?: unknown } }>('getOperation', {
        projectId: owner, operationId, limit: 1,
      }, 5000)
      if (record.operation?.projectId !== owner) throw new Error('Operation belongs to another project')
      if (record.operation.lifecycle !== 'awaiting_confirmation') {
        throw new Error('只有待确认的构建可以确认派发')
      }
      // 确认前重读磁盘上的工程配置：等待期间可能改了 mcustudio.json。
      // 配置变化会登记新修订，旧操作引用的修订随即失效，由 Host 拒绝派发。
      const registration = await ensureBuildConfig(projectRoot)
      if (!registration.ok) throw new Error(registration.error)
      // 确认时按**当前**会话与权限重验，不用提交时的旧记录。
      const session = sessionContext(projectRoot)
      if (session === undefined) {
        throw new Error('该工程没有匹配的活动会话：请在工程自己的会话窗口内确认构建')
      }
      const receipt = await operationRequest<BuildSubmitResult>('confirmOperation', {
        operationId,
        planDigest: planDigestValue,
        decidedBy: 'user:page-confirm',
        sessionId: session.sessionId,
        sessionTier: session.tier,
      }, 20_000)
      diagnostic('operation.confirm', { operation: operationId, reason: receipt.lifecycle })
      return receipt
    })

    // GCC 页面提交：工程归属只取发送窗口的登记身份；执行参数只从 Host 已确认的快照解析。
    ipcMain.handle('desktop:submit-build', async (event, payload: unknown) => {
      assertWorkspaceIdle()
      if (!acceptingOperations) throw new Error('dispatch-closed')
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined) throw new Error('Unregistered build frame')
      const session = sessionContext(projectRoot)
      if (session === undefined) {
        throw new Error('该工程没有匹配的活动会话：请在工程自己的会话窗口内提交构建')
      }
      const registration = await ensureBuildConfig(projectRoot)
      if (!registration.ok) throw new Error(registration.error)
      const registered = registeredBuildConfigs.get(projectIdForRoot(projectRoot))
      const parsed = parseBuildSubmission(payload, {
        projectId: projectIdForRoot(projectRoot),
        sessionId: session.sessionId,
        sessionTier: session.tier,
        config: registered?.config,
      })
      if (!parsed.ok) throw new Error(parsed.error)
      const record = await operationRequest<BuildSubmitResult>('submitBuild', { input: parsed.value }, 15_000)
      diagnostic('operation.submit', { operation: record.operationId, reason: record.lifecycle })
      return record
    })

    ipcMain.handle('desktop:get-operation', async (event, payload: unknown) => {
      const parsed = parseOperationQuery(payload)
      if (!parsed.ok) throw new Error(parsed.error)
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined) throw new Error('Unregistered build frame')
      const owner = projectIdForRoot(projectRoot)
      const record = await operationRequest<Parameters<typeof buildRecordView>[0]>('getOperation', {
        projectId: owner,
        operationId: parsed.operationId,
        ...(parsed.afterLogSeq === undefined ? {} : { afterLogSeq: parsed.afterLogSeq }),
        ...(parsed.limit === undefined ? {} : { limit: parsed.limit }),
      }, 5000)
      // 记录必须属于发送窗口登记的工程；跨工程读日志一律拒绝。
      if (record.operation?.projectId !== owner) throw new Error('Operation belongs to another project')
      // 页面只拿展示视图与结果条数：Host 的计划/尝试内部结构不进入 renderer。
      return {
        view: buildRecordView(record),
        resultCount: Array.isArray(record.results) ? record.results.length : 0,
      }
    })

    ipcMain.handle('desktop:list-operations', async (event, payload: unknown) => {
      const parsed = parseOperationListQuery(payload)
      if (!parsed.ok) throw new Error(parsed.error)
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined) throw new Error('Unregistered build frame')
      const owner = projectIdForRoot(projectRoot)
      const listed = await operationRequest<{ operations: Array<{ operationId: string }>; nextCursor?: string }>('listOperations', {
        projectId: owner,
        ...(parsed.cursor === undefined ? {} : { cursor: parsed.cursor }),
        limit: parsed.limit,
      }, 5000)
      const records = await Promise.all(listed.operations.map(async entry => {
        const read = await operationRequest<Parameters<typeof buildRecordView>[0]>('getOperation', {
          projectId: owner, operationId: entry.operationId, limit: 1,
        }, 5000)
        return summarizeOperation(read)
      }))
      const result: BuildListResult = {
        records,
        ...(listed.nextCursor === undefined ? {} : { nextCursor: listed.nextCursor }),
      }
      return result
    })

    // 取消或停止：只有等待/待确认可取消，运行中才可停止；派发已先发生时不再回复“取消成功”。
    ipcMain.handle('desktop:build-action', async (event, payload: unknown) => {
      if (typeof payload !== 'object' || payload === null) throw new Error('Invalid build action')
      const input = payload as Record<string, unknown>
      const operationId = typeof input['operationId'] === 'string' ? input['operationId'].trim() : ''
      const action = input['action']
      if (operationId === '' || operationId.length > 128 || (action !== 'cancel' && action !== 'stop')) throw new Error('Invalid build action')
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined) throw new Error('Unregistered build frame')
      const owner = projectIdForRoot(projectRoot)
      const record = await operationRequest<{ operation?: { projectId?: unknown; lifecycle?: unknown } }>('getOperation', {
        projectId: owner, operationId, limit: 1,
      }, 5000)
      if (record.operation?.projectId !== owner) throw new Error('Operation belongs to another project')
      const result = await operationRequest<{ lifecycle: string; stopping: boolean }>(
        action === 'cancel' ? 'cancelWaiting' : 'stopRunning',
        { operationId },
        5_000,
      )
      diagnostic('operation.action', { operation: operationId, reason: action + ':' + result.lifecycle })
      return result
    })

    // 「重新核对」：只在主进程能证明 Job 已归零时，才向操作 Host 登记释放证据。
    ipcMain.handle('desktop:confirm-release', async (event, payload: unknown) => {
      const parsed = parseOperationQuery(payload)
      if (!parsed.ok) throw new Error(parsed.error)
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined) throw new Error('Unregistered build frame')
      return recheckBuildRelease(projectRoot, parsed.operationId, () => buildProjectForSender(event) === projectRoot)
    })
    ipcMain.handle('desktop:dsh-open-workspace', async (event, payload: unknown) => {
      if (!acceptingOperations || !isLocalDshFrame(event, registeredFrame(event)) || workspaceBusy || configuringModel || typeof payload !== 'object' || payload === null) throw new Error('Workspace is unavailable')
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
        if (entry.path.toLowerCase() === workspaceRoot.toLowerCase()) return entry
        if (buildWindow !== undefined && !buildWindow.isDestroyed()) {
          throw new Error('请先关闭构建记录窗口，再切换工作区')
        }
        await assertNoPendingBuildSwitch(workspaceRoot)
        // 目标工程已经开着窗口时只聚焦，不再替换全局 client 换掉当前窗口归属。
        const openWindow = projectWindows.windowForProject(entry.path)
        if (openWindow !== undefined && openWindow !== windowIdForSender(event.sender)) {
          focusWindowById(openWindow)
          return entry
        }
        const replacement = await startReplacementHost(owner, createClient('coding', entry.path))
        workspaceRoot = entry.path
        client = replacement
        // 切换后同步窗口归属：之后按新工程查操作、提示与退出清单。
        const switched = windowIdForSender(event.sender)
        if (switched !== undefined && shellWiring) shell.moveWindowToProject(switched, workspaceRoot)
        try {
          await syncPlatformProject(workspaceRoot)
        } catch (error) {
          diagnostic('platform.sync-after-dsh-switch-failed', diagnosticError(error))
        }
        pushView()
        return entry
      } finally { workspaceBusy = false }
    })
    ipcMain.handle('desktop:workspace-files', async (event, payload: unknown) => {
      const input = parseHostParams('workspaceFiles', payload)
      const owner = client
      if (!input.ok || !isLocalDshFrame(event, registeredFrame(event))
        || !matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, input.value.context)) throw new Error('Inactive file context')
      const result = await owner.call('workspaceFiles', input.value)
      if (client !== owner || !isLocalDshFrame(event, registeredFrame(event))
        || !matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, input.value.context)) throw new Error('Inactive file context')
      return result
    })
    ipcMain.handle('desktop:coding-action', async (event, payload: unknown) => {
      if (!acceptingOperations || !isLocalDshFrame(event, registeredFrame(event)) || workspaceBusy) throw new Error('Untrusted or busy DSH frame')
      const input = parseHostParams('codingAction', payload)
      if (!input.ok) throw new Error(input.error.message)
      if (input.value.kind === 'revertChanges') throw new Error('Use the Git changes confirmation to revert')
      if (!matchesCodingContext(client.instanceId, client.snapshot()?.coding, input.value.context)) throw new Error('Inactive Coding context')
      // 原版权限选择器已持有完全权限风险确认；这里只校验可信 DSH 帧与会话上下文。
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
      if (!input.ok || workspaceBusy || !isLocalDshFrame(event, registeredFrame(event))
        || !matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, input.value.context)) throw new Error('Inactive attachment context')
      const result = await owner.call('codingAttachment', input.value)
      if (client !== owner || !isLocalDshFrame(event, registeredFrame(event))
        || !matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, input.value.context)) throw new Error('Inactive attachment context')
      return result
    })
    ipcMain.handle('desktop:host-restart', async event => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      return restartHostClient()
    })
  } else {

  ipcMain.handle('desktop:select-workspace', async (event, hostInstanceId: unknown) => {
    if (!acceptingOperations || workspaceBusy || (hostInstanceId !== undefined && !sameInstance({ hostInstanceId }))) return false
    workspaceBusy = true
    try {
      const options: { title: string; properties: Array<'openDirectory'> } = {
        title: '选择工作区',
        properties: ['openDirectory'],
      }
      const selected = window === undefined
        ? await dialog.showOpenDialog(options)
        : await dialog.showOpenDialog(window, options)
      if (selected.canceled || selected.filePaths[0] === undefined) return false
      const next = selected.filePaths[0]
      // 目标工程已经开着窗口时只聚焦，不替换全局 client、不改本窗口归属。
      const openWindow = projectWindows.windowForProject(next)
      const senderWindow = windowIdForSender(event.sender)
      if (openWindow !== undefined && openWindow !== senderWindow) {
        focusWindowById(openWindow)
        return true
      }
      const { tasks } = await activeTasks()
      if (tasks.length > 0) return false
      await client.dispose()
      workspaceRoot = next
      cachedApiKey = loadCredential(next) ?? process.env.MCU_MODEL_API_KEY ?? ''
      client = createClient(sessionMode)
      await client.start()
      const switched = windowIdForSender(event.sender)
      if (switched !== undefined && shellWiring) shell.moveWindowToProject(switched, workspaceRoot)
      pushView()
      return true
    } finally {
      workspaceBusy = false
    }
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
    if (!acceptingOperations) return false
    if (mode !== 'chat' && mode !== 'task' && mode !== 'coding') throw new Error('invalid session mode')
    const { tasks } = await activeTasks()
    if (tasks.length > 0) return false
    await client.dispose()
    client = createClient(mode)
    await client.start()
    pushView()
    return true
  })

  ipcMain.handle('desktop:host-restart', async () => restartHostClient())
  }

  app.whenReady().then(async () => {
    loadProjectRoots()
    // 操作 Host 独立启动，不阻塞开窗：与主 Host 一致，失败只记诊断。
    void operationHost.start().then(
      () => {
        diagnostic('operation-host.ready')
      },
      (error: unknown) => {
        diagnostic('operation-host.start-failed', diagnosticError(error))
        console.error('OPERATION_HOST_START_FAILED', error instanceof Error ? error.message : String(error))
      },
    )
    if (localDsh) await configureLocalDshSession(electron.session.fromPartition(localDshPartition), app.isPackaged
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
    platformHome = localDsh && shellWiring && !smoke && process.env.MCU_PLATFORM_START !== '0'
    // 先启动 Host 但不等待开窗。平台首次切换可以等待同一次握手后再核对待办。
    initialCodingStart = client.start().catch((error: unknown) => {
      diagnostic('host.start-failed', diagnosticError(error))
      console.error('HOST_START_FAILED', error instanceof Error ? error.message : String(error))
      pushView()
    })
    if (platformHome) {
      // 产品启动页是 MCU Studio 平台入口；通用 Coding 仍从“开发会话”打开。
      const opened = await openPlatformWindow(workspaceRoot)
      if (!opened) window = createWindow()
    } else {
      window = createWindow()
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length > 0) return
      if (platformHome) {
        void openPlatformWindow(workspaceRoot)
        return
      }
      if (!shellWiring) {
        window = createWindow()
        return
      }
      void showHomeWindow()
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
    if (!shellWiring) {
      void requestQuit().then((ok) => {
        if (ok) app.quit()
      })
      return
    }
    // 放行只发生在 shell.allowQuit()：它设置 quitConfirmed 后再 app.quit()。
    void shell.requestQuit()
  })

  app.on('window-all-closed', () => {
    diagnostic('main.window-all-closed')
    if (!shellWiring || quitConfirmed) {
      app.quit()
      return
    }
    // 不再无条件退出：非显式退出时保留应用级协调器并尝试恢复首页。
    void shell.windowsAllClosed()
  })
}
