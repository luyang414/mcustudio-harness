/** Electron main：单实例、最小 preload、IPC 转发；Host 在独立 utilityProcess 里。 */

/** 资源库接线由集成会话注入；未注入时创建 IPC 明确失败而不是静默回退。 */
let projectCreationHost: ProjectCreationHost | undefined
export function setProjectCreationHost(host: ProjectCreationHost | undefined): void {
  projectCreationHost = host
}

import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { codingQueryAt, codingQueryResultAt, matchesCodingContext, parseHostParams, type CodingAction, type DshCodingActionResult, type SessionMode } from '@mcustudio/desktop-protocol'
import { createElectronHostTransport } from './electron-host.js'
import { createHostClient, waitForPendingHostExits, type HostClient } from './host-client.js'
import { projectHostView, startReplacementHost, WorkspaceBootError } from './workspace-host.js'
import { registerWorkspaceIpc, workspaceBusyReply, workspaceCodingContext } from './workspace/ipc.js'
import { WorkspaceRuntime, type HostBinding } from './workspace/runtime.js'
import { restartHostWithLock } from './restart-host.js'
import { configureLocalDshSession, isLocalDshFrame, localDshEntry, localDshPartition, localDshScheme, localDshTheme } from './local-dsh.js'
import { listInstalledFontFamilies } from './font-catalog.js'
import { startDevReload } from './dev-reload.js'
import { UserTerminals } from './user-terminals.js'
import { parseMcpServer, readMcpSettings, removeMcpServer, saveMcpServer } from './mcp-settings.js'
import { grantMcpTrust, mcpServerTrusted, revokeMcpTrust } from './mcp-trust.js'
import type { McpServerConfig } from '@mcustudio/mcp-client'
import { handlePromptTemplateRequest } from './prompt-templates.js'
import { NativeOpen } from './native-open.js'
import { LocalWorkspaces } from './local-workspaces.js'
import { DEFAULT_NOTIFICATION_PREFERENCES, readPreferences, themePreferencesOf, validatePreferencesPatch, writePreferences } from './preferences.js'
import { notificationStatus, parseNotificationEvent, shouldShowNotification, TEST_NOTIFICATION } from './notifications.js'
import { captionLabels, WINDOWS_APPEARANCE_CHANNEL, WINDOWS_MENU_CHANNEL, WINDOWS_TITLEBAR_HEIGHT } from './windows-layout.js'
import type { MenuItemConstructorOptions } from 'electron'
import { readSessionExport } from './session-export.js'
import { forgetSessionState, hasArchiveActivity, mutateSessionState, readSessionState, type SessionStateAction } from './session-state.js'
import { inspectProjectHook, setProjectHookEnabled } from '@mcustudio/desktop-host/project-hooks'
import { readCodingSessionCatalog, readCodingSessionEntries, renameSavedCodingSession } from '@mcustudio/desktop-host/session-catalog'
import { bestHistoricalSessionId, codingStartupTarget, lastSessionIdFor } from './session-start.js'
import { needsQuitConfirmation, quitPrompt } from './quit-guard.js'
import { createLifecycleDiagnostics, diagnosticError } from './lifecycle-diagnostics.js'
import { SettingsDocument } from './settings-document.js'
import { revertCodingChanges } from './change-revert.js'
import { queryCodingSessions, type CodingQueryWorkspace } from '@mcustudio/desktop-host/coding-session-queries'
import { canonicalWorkspaceRoot, optionalAbsolutePath, sameWorkspace, workspaceLegacyId, workspaceRealPath } from '@mcustudio/workspace-fs'
import { ProjectWindowRegistry } from './project-window-registry.js'
import { prepareProjectKnowledgeAssociation, readProjectClockSnapshot, readProjectDetailsSnapshot, readProjectKnowledgePins, saveProjectConfig, saveProjectDetails, saveProjectKnowledgePins } from './project-config.js'
import { inspectProjectFiles } from './project-mcu.js'
import type { ProjectKnowledgeAssociationInput } from './project-details.js'
import { registerBoardImportIpc } from './board-import/ipc.js'
import { readSessionBoardSource } from './board-import/session-source.js'
import { createProjectGenerator } from './project-generator.js'
import type { ProjectGeneratorPin } from './project-generator-contract.js'
import { registerProjectCreationIpc, type ProjectCreationHost } from './project-creation-ipc.js'
import { registerVendorWorkspaceIpc } from './vendor-workspace-ipc.js'
import { vendorWorkspaceResource } from './vendor-workspace-snapshot.js'
import { createStudioProjectRuntime } from './studio-project-runtime.js'
import { VendorCatalogRegistry, VendorSourceStore, readVendorIndex } from './vendor-sources/index.js'
import type { StudioAssetLocalState } from './project-creation-ui.js'
import { installedHardwareTargets, knowledgeTargetProblem } from './knowledge-targets.js'
import { planProjectCancellation, samePendingTurn } from './project-cancel.js'
import { ShellLifecycle, type DiagnosticInput, type PendingAgentTurn, type PendingOperation, type PendingSnapshot, type ProjectCloseDecision, type ReleaseEvidence } from './shell-lifecycle.js'
import { renderHomeHtml, type HomeOperationView } from './home-view.js'
import { KnowledgeSkillStore, defaultKnowledgeReviewFile, readProjectKnowledgeLock, type ClockInputs, type KnowledgeSkillEntry, type KnowledgeSkillManifest } from '@mcustudio/desktop-host/knowledge'
import { prepareKnowledgeSkillInstall, type DownloadedKnowledgeSkill } from './knowledge-install.js'
import { prepareKnowledgeLibraryRemoval } from './knowledge-library.js'
import { forgetOfflineProjectKnowledgeReference, offlineProjectKnowledgeReferences, registeredProjectKnowledgeReferences, syncProjectKnowledgeReference } from '@mcustudio/desktop-host/knowledge'
import { extractStudioArchive, type StudioArchiveFormat } from './knowledge-archive.js'
import type { KnowledgeSkillInstallPreview, KnowledgeSkillPinInput, KnowledgeSkillRemoveInput, KnowledgeSkillView, KnowledgeSkillsView } from './knowledge-skills-contract.js'
import type { HardwareViews } from './hardware-views-contract.js'
import { hardwareKnowledgeTarget, projectPackFor } from './hardware-knowledge-target.js'
import { buildKnowledgeViewWorkerData } from './knowledge-view-worker-input.js'
import { createProjectClockWatch, watchProjectClockConfig } from './project-clock-watch.js'
import { AccountClient, type AccountTokenStore } from './account-client.js'
import type { AccountLoginInput, AccountRegisterInput, AccountMailCodeInput, AccountEmailCodeInput, AccountResetPasswordInput, AccountChangePasswordInput } from './account-contract.js'
import { loadEnvFiles } from './env-file.js'
import { assertWorkspaceRootOutsideData, prepareAppPaths, readableWorkspaceStateRoot, resolveAppPaths } from './app-paths.js'
import { applyImport, clearCache, dataStorageStatus, deleteWorkspaceData, discardImport, DSH_DRAFT_KEY, exportData, MAX_DSH_DRAFTS, prepareImport, resetData, workspaceDraftDeletionScript } from './data-storage.js'
import { queryWhileCurrent, queryWorkspaces } from './query-workspaces.js'


const require = createRequire(import.meta.url)
const electron = require('electron') as typeof import('electron')
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, safeStorage } = electron
const here = dirname(fileURLToPath(import.meta.url))

/** 工程根 → 稳定的工程标识；用于按工程核对会话、关窗与退出清单。 */
function projectIdForRoot(root: string): string {
  return `proj-${createHash('sha256').update(canonicalWorkspaceRoot(root), 'utf8').digest('hex').slice(0, 32)}`
}
const smoke = process.env.MCU_DESKTOP_SMOKE === '1'
/** Playwright _electron 门禁：同样不 show 窗口，但不自动跑冒烟脚本、不接管 IPC。 */
const e2e = process.env.MCU_DESKTOP_E2E === '1'
/** 桌面 CDP 硬件测试可选隐藏窗口；窗口仍创建并保留 CDP target，只是不 show。 */
const hiddenWindow = process.env.MCU_DESKTOP_HIDDEN === '1'
// 开发/发布都可用 .env；E2E 默认不读工作区 .env，避免测试继承真实账号或模型凭据。
loadEnvFiles([
  process.env.MCUSTUDIO_ENV_FILE?.trim(),
  ...(e2e ? [] : [join(process.cwd(), '.env')]),
])
// Windows 通知中心依赖稳定的 AppUserModelID；开发/打包使用同一 ID，避免通知来源显示为 electron.app。
app.setAppUserModelId('cn.mcustudio.harness')
// Electron profile 与应用数据根分开：profile 固定 %APPDATA%\McuStudio Harness，长期数据在 MCUSTUDIO_HOME。
app.setName('McuStudio Harness')
const configuredWorkspaceRoot = process.env.MCU_WORKSPACE_ROOT

function initialWorkspaceRoot(): string {
  if (configuredWorkspaceRoot !== undefined && configuredWorkspaceRoot.trim() !== '') {
    if (!isAbsolute(configuredWorkspaceRoot)) throw new Error('MCU_WORKSPACE_ROOT must be an absolute path')
    const root = resolve(configuredWorkspaceRoot)
    if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error('MCU_WORKSPACE_ROOT must be an existing directory')
    return root
  }
  if (app.isPackaged) {
    const root = join(app.getPath('documents'), 'McuStudio Harness')
    mkdirSync(root, { recursive: true })
    return root
  }
  return resolve(process.cwd())
}

const initialRoot = initialWorkspaceRoot()
/** 初始 Host 使用稳定的真实路径；之后即使 junction 改指，旧 Host 也不会写到新目标。 */
const initialHostRoot = workspaceRealPath(initialRoot)
const appPaths = resolveAppPaths({ appData: app.getPath('appData'), argv: process.argv })
const vendorSourceStore = new VendorSourceStore(appPaths.home)
const vendorCatalog = new VendorCatalogRegistry(vendorSourceStore)
const vendorIndexEntries = readVendorIndex(app.isPackaged ? join(process.resourcesPath, 'vendor-index.json') : join(here, '..', 'resources', 'vendor-index.json'))
const studioProjectRuntime = createStudioProjectRuntime({ home: appPaths.home, knowledgeDir: appPaths.knowledgeDir },
  { ...(app.isPackaged ? { reviewFile: defaultKnowledgeReviewFile() } : {}), vendorCatalog })
setProjectCreationHost(studioProjectRuntime.host)

function assertWorkspaceRootAllowed(root: string): void {
  // E2E 夹具仍把临时 profile 放在工程内；这是测试隔离目录，不是真实用户数据。
  // 生产与 CDP 路径不豁免。
  if (e2e) return
  assertWorkspaceRootOutsideData(root, appPaths)
}

assertWorkspaceRootAllowed(initialRoot)
prepareAppPaths(appPaths)
app.setPath('userData', appPaths.electronProfile)
loadEnvFiles([
  join(appPaths.home, '.env'),
  join(dirname(app.getPath('exe')), '.env'),
  join(process.resourcesPath, '.env'),
])

const accountTokenFile = join(appPaths.home, 'account', 'token.bin')
const accountTokenStore: AccountTokenStore = {
  get() {
    if (!existsSync(accountTokenFile) || !safeStorage.isEncryptionAvailable()) return undefined
    try {
      return safeStorage.decryptString(readFileSync(accountTokenFile))
    } catch {
      return undefined
    }
  },
  set(token) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('当前系统安全存储不可用，无法保存登录状态。')
    mkdirSync(dirname(accountTokenFile), { recursive: true })
    writeFileSync(accountTokenFile, safeStorage.encryptString(token), { mode: 0o600 })
  },
  clear() {
    rmSync(accountTokenFile, { force: true })
  },
}

/** 账号服务是可选配置；未配置时不阻塞本地功能。 */
function accountServiceBaseUrl(): string | undefined {
  const configured = process.env.MCU_ACCOUNT_API_BASE?.trim()
  return configured === undefined || configured === '' ? undefined : configured
}

let accountClient: AccountClient | undefined
function accountService(): AccountClient {
  if (accountClient !== undefined) return accountClient
  const baseUrl = accountServiceBaseUrl()
  if (baseUrl === undefined) throw new Error('账号服务未配置：请设置 MCU_ACCOUNT_API_BASE。')
  accountClient = new AccountClient({ baseUrl, tokenStore: accountTokenStore })
  return accountClient
}

function readLocalDshTheme() {
  return localDshTheme(themePreferencesOf(readPreferences(appPaths.home)), nativeTheme.shouldUseDarkColors)
}
const lifecycleDirectory = process.env.MCU_TEST_LIFECYCLE_DIR?.trim()
const diagnosticDirectory = e2e && lifecycleDirectory !== undefined && lifecycleDirectory !== ''
  ? lifecycleDirectory
  : appPaths.logsDir
const diagnostic = createLifecycleDiagnostics(diagnosticDirectory)
diagnostic('main.start')
if (configuredWorkspaceRoot === undefined || configuredWorkspaceRoot.trim() === '') {
  diagnostic('workspace.default-root', { reason: app.isPackaged ? 'documents' : 'cwd' })
}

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
const hostEntry = e2e && process.env.MCU_HOST_ENTRY !== undefined
  ? process.env.MCU_HOST_ENTRY
  : require.resolve('@mcustudio/desktop-host/process')

let viewRevision = 0
let window: InstanceType<typeof BrowserWindow> | undefined
// 模型配置统一走 Pi 原生目录（~/.pi/agent/auth.json / models.json）与工作区 config/model.json；
// 不再有 Command Go 专用默认路由或加密凭据旁路。
let cachedApiKey = process.env.MCU_MODEL_API_KEY ?? ''

function credentialFile(root: string): string {
  const digest = createHash('sha256').update(root, 'utf8').digest('hex').slice(0, 32)
  return join(appPaths.credentialsDir, `${digest}.bin`)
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
const userTerminals = new UserTerminals(() => readPreferences(appPaths.home))
/** DSH 工作区与会话使用同一个本机登记表。 */
let localWorkspaces: LocalWorkspaces | undefined
function workspaceRegistry(): LocalWorkspaces {
  return localWorkspaces ??= new LocalWorkspaces(appPaths.workspacesIndex, workspace.root)
}

function persistedWorkspaceId(root: string): string {
  // 解析时重新核对登记目标；junction 在运行期间改指时移除旧登记并使用新目标身份。
  return workspaceRegistry().currentIdForPath(root)
}

/** 只读/列表读取：始终使用新状态根，不回退旧 `.mcu-desktop`。 */
function readableStateRoot(workspaceId: string): string {
  return readableWorkspaceStateRoot({ paths: appPaths, workspaceId })
}
let quitConfirmed = false
let quitting: Promise<boolean> | undefined
let dataMaintenance = false
/** 数据已发布但应用尚未重启：继续禁止写入，但允许正常退出。 */
let dataRestartPending = false
/** 工程窗与首页的登记表；窗口本身由 main 持有，登记表只做身份与去重。 */
const projectWindows = new ProjectWindowRegistry()
const lastWindowSessions = new Map<string, string>()
const windowsById = new Map<string, InstanceType<typeof BrowserWindow>>()
const workspace = new WorkspaceRuntime(initialRoot, windowId => {
  const target = windowsById.get(windowId)
  return target !== undefined && !target.isDestroyed() && target.isFocused()
}, windowId => { void resumeDshProject(windowId) })

let homeWindow: InstanceType<typeof BrowserWindow> | undefined
/** 工程根持久化：重启后仍能把操作记录落回原工程。 */
const projectRoots = new Set<string>()
/** 退出流程开始后不再接收新的操作（同时管接收与派发闸口）。 */
let acceptingOperations = true
/** Playwright 门禁与冒烟仍按单窗旧行为跑：它们依赖「关窗即退出」，不在本切片改。 */
const shellWiring = !e2e && !smoke

const shell = new ShellLifecycle({
  windows: projectWindows,
  ensureHome: () => localDsh ? showStudioWindow() : showHomeWindow(),
  confirmProjectWindowClose: input => confirmCloseProjectWindow(input),
  listProjectPending: projectRoot => collectPending({ projectRoot }),
  listAllPending: () => collectPending({ all: true }),
  stopProjectOperations: items => stopProjectOperations(items),
  stopOperations: items => stopForExit(items),
  projectReleaseEvidence: (root, items) => collectProjectReleaseEvidence(root, items),
  exitReleaseEvidence: () => collectExitReleaseEvidence(),
  confirmQuit: input => confirmExplicitQuit(input),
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
    if (acceptingOperations || dataRestartPending) return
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
  const { client } = workspace.current()
  const view = client.view()
  const hostProjectKey = workspace.bindingFor(client)?.projectKey
  for (const [id, candidate] of windowsById) {
    if (candidate.isDestroyed() || projectWindows.isHomeWindow(id)) continue
    const visible = localDsh ? projectHostView(view, hostProjectKey, projectWindows.window(id)?.projectKey) : view
    const coding = visible.snapshot?.coding
    if (localDsh && coding !== undefined) lastWindowSessions.set(id, coding.sessionId)
    candidate.webContents.send('desktop:view', visible)
  }
}

function selectSessionInWindow(windowId: string, workspaceId: string, sessionId: string, replacing?: string): void {
  const target = windowsById.get(windowId)
  if (target !== undefined && !target.isDestroyed()) target.webContents.send('desktop:dsh-select-session', `${workspaceId}:${sessionId}`, replacing)
}

function pushWorkspaceCatalogChange(): void {
  for (const candidate of windowsById.values()) {
    if (candidate.isDestroyed() || projectWindows.isHomeWindow(idOf(candidate))) continue
    candidate.webContents.send('desktop:dsh-workspace-catalog-changed')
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

/** Windows DSH 模式用 40 DIP 自绘标题栏，隐藏 Electron 默认菜单行；快捷键仍由隐藏菜单注册。 */
function installWindowsApplicationMenu(): void {
  if (process.platform !== 'win32') return
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'toggleDevTools', visible: false },
    { role: 'toggleDevTools', visible: false, accelerator: 'F12' },
  ]))
}

/** MCP 配置优先环境变量；Coding 模式默认使用 stateRoot/mcp.json（文件缺失时 Host 视为未配置）。 */
function mcpConfigPathFor(stateRoot: string, mode: SessionMode): string | undefined {
  const configured = optionalAbsolutePath('MCU_MCP_CONFIG', process.env.MCU_MCP_CONFIG)
  if (configured !== undefined) return configured
  return mode === 'coding' ? join(stateRoot, 'mcp.json') : undefined
}

function configuredPiAgentDir(): string | undefined {
  const configured = readPreferences(appPaths.home).uiEnvironment?.agentDir
  const fromEnv = process.env.MCU_PI_AGENT_DIR
  const legacy = process.env.PI_CODING_AGENT_DIR ? undefined : process.env.PI_AGENT_DIR
  const value = configured !== undefined && configured.trim() !== '' ? configured
    : fromEnv !== undefined && fromEnv.trim() !== '' ? fromEnv : legacy
  if (value !== undefined && !isAbsolute(value)) throw new Error('MCU_PI_AGENT_DIR must be an absolute path')
  return value
}

const pendingCodingActions = new WeakMap<HostClient, Set<CodingAction>>()

function createClient(mode: SessionMode, root: string, workspaceId?: string, targetSessionId?: string): HostClient {
  // Host 永远拿真实路径，不能拿 junction 别名：运行期间 junction 改指后，
  // 旧 Host 仍按原路径写状态，会把 A 的会话写到 B。
  const hostRoot = workspaceRealPath(root)
  assertWorkspaceRootAllowed(hostRoot)
  const boundWorkspaceId = workspaceId ?? persistedWorkspaceId(hostRoot)
  // 不做旧 workspace 状态迁移：新状态根从空开始，旧 .mcu-desktop 保留但不读写。
  const stateRoot = readableWorkspaceStateRoot({ paths: appPaths, workspaceId: boundWorkspaceId })
  const preferred = targetSessionId ?? process.env.MCU_SESSION_ID
  const startup = localDsh && mode === 'coding'
    ? codingStartupTarget(stateRoot, boundWorkspaceId, new Set(readSessionState(appPaths.home).archivedSessionIds), preferred)
    : { sessionId: preferred ?? lastSessionIdFor(stateRoot) ?? 'desktop-session' }
  const mcpConfigPath = mcpConfigPathFor(stateRoot, mode)
  const piAgentDir = configuredPiAgentDir()
  const packagedRg = app.isPackaged ? join(process.resourcesPath, 'rg.exe') : undefined
  const next = createHostClient({
    transport: createElectronHostTransport({
      entry: hostEntry,
      diagnostic,
      env: {
        ...process.env,
        ...(packagedRg === undefined || !existsSync(packagedRg) ? {} : { MCU_RG_PATH: packagedRg }),
        MCU_SESSION_MODE: mode,
        // Host 使用 Main 持久化的 workspace ID，不在 Host 内重新推断。
        MCU_WORKSPACE_ID: boundWorkspaceId,
        MCU_STATE_ROOT: stateRoot,
        // 用户级偏好目录：Host 只读，Main 是唯一写入者（见 preferences.ts）。
        MCU_PREFERENCE_DIR: appPaths.home,
        MCU_EMBEDDED_SKILLS_ROOT: app.isPackaged ? join(process.resourcesPath, 'embeddedskills') : '',
        ...(app.isPackaged ? { MCU_KNOWLEDGE_REVIEWS: '' } : {}),
        ...(piAgentDir === undefined ? {} : { MCU_PI_AGENT_DIR: piAgentDir }),
        MCU_EVIDENCE_KEY_DIR: appPaths.evidenceKeyDir,
        ...(mcpConfigPath === undefined ? {} : { MCU_MCP_CONFIG: mcpConfigPath }),
        ...(cachedApiKey === '' ? {} : { MCU_MODEL_API_KEY: cachedApiKey }),
        ...(demo ? { MCU_DESKTOP_DEMO: '1' } : {}),
        ...(localDsh ? { MCU_DESKTOP_DEMO: '', MCU_SANDBOX_MODE: process.env.MCU_SANDBOX_MODE === 'read-only' ? 'read-only' : 'workspace-write', MCU_MODEL_API_KEY: cachedApiKey } : {}),
      },
    }),
    workspaceRoot: hostRoot,
    ...startup,
    mode,
    nextViewRevision: () => ++viewRevision,
    onView: () => {
      if (workspace.client !== next) return
      if (!workspace.busy) pushView()
    },
  })
  // 绑定在创建时固定：Host 断线后 snapshot 不可用时，重启仍使用原工程身份。
  workspace.register(next, { root: hostRoot, projectKey: canonicalWorkspaceRoot(hostRoot), workspaceId: boundWorkspaceId, stateRoot, startupSessionId: startup.sessionId })
  return next
}

/** 当前 Host 创建时绑定的真实路径和 workspaceId；不依赖可能已断线的 snapshot。 */
function currentHostBinding(): HostBinding {
  const active = workspace.current()
  const bound = workspace.bindingFor(active.client)
  // 路径会在运行期间变化；缓存只固定身份，每次读取重新核对状态根归属。
  if (bound !== undefined) {
    return { ...bound, stateRoot: readableWorkspaceStateRoot({ paths: appPaths, workspaceId: bound.workspaceId }) }
  }
  const coding = active.client.snapshot()?.coding
  const root = coding?.workspaceRoot ?? workspaceRealPath(active.root)
  const workspaceId = coding?.workspaceId ?? persistedWorkspaceId(root)
  const stateRoot = readableWorkspaceStateRoot({ paths: appPaths, workspaceId })
  return { root, projectKey: canonicalWorkspaceRoot(root), workspaceId, stateRoot }
}

/** 重启 Host 必须重建客户端：createClient 会重新读取 uiEnvironment.agentDir。 */
function restartHostClient(): Promise<boolean> {
  if (!acceptingOperations) return Promise.resolve(false)
  const binding = currentHostBinding()
  return restartHostWithLock({
    owner: workspace.client,
    create: () => createClient(sessionMode, binding.root, binding.workspaceId),
    isBusy: () => workspace.busy,
    setBusy: busy => workspace.setBusy(busy),
    current: () => workspace.client,
    workspace: () => workspace.root,
    activeTasks,
    adopt: next => workspace.publish(next),
    onView: pushView,
  })
}

/** 退出前任务查询：查询失败按“无法确认”处理，仍要询问。 */
async function activeTasks(): Promise<{ tasks: { sessionId: string; runId: string; state: string }[]; known: boolean }> {
  try {
    return { tasks: [...(await workspace.client.activeTasks())], known: true }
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
  if (quitting !== undefined) return quitting
  const attempt = (async () => {
    if (!(await confirmQuit()) || workspace.busy) return false
    acceptingOperations = false
    const evidence = await collectExitReleaseEvidence()
    if (!evidence.known) {
      acceptingOperations = !dataRestartPending
      return false
    }
    quitConfirmed = true
    return true
  })()
  quitting = attempt
  try {
    return await attempt
  } finally {
    quitting = undefined
  }
}

function windowIdForSender(sender: Electron.WebContents): string | undefined {
  for (const [id, candidate] of windowsById) {
    if (!candidate.isDestroyed() && candidate.webContents === sender) return id
  }
  return undefined
}

function isStudioFrame(event: Electron.IpcMainInvokeEvent): boolean {
  return localDsh && window !== undefined && !window.isDestroyed()
    && window.webContents === event.sender && isLocalDshFrame(event, registeredFrame(event))
}

/** 根据已登记的 DSH 主框架确定工程归属。 */
function buildProjectForSender(event: Electron.IpcMainInvokeEvent): string | undefined {
  if (!isStudioFrame(event)) return undefined
  const windowId = windowIdForSender(event.sender)
  return windowId === undefined ? undefined : projectWindows.projectRootForWindow(windowId)
}

/** 操作 Host 的请求/回执；失败或超时都抛错，由调用方标记为 unknown。 */
type PendingScope = { projectRoot: string } | { all: true }

function activeCodingTurn(owner: HostClient): PendingAgentTurn | undefined {
  const hostInstanceId = owner.instanceId
  const coding = owner.snapshot()?.coding
  if (hostInstanceId === undefined || coding?.activeTurnId === undefined) return undefined
  return { hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId, turnId: coding.activeTurnId }
}

async function collectCodingPending(scope: PendingScope, options: { ignoreBusy?: boolean } = {}): Promise<PendingSnapshot> {
  const { client: owner, root } = workspace.current()
  if ('projectRoot' in scope && projectIdForRoot(scope.projectRoot) !== projectIdForRoot(root)) return { known: true, items: [] }
  const hostInstanceId = owner.instanceId
  const turn = activeCodingTurn(owner)
  try {
    const tasks = await owner.activeTasks()
    if (workspace.client !== owner || owner.instanceId !== hostInstanceId || (!options.ignoreBusy && workspace.busy)) return { known: false, items: [] }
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
    return { known: workspace.client === owner && (options.ignoreBusy === true || !workspace.busy) && owner.instanceId === undefined && !owner.connected, items: [] }
  }
}

async function collectPending(scope: PendingScope): Promise<PendingSnapshot> {
  return collectCodingPending(scope)
}

/** 记住工程根，重启后仍能把操作记录归回原工程。 */
function rememberProjectRoot(projectRoot: string): void {
  const resolvedRoot = canonicalWorkspaceRoot(projectRoot)
  if ([...projectRoots].some(candidate => sameWorkspace(candidate, resolvedRoot))) return
  projectRoots.add(resolvedRoot)
  try {
    writeFileSync(appPaths.projectRootsIndex, JSON.stringify([...projectRoots], null, 2))
  } catch (error) {
    diagnostic('project.roots-write-failed', diagnosticError(error))
  }
}

function loadProjectRoots(): void {
  try {
    const file = appPaths.projectRootsIndex
    if (!existsSync(file)) return
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (!Array.isArray(parsed)) return
    for (const entry of parsed) {
      if (typeof entry !== 'string' || entry.trim() === '') continue
      projectRoots.add(canonicalWorkspaceRoot(entry))
    }
  } catch (error) {
    diagnostic('project.roots-read-failed', diagnosticError(error))
  }
}

/**
 * 只停止该工程确认过的项：先核对归属与会话/轮次，验证通过后才动 Agent。
 * 任何一项无法核实就整体拒绝。
 */
async function stopProjectOperations(items: readonly PendingOperation[]): Promise<void> {
  const owner = workspace.client
  const plan = planProjectCancellation(items, { workspaceRoot: workspace.root, turn: activeCodingTurn(owner) })
  if (!plan.ok) {
    diagnostic('shell.close.cancel-rejected', { reason: plan.reason, operation: plan.operationId })
    throw new Error(plan.error)
  }
  if (plan.turn !== undefined) {
    const { turnId, ...context } = plan.turn
    await owner.call('codingAction', { kind: 'abort', context, turnId })
  }
}

async function stopForExit(_items: readonly PendingOperation[]): Promise<void> {
  if (workspace.busy) throw new Error('工作区正在切换，请完成后重试退出')
  const owner = workspace.client
  const turn = activeCodingTurn(owner)
  if (turn === undefined) return
  const { turnId, ...context } = turn
  await owner.call('codingAction', { kind: 'abort', context, turnId })
}

/** 工程关闭只核对本工程是否还有未完成项。 */
async function collectProjectReleaseEvidence(projectRoot: string, _items: readonly PendingOperation[]): Promise<ReleaseEvidence> {
  const pending = await collectPending({ projectRoot })
  const blocking = pending.items.filter(item => item.blocking !== false).map(item => item.operationId)
  return { known: pending.known, jobsActive: 0, hostRunning: false, unresolved: blocking }
}

/** 退出前停止 Coding Host，并核对不再有未完成项。 */
async function collectExitReleaseEvidence(): Promise<ReleaseEvidence> {
  try {
    await waitForPendingHostExits()
    await workspace.client.shutdownForExit()
    userTerminals.dispose()
  } catch (error) {
    diagnostic('shell.exit-shutdown-failed', diagnosticError(error))
    return { known: false, jobsActive: 0, hostRunning: false, unresolved: [] }
  }
  return { known: true, jobsActive: 0, hostRunning: false, unresolved: [] }
}

function toOperationView(item: PendingOperation): HomeOperationView {
  return { operationId: item.operationId, shortId: `#${item.operationId.replace(/^op-/u, '').slice(0, 8)}`, phase: item.phase }
}

function homeWindowModel(pending: PendingSnapshot): {
  generatedAt: string
  projects: { root: string; operations: HomeOperationView[] }[]
} {
  const known = projectWindows.knownProjects()
  const projects = known.length === 0
    ? [{ root: workspace.root, operations: pending.items.map(toOperationView) }]
    : known.map(project => ({
      root: project.root,
      operations: pending.items.filter(item => item.projectRoot === project.root).map(toOperationView),
    }))
  return {
    generatedAt: new Date().toISOString(),
    projects,
  }
}

function describePending(item: PendingOperation): string {
  const label = item.kind === 'agent' ? 'Agent 轮次' : item.kind === 'approval' ? '待确认动作' : '操作'
  return `${label} ${item.operationId} · ${item.phase}`
}

/**
 * 关闭最后一个工程窗前确认：
 * - 只有后台操作：可以「关闭窗口，操作继续」；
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
    buttons: input.pending.known ? ['保留窗口', '关闭窗口，操作继续'] : ['保留窗口', '仍然关闭（不停止）'],
    defaultId: 0,
    cancelId: 0,
    title,
    message: input.pending.known ? '关闭窗口不会停止这些操作，后台任务会继续。' : '关闭后无法核对未完成的操作。',
    detail: detail.join('\n'),
  }
  const choice = owner === undefined ? dialog.showMessageBoxSync(options) : dialog.showMessageBoxSync(owner, options)
  diagnostic('window.close.confirm', { accepted: choice === 1 })
  return choice === 1 ? 'close' : 'keep'
}

/** 显式退出确认：返回等待不停止任何东西。 */
async function confirmExplicitQuit(input: { known: boolean; items: readonly PendingOperation[] }): Promise<'return' | 'stop'> {
  const detail = input.items.map(item => `${item.projectRoot} · ${describePending(item)}`)
  if (!input.known) detail.push('无法确认 Agent 状态，未完成清单可能不完整')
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
  return instance === workspace.client.instanceId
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
  // 同一工程只保留一个窗口；重复打开只聚焦原窗口，不再新建。
  const existingId = shellWiring ? projectWindows.windowForProject(workspace.root) : undefined
  if (existingId !== undefined) {
    const existing = windowsById.get(existingId)
    if (existing !== undefined && !existing.isDestroyed()) {
      focusWindowById(existingId)
      return existing
    }
  }
  const windowId = randomUUID()
  const theme = localDsh ? readLocalDshTheme() : undefined
  const created = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 860,
    minHeight: 560,
    show: false,
    backgroundColor: theme?.backgroundColor ?? '#f6f7f9',
    title: 'McuStudio Harness',
    ...(localDsh && process.platform === 'win32' ? {
      titleBarStyle: 'hidden' as const,
      titleBarOverlay: {
        height: WINDOWS_TITLEBAR_HEIGHT,
        color: theme?.dark ? '#1b1b1c' : '#f9fafb',
        symbolColor: theme?.dark ? '#f9fafb' : '#0f1115',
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
          ...(!e2e ? ['--mcu-studio-shell'] : []),
        ] } : {}),
    },
  })

  windowsById.set(windowId, created)
  if (shellWiring || localDsh) {
    shell.openProjectWindow(workspace.root, windowId)
    rememberProjectRoot(workspace.root)
  }
  if (localDsh) created.on('focus', () => workspace.requestFocusResume(windowId))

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
  if ((!localDsh || !e2e) && !hiddenWindow) created.once('ready-to-show', () => created.show())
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
    // DSH 主窗口关闭时先核对待处置操作和资源释放。
    if (localDsh) {
      void shell.requestQuit()
      return
    }
    // 工程窗关闭只移除窗口映射与订阅；Host 与操作记录都不动。
    void shell.closeProjectWindow(windowId, projectWindows.projectRootForWindow(windowId) ?? workspace.root).then((outcome) => {
      if (outcome === 'closed' && !created.isDestroyed()) created.destroy()
    })
  })
  created.on('closed', () => {
    diagnostic('window.closed')
    windowsById.delete(windowId)
    lastWindowSessions.delete(windowId)
    projectWindows.detach(windowId)
    if (window === created) window = undefined
  })

  if (localDsh) void created.loadURL(localDshEntry)
  else void created.loadFile(join(here, '..', 'renderer-dist', 'index.html'))
  return created
}
/** 切换工程期间关闭会创建新窗口/新会话的入口，避免旧根登记后 client 已被替换。 */
function switchingWorkspace(): boolean {
  return workspace.busy
}

/** 有未完成确认时不能替换活动 Host。 */
async function assertNoPendingBuildSwitch(projectRoot: string): Promise<void> {
  if ((workspace.client.snapshot()?.pending?.length ?? 0) > 0) {
    throw new Error('当前会话仍有待处理确认，不能切换工程')
  }
  const pending = await collectCodingPending({ projectRoot }, { ignoreBusy: true })
  if (!pending.known) throw new Error('无法核对当前工程状态，不能切换工程')
  if (pending.items.length > 0) throw new Error('当前工程仍有未完成操作，请先处理后再切换')
}

/** One Coding Host serves the focused project; dormant windows keep their registered roots. */
async function resumeDshProject(windowId: string): Promise<void> {
  const root = projectWindows.projectRootForWindow(windowId)
  const target = windowsById.get(windowId)
  if (!acceptingOperations || dataMaintenance || dataRestartPending || workspace.busy || root === undefined
    || sameWorkspace(workspace.root, root) || target === undefined || target.isDestroyed()) return
  const active = workspace.current()
  const stillFocused = () => acceptingOperations && !target.isDestroyed() && target.isFocused()
    && workspace.current() === active && projectWindows.projectRootForWindow(windowId) === root
  workspace.setBusy(true)
  try {
    await assertNoPendingBuildSwitch(active.root)
    await waitForPendingHostExits()
    if (!stillFocused()) return
    assertWorkspaceRootAllowed(root)
    const id = persistedWorkspaceId(root)
    const next = await startReplacementHost(active.client, createClient('coding', root, id, lastWindowSessions.get(windowId)), stillFocused)
    workspace.publish(next, root)
    pushView()
    const coding = next.snapshot()?.coding
    if (coding !== undefined) selectSessionInWindow(windowId, coding.workspaceId, coding.sessionId)
  } catch (error) {
    if (error instanceof WorkspaceBootError && error.reason === 'superseded') return
    diagnostic('workspace.resume-failed', diagnosticError(error))
  } finally {
    workspace.setBusy(false)
  }
}

async function showStudioWindow(): Promise<boolean> {
  if (window === undefined || window.isDestroyed()) window = createWindow()
  else {
    window.show()
    focusWindowById(idOf(window))
  }
  return true
}

/** 打开或聚焦唯一首页；返回 false 表示打不开，调用方必须保留现场。 */
async function showHomeWindow(): Promise<boolean> {
  try {
    const pending = await collectPending({ all: true })
    const url = `data:text/html;charset=utf-8,${encodeURIComponent(renderHomeHtml(homeWindowModel(pending)))}`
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
      const projectWindow = projectWindows.windowForProject(workspace.root)
      const home = projectWindows.homeWindowId()
      const anyProject = projectWindows.projectWindowIds()[0]
      const target = projectWindow ?? home ?? anyProject
      if (target !== undefined) focusWindowById(target)
      return
    }
    if (window === undefined) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })

  workspace.publish(createClient(sessionMode, initialHostRoot))

  ipcMain.handle('desktop:get-view', (event) => {
    if (localDsh && !isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
    const { client } = workspace.current()
    const view = client.view()
    const id = localDsh ? windowIdForSender(event.sender) : undefined
    return id === undefined ? view : projectHostView(view, workspace.bindingFor(client)?.projectKey, projectWindows.window(id)?.projectKey)
  })

  ipcMain.handle('desktop:list-fonts', (event) => {
    if (localDsh && !isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
    return listInstalledFontFamilies()
  })

  if (localDsh) {
    let configuringModel = false
    const requireAccountFrame = (event: Electron.IpcMainInvokeEvent): AccountClient => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      return accountService()
    }
    const requireAccountObject = <T>(input: unknown): T => {
      if (typeof input !== 'object' || input === null) throw new Error('账号请求格式无效')
      return input as T
    }
    ipcMain.handle('desktop:account-state', async event => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      if (accountServiceBaseUrl() === undefined) return { authenticated: false, problem: '账号服务未配置' }
      return accountService().state()
    })
    ipcMain.handle('desktop:account-login', async (event, input: unknown) =>
      requireAccountFrame(event).login(requireAccountObject<AccountLoginInput>(input)))
    ipcMain.handle('desktop:account-register', async (event, input: unknown) =>
      requireAccountFrame(event).register(requireAccountObject<AccountRegisterInput>(input)))
    ipcMain.handle('desktop:account-send-mail-code', async (event, input: unknown) =>
      requireAccountFrame(event).sendMailCode(requireAccountObject<AccountMailCodeInput>(input)))
    ipcMain.handle('desktop:account-valid-email', async (event, input: unknown) =>
      requireAccountFrame(event).validEmailCode(requireAccountObject<AccountEmailCodeInput>(input)))
    ipcMain.handle('desktop:account-forget-password', async (event, input: unknown) =>
      requireAccountFrame(event).forgetPassword(requireAccountObject<AccountResetPasswordInput>(input)))
    ipcMain.handle('desktop:account-update-password', async (event, input: unknown) =>
      requireAccountFrame(event).updatePassword(requireAccountObject<AccountChangePasswordInput>(input)))
    ipcMain.handle('desktop:account-logout', async event => requireAccountFrame(event).logout())
    ipcMain.handle('desktop:dsh-terminal', async (event, payload: unknown) => {
      if (workspace.busy || !isLocalDshFrame(event, registeredFrame(event))) throw new Error('Inactive terminal frame')
      const owner = workspace.client
      const coding = owner.snapshot()?.coding
      if (coding === undefined || typeof payload !== 'object' || payload === null
        || (payload as Record<string, unknown>)['workspaceId'] !== coding.workspaceId) throw new Error('Inactive terminal workspace')
      const request = payload as Record<string, unknown>
      if (request['kind'] === 'resolveLocation') {
        const frame = event.senderFrame
        const windowId = windowIdForSender(event.sender)
        const windowRecord = windowId === undefined ? undefined : projectWindows.window(windowId)
        const hostInstanceId = owner.instanceId
        if (frame === null || windowId === undefined || windowRecord?.projectKey === undefined || hostInstanceId === undefined
          || request['sessionId'] !== coding.sessionId || request['hostInstanceId'] !== hostInstanceId) return undefined
        const context = { hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId }
        const authorized = () => acceptingOperations && !dataMaintenance && !dataRestartPending && !workspace.busy
          && workspace.client === owner && matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, context)
          && !frame.isDestroyed() && event.senderFrame === frame && isLocalDshFrame(event, registeredFrame(event))
          && projectWindows.window(windowId) === windowRecord
        if (!authorized()) return undefined
        const { path: registeredPath } = registry().resolveAny(coding.workspaceId)
        const root = workspaceRealPath(registeredPath)
        assertWorkspaceRootAllowed(root)
        if (canonicalWorkspaceRoot(root) !== windowRecord.projectKey || !sameWorkspace(root, coding.workspaceRoot)) return undefined
        const path = await userTerminals.invoke(coding.workspaceRoot, coding.sessionId, request, registeredPath)
        if (typeof path === 'string' && authorized() && registry().resolveAny(coding.workspaceId).path === registeredPath
          && workspaceRealPath(registeredPath) === root) return path
        return undefined
      }
      return userTerminals.invoke(coding.workspaceRoot, coding.sessionId, payload)
    })
    let workspaces: LocalWorkspaces | undefined
    const registry = () => workspaces ??= workspaceRegistry()
    // The DSH renderer persists its selected session in localStorage; a stale blank
    // desktop-session there must not hide every older conversation on restart.
    ipcMain.on('desktop:dsh-initial-selection', (event) => {
      if (!isLocalDshFrame(event, registeredFrame(event))) { event.returnValue = undefined; return }
      try {
        const workspaceId = persistedWorkspaceId(workspace.root)
        const stateRoot = readableWorkspaceStateRoot({ paths: appPaths, workspaceId })
        const sessionId = bestHistoricalSessionId([{ workspaceId, path: workspace.root, stateRoot }],
          new Set(readSessionState(dataRoot).archivedSessionIds))
        event.returnValue = { workspaceId, sessionId }
      } catch {
        event.returnValue = undefined
      }
    })
    // A saved DSH selection can outlive its workspace data or registration. Clear it
    // before DSH restores a Session that no longer has history to read.
    ipcMain.on('desktop:dsh-validate-selection', (event, sessionId: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event)) || typeof sessionId !== 'string') { event.returnValue = false; return }
      const separator = sessionId.indexOf(':')
      if (separator <= 0 || separator === sessionId.length - 1) { event.returnValue = false; return }
      const workspaceId = sessionId.slice(0, separator)
      const localSessionId = sessionId.slice(separator + 1)
      const active = workspace.client.snapshot()?.coding
      if (active?.workspaceId === workspaceId && active.sessionId === localSessionId) { event.returnValue = true; return }
      try {
        registry().resolveAny(workspaceId)
        event.returnValue = readCodingSessionEntries(readableStateRoot(workspaceId)).some(row => row.id === localSessionId)
      } catch {
        event.returnValue = false
      }
    })
    const fileContext = (payload: unknown) => workspaceCodingContext(workspace.client, payload)
    /** 原生打开只认当前登记工作区或未分组会话根：允许从其他工作区的会话行打开其目录，但路径仍由该根校验。 */
    const nativeContext = (payload: unknown) => {
      const input = parseHostParams('codingAction', { kind: 'createSession', context: payload })
      if (!input.ok) throw new Error('Inactive native context')
      const entry = registry().resolveAny(input.value.context.workspaceId)
      return { context: input.value.context, root: entry.path }
    }
    const nativeOpen = new NativeOpen(app, electron.shell)
    const dataRoot = appPaths.home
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
    const confirmDataAction = async (title: string, message: string, detail: string, confirmLabel: string): Promise<boolean> => {
      if (window === undefined) return false
      const result = await dialog.showMessageBox(window, {
        type: 'warning', title, message, detail,
        buttons: ['取消', confirmLabel], defaultId: 0, cancelId: 0, noLink: true,
      })
      return result.response === 1
    }
    const draftKeyExpression = DSH_DRAFT_KEY.toString()
    const readDshDrafts = async (): Promise<Record<string, string>> => {
      if (window === undefined || window.isDestroyed()) return {}
      const value: unknown = await window.webContents.executeJavaScript(
        `(() => { const isDraft = ${draftKeyExpression}; const out = {}; for (let i = 0; i < localStorage.length; i++) { const key = localStorage.key(i); if (key && isDraft.test(key)) { const text = localStorage.getItem(key); if (typeof text === 'string') out[key] = text } } return out })()`, true)
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
      const drafts: Record<string, string> = {}
      let count = 0
      for (const [key, text] of Object.entries(value)) {
        if (!DSH_DRAFT_KEY.test(key) || typeof text !== 'string' || text.length > 1024 * 1024) continue
        drafts[key] = text
        if (++count >= MAX_DSH_DRAFTS) break
      }
      return drafts
    }
    const draftBytes = (drafts: Readonly<Record<string, string>>): number =>
      Object.entries(drafts).reduce((total, [key, text]) => total + Buffer.byteLength(key) + Buffer.byteLength(text), 0)
    const replaceDshDrafts = async (drafts: Readonly<Record<string, string>>): Promise<void> => {
      if (window === undefined || window.isDestroyed()) throw new Error('草稿窗口不可用。')
      for (const [key, text] of Object.entries(drafts)) {
        if (!DSH_DRAFT_KEY.test(key) || typeof text !== 'string' || text.length > 1024 * 1024) throw new Error('导入的输入框草稿无效。')
      }
      const serialized = JSON.stringify(drafts)
      await window.webContents.executeJavaScript(
        `(() => { const isDraft = ${draftKeyExpression}; const drafts = ${serialized}; for (let i = localStorage.length - 1; i >= 0; i--) { const key = localStorage.key(i); if (key && isDraft.test(key)) localStorage.removeItem(key) } for (const [key, text] of Object.entries(drafts)) localStorage.setItem(key, text) })()`, true)
    }
    const writeDshDrafts = async (drafts: Readonly<Record<string, string>>, previous: Readonly<Record<string, string>>): Promise<void> => {
      try {
        await replaceDshDrafts(drafts)
      } catch (error) {
        let restored = false
        try { await replaceDshDrafts(previous); restored = true } catch { /* 恢复失败时由错误消息明确报告。 */ }
        throw new Error(`输入框草稿写回失败（${error instanceof Error ? error.message : String(error)}）；${restored ? '已恢复原草稿' : '原草稿恢复失败'}。`)
      }
    }
    const assertDataWritable = (): void => {
      if (dataMaintenance || dataRestartPending) throw new Error('应用数据正在维护或等待重启，请重启应用后再操作。')
    }
    const dataStorageBusy = (): boolean => !acceptingOperations || workspace.busy || dataMaintenance || dataRestartPending
    const requireRestartAfterDataChange = (): void => {
      dataRestartPending = true
      acceptingOperations = false
      dataMaintenance = false
      workspace.setBusy(false)
      pushView()
    }
    const stopHostForDataChange = async (): Promise<void> => {
      if (dataStorageBusy()) {
        throw new Error('工作区或数据维护正在进行，请稍后重试。')
      }
      workspace.setBusy(true)
      dataMaintenance = true
      let shutdownRequested = false
      try {
        await waitForPendingHostExits()
        const owner = workspace.client
        // connected 只在握手完成后为 true；必须等启动/握手结算，不能把“正在启动”当成“没有 Host”。
        await owner.waitForStart()
        if (owner.pid !== undefined || owner.connected) {
          const { tasks, known } = await activeTasks()
          if (!known) throw new Error('无法确认 Host 任务状态，已取消数据操作。')
          if (tasks.length > 0) throw new Error('请先停止运行中的任务，再进行数据操作。')
          shutdownRequested = true
          await owner.shutdownForExit()
          if (workspace.client !== owner || owner.pid !== undefined || owner.connected) throw new Error('Host 未确认退出，已取消数据操作。')
        }
        acceptingOperations = false
      } catch (error) {
        workspace.setBusy(false)
        dataMaintenance = false
        if (shutdownRequested) {
          requireRestartAfterDataChange()
          const reason = error instanceof Error ? error.message : String(error)
          throw new Error(`Host 停机失败，已取消数据操作。请重启应用后重试。原因：${reason}`, { cause: error })
        }
        throw error
      }
    }
    const settingsDocument = new SettingsDocument(dataRoot, file => electron.shell.openPath(file), confirmFullAccess, process.env.MCU_SANDBOX_MODE === 'read-only')
    ipcMain.handle('desktop:dsh-settings-document', (event, request: unknown) => {
      assertDataWritable()
      return settingsDocument.handle(request, () => isLocalDshFrame(event, registeredFrame(event)),
        () => !dataMaintenance && !dataRestartPending)
    })
    ipcMain.handle('desktop:dsh-coding-query', async (event, payload: unknown) => {
      const query = codingQueryAt(payload, 'query')
      const owner = workspace.client
      const current = () => workspace.client === owner && isLocalDshFrame(event, registeredFrame(event))
        && matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, query.context)
      const parsed = await queryWhileCurrent(current, async () => {
        if (query.kind === 'skills' || query.kind === 'recordContent'
          || (query.kind === 'history' && query.workspaceId === undefined)) {
          return codingQueryResultAt(await owner.call('codingQuery', query))
        }
        let rows: ReturnType<LocalWorkspaces['list']>
        if (query.kind === 'history' && query.workspaceId !== undefined) {
          // An explicitly addressed detached workspace can still appear in the history list.
          // Search and reference discovery continue to use only registered workspaces.
          try { rows = [registry().resolveAny(query.workspaceId)] }
          catch { rows = [] }
        } else rows = registry().list()
        const workspaces: CodingQueryWorkspace[] = queryWorkspaces(rows, readableStateRoot,
          (workspaceId, error) => {
            // 单个异常状态根只让所属工程不可查询，不能中断其它工程的结果。
            diagnostic('coding-query.workspace-skipped', {
              workspaceId,
              reason: (error instanceof Error ? error.message : String(error)).slice(0, 300),
            })
          })
        if (query.kind !== 'history' && !workspaces.some(row => row.workspaceId === query.context.workspaceId)) {
          const active = owner.snapshot()?.coding
          if (active !== undefined) {
            try {
              workspaces.push({
                workspaceId: active.workspaceId,
                workspaceName: active.workspaceRoot.split(/[\\/]/u).filter(Boolean).at(-1) ?? active.workspaceId,
                workspaceRoot: active.workspaceRoot,
                stateRoot: currentHostBinding().stateRoot,
              })
            } catch (error) {
              diagnostic('coding-query.workspace-skipped', {
                workspaceId: active.workspaceId,
                reason: (error instanceof Error ? error.message : String(error)).slice(0, 300),
              })
            }
          }
        }
        return codingQueryResultAt(await queryCodingSessions(workspaces, query))
      })
      if (parsed.kind === 'referenceCandidates') return { ...parsed, items: parsed.items.map(row => {
        const label = row.title.replace(/[\]\r\n]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 128) || 'Session'
        return { ...row, mention: `@[${label}](dsh-session:${row.workspaceId}:${row.sessionId})` }
      }) }
      return parsed
    })
    ipcMain.handle('desktop:dsh-coding-changes', async event => {
      const owner = workspace.client
      const context = owner.snapshot()?.coding
      const hostInstanceId = owner.instanceId
      if (!isLocalDshFrame(event, registeredFrame(event)) || context === undefined || hostInstanceId === undefined) throw new Error('Coding changes unavailable')
      const actionContext = { hostInstanceId, workspaceId: context.workspaceId, sessionId: context.sessionId }
      const result = await owner.call('codingChanges', actionContext)
      if (workspace.client !== owner || !isLocalDshFrame(event, registeredFrame(event))
        || !matchesCodingContext(hostInstanceId, owner.snapshot()?.coding, actionContext)) throw new Error('Coding changes context changed')
      return result
    })
    const readTurnChanges = async <M extends 'codingTurnChangesList' | 'codingTurnChangesSummary' | 'codingTurnChangesDiff'>(
      event: Electron.IpcMainInvokeEvent, method: M, request: unknown,
    ) => {
      const owner = workspace.client
      const input = parseHostParams(method, request)
      if (!input.ok) return undefined
      const active = () => !workspace.busy && workspace.client === owner && isLocalDshFrame(event, registeredFrame(event))
        && matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, input.value)
      if (!active()) return undefined
      const result = await owner.call(method, input.value)
      return active() ? result : undefined
    }
    ipcMain.handle('desktop:dsh-turn-changes-list', (event, request: unknown) =>
      readTurnChanges(event, 'codingTurnChangesList', request))
    ipcMain.handle('desktop:dsh-turn-changes-summary', (event, request: unknown) =>
      readTurnChanges(event, 'codingTurnChangesSummary', request))
    ipcMain.handle('desktop:dsh-turn-changes-diff', (event, request: unknown) =>
      readTurnChanges(event, 'codingTurnChangesDiff', request))
    ipcMain.handle('desktop:dsh-revert-changes', (event, request: unknown) =>
      revertCodingChanges(request, () => workspace.client, () => isLocalDshFrame(event, registeredFrame(event)), async preview => {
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
      }, () => !workspace.busy))
    ipcMain.handle('desktop:dsh-preferences', event => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      return readPreferences(dataRoot)
    })
    ipcMain.handle('desktop:dsh-set-developer-tools', (event, enabled: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event)) || typeof enabled !== 'boolean' || dataMaintenance || dataRestartPending) return false
      writePreferences(dataRoot, { ...readPreferences(dataRoot), developerToolsEnabled: enabled })
      return true
    })
    ipcMain.handle('desktop:dsh-set-default-permission', async (event, mode: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      if (dataMaintenance || dataRestartPending || (mode !== 'read-only' && mode !== 'workspace-write' && mode !== 'danger-full-access')) return false
      if (process.env.MCU_SANDBOX_MODE === 'read-only' && mode !== 'read-only') return false
      try {
        // 原版设置行已持有完全权限风险确认；这里只重读并覆盖本字段，避免二次弹窗。
        writePreferences(dataRoot, { ...readPreferences(dataRoot), defaultPermissionMode: mode })
        return true
      } catch {
        return false
      }
    })
    // 偏好命名空间补丁：只接受 locale/ui-theme/ui-conversation 的已知字段，逐字段校验后由 Main 单写者落盘。
    ipcMain.handle('desktop:dsh-set-preferences', (event, patch: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event)) || dataMaintenance || dataRestartPending) return false
      try {
        const next = validatePreferencesPatch(readPreferences(dataRoot), patch)
        if (next === undefined) return false
        writePreferences(dataRoot, next)
        return true
      } catch { return false }
    })
    ipcMain.handle('desktop:providers', async (event, request: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      assertDataWritable()
      if (typeof request !== 'object' || request === null) throw new Error('invalid provider request')
      return workspace.client.call('providers', request as import('@mcustudio/desktop-protocol').ProviderRequest)
    })
    ipcMain.handle('desktop:dsh-prompt-templates', async (event, request: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      assertDataWritable()
      const binding = currentHostBinding()
      const input = request as { op?: unknown; scope?: unknown } | null
      const mutating = input?.op === 'save' || input?.op === 'delete' || input?.op === 'install-starters'
      if (mutating && input?.scope === 'project') {
        if (workspace.busy) throw new Error('工程正在切换，请稍后重试。')
        const registered = registry().resolve(binding.workspaceId)
        if (canonicalWorkspaceRoot(registered.path) !== binding.projectKey) throw new Error('原消息所属工程已变化。')
      }
      const owner = workspace.client
      const response = handlePromptTemplateRequest(request, binding, { agentDir: configuredPiAgentDir(), preferenceRoot: appPaths.home })
      const coding = owner.snapshot()?.coding
      const hostInstanceId = owner.instanceId
      if (mutating && hostInstanceId !== undefined && coding?.workspaceId === binding.workspaceId && !workspace.busy) {
        // The saved file is already durable. Busy or replaced sessions refresh on the next template invocation.
        await owner.call('codingQuery', { kind: 'skills', refresh: true, context: {
          hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId,
        } }).catch(() => undefined)
      }
      return response
    })
    ipcMain.handle('desktop:dsh-notifications', (event, request: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      if (typeof request !== 'object' || request === null || Array.isArray(request)) throw new Error('invalid notification request')
      const input = request as Record<string, unknown>
      const preferences = { ...DEFAULT_NOTIFICATION_PREFERENCES, ...readPreferences(dataRoot).uiNotifications }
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
      const op = input['op']
      if (dataStorageBusy() && op !== 'status') throw new Error('MCP settings are unavailable')
      const owner = workspace.client
      const binding = currentHostBinding()
      const activeRoot = binding.root
      const configuredMcp = optionalAbsolutePath('MCU_MCP_CONFIG', process.env.MCU_MCP_CONFIG)
      const fileFor = (target: HostBinding): string => configuredMcp ?? join(target.stateRoot, 'mcp.json')
      const fileForCommit = (): string => {
        if (dataStorageBusy() || workspace.client !== owner || !isLocalDshFrame(event, registeredFrame(event))) {
          throw new Error('MCP settings are unavailable')
        }
        const current = currentHostBinding()
        if (current.workspaceId !== binding.workspaceId || current.root !== binding.root || current.stateRoot !== binding.stateRoot) {
          throw new Error('MCP workspace changed')
        }
        return fileFor(current)
      }
      const trustFile = appPaths.mcpTrustFile
      const workspaceId = binding.workspaceId
      const legacyWorkspaceId = workspaceLegacyId(activeRoot)
      const effective = (status: ReturnType<typeof readMcpSettings>) => ({
        ...status,
        override: configuredMcp !== undefined,
        servers: status.servers.map(server => ({ ...server,
          trusted: mcpServerTrusted(trustFile, workspaceId, server) || mcpServerTrusted(trustFile, legacyWorkspaceId, server) })),
      })
      switch (input['op']) {
        case 'status': {
          return { ...effective(readMcpSettings(fileFor(binding))), health: workspace.client.view().snapshot?.mcp ?? [] }
        }
        case 'save': {
          const parsed = parseMcpServer(input['server'])
          let server = parsed
          let trusted = server.trusted === true
          if (trusted) {
            trusted = await confirmMcpTrust(server)
            if (!trusted) server = { ...server, trusted: false }
          }
          // 信任确认是异步的；返回后重新解析并校验，不能沿用确认前的路径。
          const status = saveMcpServer(fileForCommit(), server)
          if (trusted) grantMcpTrust(trustFile, workspaceId, server)
          else {
            revokeMcpTrust(trustFile, workspaceId, server.id)
            if (legacyWorkspaceId !== workspaceId) revokeMcpTrust(trustFile, legacyWorkspaceId, server.id)
          }
          return { ...effective(status), health: workspace.client.view().snapshot?.mcp ?? [] }
        }
        case 'remove': {
          const serverId = String(input['id'] ?? '')
          const status = removeMcpServer(fileForCommit(), serverId)
          revokeMcpTrust(trustFile, workspaceId, serverId)
          if (legacyWorkspaceId !== workspaceId) revokeMcpTrust(trustFile, legacyWorkspaceId, serverId)
          return { ...effective(status), health: workspace.client.view().snapshot?.mcp ?? [] }
        }
        default: throw new Error('unknown MCP request')
      }
    })
    ipcMain.handle('desktop:dsh-data-storage', async (event, request: unknown) => {
      const assertDataStorageFrame = (): void => {
        if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Data storage is unavailable')
      }
      assertDataStorageFrame()
      if (typeof request !== 'object' || request === null || Array.isArray(request)) throw new Error('Invalid data storage request')
      const input = request as Record<string, unknown>
      const op = input['op']
      if (dataStorageBusy() && op !== 'status' && op !== 'open') {
        throw new Error('Data storage is unavailable')
      }
      const status = async () => {
        let drafts: Record<string, string> = {}
        try { drafts = await readDshDrafts() } catch { /* 草稿读取失败不影响目录占用。 */ }
        const workspaces = registry()
        return dataStorageStatus(appPaths, [
          ...workspaces.list(), ...workspaces.listDetached().map(entry => ({ ...entry, detached: true })),
        ], draftBytes(drafts))
      }
      switch (input['op']) {
        case 'status':
          return status()
        case 'open': {
          const problem = await electron.shell.openPath(appPaths.home)
          if (problem !== '') throw new Error(problem)
          return { opened: true }
        }
        case 'clear-cache':
          clearCache(appPaths)
          return status()
        case 'delete-workspace': {
          if (typeof input['workspaceId'] !== 'string') throw new Error('Invalid workspace deletion')
          const selected = registry().resolveAny(input['workspaceId'], { requireDirectory: false })
          if (!await confirmDataAction('删除工作区数据？', `删除“${selected.title}”的会话、输入框草稿、事件和授权？`,
            '工作区目录不会被删除；重新打开该工程将从空状态开始。此操作不可撤销。', '删除数据')) return { cancelled: true }
          if (dataStorageBusy()) throw new Error('工作区或数据维护正在进行，请稍后重试。')
          workspace.setBusy(true)
          dataMaintenance = true
          try {
            // 候选 Host 即使不在当前绑定中也必须确认退出后才能删除状态根。
            await waitForPendingHostExits()
            assertDataStorageFrame()
            // 确认期间可能切换工程；以维护锁内的重新解析结果为准。
            const entry = registry().resolveAny(input['workspaceId'], { requireDirectory: false })
            if (currentHostBinding().workspaceId === entry.workspaceId) throw new Error('请先切换到其他工作区，再删除当前工作区数据。')
            const result = deleteWorkspaceData(appPaths, entry)
            pushWorkspaceCatalogChange()
            pushView()
            try {
              await event.sender.executeJavaScript(workspaceDraftDeletionScript(entry), true)
            } catch (error) {
              throw new Error('工作区磁盘数据已删除，但输入框草稿未能清除。请重试删除。', { cause: error })
            }
            return { ...result, status: await status() }
          } finally {
            dataMaintenance = false
            workspace.setBusy(false)
          }
        }
        case 'export': {
          const stamp = new Date().toISOString().replace(/[:.]/gu, '-')
          const options = {
            title: '导出应用数据',
            defaultPath: join(app.getPath('documents'), `McuStudio-数据备份-${stamp}.zip`),
            filters: [{ name: 'ZIP 备份', extensions: ['zip'] }],
          }
          const selection = window === undefined ? await dialog.showSaveDialog(options) : await dialog.showSaveDialog(window, options)
          if (selection.canceled || selection.filePath === undefined) return { cancelled: true }
          if (dataStorageBusy()) throw new Error('Data storage is unavailable')
          workspace.setBusy(true)
          dataMaintenance = true
          try {
            await waitForPendingHostExits()
            let drafts: Record<string, string> = {}
            try { drafts = await readDshDrafts() } catch { /* 备份仍可导出不含草稿的数据。 */ }
            assertDataStorageFrame()
            return exportData(appPaths, selection.filePath, drafts)
          } finally {
            dataMaintenance = false
            workspace.setBusy(false)
          }
        }
        case 'import': {
          const options = {
            title: '导入应用数据', properties: ['openFile'] as Array<'openFile'>,
            filters: [{ name: 'ZIP 备份', extensions: ['zip'] }],
          }
          const selection = window === undefined ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(window, options)
          if (selection.canceled || selection.filePaths[0] === undefined) return { cancelled: true }
          if (!await confirmDataAction('导入应用数据？', '导入会替换当前会话、知识库、偏好和授权。',
            '导入前会自动把当前数据备份到应用数据根 backups/。权限、MCP 信任及工程资源授权需重新确认。完成后需要重启应用。', '导入并备份')) return { cancelled: true }
          assertDataStorageFrame()
          if (dataStorageBusy()) throw new Error('Data storage is unavailable')
          // 先完成归档校验，再取得独占窗口并停机；无效 ZIP 不能先关 Host。
          const prepared = prepareImport(appPaths, selection.filePaths[0])
          let applyStarted = false
          let maintenanceStarted = false
          try {
            await stopHostForDataChange()
            maintenanceStarted = true
            const currentDrafts = await readDshDrafts()
            assertDataStorageFrame()
            applyStarted = true
            const result = applyImport(appPaths, prepared, currentDrafts)
            try {
              await writeDshDrafts(result.drafts, currentDrafts)
            } catch (error) {
              throw new Error(`应用数据已导入，但输入框草稿未完全恢复：${error instanceof Error ? error.message : String(error)}。请重启应用后重新导入备份。`)
            }
            return result
          } finally {
            if (maintenanceStarted) requireRestartAfterDataChange()
            if (!applyStarted) {
              try { discardImport(prepared) } catch (error) { diagnostic('data-storage.discard-failed', diagnosticError(error)) }
            }
          }
        }
        case 'reset': {
          if (!await confirmDataAction('重置应用数据？', '删除会话、知识库、偏好、授权、凭据和缓存？',
            '重置前会备份当前数据并保留在 backups/。失败导入或删除留下的临时恢复目录会清除。Pi 的 ~/.pi/agent 凭据不受影响。完成后需要重启应用。', '重置并备份')) return { cancelled: true }
          assertDataStorageFrame()
          let maintenanceStarted = false
          try {
            await stopHostForDataChange()
            maintenanceStarted = true
            const currentDrafts = await readDshDrafts()
            assertDataStorageFrame()
            const result = resetData(appPaths, currentDrafts)
            try {
              await writeDshDrafts({}, currentDrafts)
            } catch (error) {
              throw new Error(`应用数据已重置，但输入框草稿未完全清除：${error instanceof Error ? error.message : String(error)}。请重启应用。`)
            }
            return result
          } finally {
            if (maintenanceStarted) requireRestartAfterDataChange()
          }
        }
        default:
          throw new Error('unknown data storage request')
      }
    })
    ipcMain.handle('desktop:dsh-copy-text', async (event, text: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event)) || typeof text !== 'string' || text.length > 256 * 1024) return false
      await electron.clipboard.writeText(text)
      return true
    })
    let savingSessionLog = false
    ipcMain.handle('desktop:dsh-session-export', async (event, payload: unknown) => {
      if (workspace.busy || !isLocalDshFrame(event, registeredFrame(event)) || typeof payload !== 'object' || payload === null) throw new Error('Inactive export frame')
      const request = payload as Record<string, unknown>
      const context = fileContext(request['context'])
      if (request['kind'] !== 'save' && request['kind'] !== 'markdown') throw new Error('Unsupported export operation')
      if (request['kind'] === 'markdown') {
        const result = await readSessionExport(workspace.client.snapshot()!.coding!, currentHostBinding().stateRoot)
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
        const result = await readSessionExport(workspace.client.snapshot()!.coding!, currentHostBinding().stateRoot)
        fileContext(context)
        if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Inactive export frame')
        await writeFile(selected.filePath, result.zip)
        return { cancelled: false }
      } finally { savingSessionLog = false }
    })
    ipcMain.handle('desktop:dsh-native-open', async (event, payload: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Inactive native frame')
      if (dataMaintenance) throw new Error('Native open is unavailable during data maintenance')
      return nativeOpen.handle(payload, context => nativeContext(context).root, workspace.busy)
    })
    ipcMain.handle('desktop:dsh-workspaces', async event => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      const entries = [
        ...registry().list().map(entry => ({ entry, detached: false })),
        ...registry().listDetached().map(entry => ({ entry, detached: true })),
      ]
      const rows = await Promise.all(entries.map(async ({ entry, detached }) => {
        let available = false
        try { available = existsSync(entry.path) && statSync(entry.path).isDirectory() }
        catch { available = false }
        if (!available) return detached ? undefined : { ...entry, sessions: [], unavailable: true }
        try {
          const stats = statSync(entry.path)
          const sessions = (await readCodingSessionCatalog(readableStateRoot(entry.workspaceId)))
            .map(({ agentPresetRaw: _raw, ...row }) => row)
          const createdAt = Math.trunc(stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.mtimeMs)
          const updatedAt = Math.max(createdAt, ...sessions.map(row => row.updatedAt ?? createdAt))
          return { ...entry, sessions, createdAt, updatedAt, ...(detached ? { detached: true } : {}) }
        } catch {
          if (detached) return undefined
          try {
            const sessions = readCodingSessionEntries(readableStateRoot(entry.workspaceId))
              .map(({ agentPresetRaw: _raw, ...row }) => row)
            return { ...entry, sessions }
          } catch {
            return { ...entry, sessions: [] }
          }
        }
      }))
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Inactive DSH frame')
      return rows.flatMap(row => row === undefined ? [] : [row])
    })
    const sessionStateActions = new Set<SessionStateAction>(['pin', 'unpin', 'archive', 'unarchive'])
    ipcMain.handle('desktop:dsh-session-state', event => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      return readSessionState(dataRoot)
    })
    ipcMain.handle('desktop:dsh-rename-saved-session', (event, payload: unknown) => {
      if (!acceptingOperations || workspace.busy || dataMaintenance || dataRestartPending
        || !isLocalDshFrame(event, registeredFrame(event)) || typeof payload !== 'object' || payload === null) return false
      const { context, workspaceId, sessionId, name } = payload as Record<string, unknown>
      if (typeof workspaceId !== 'string' || workspaceId.length > 256 || typeof sessionId !== 'string'
        || typeof name !== 'string') return false
      const input = parseHostParams('codingAction', { kind: 'renameSession', context, targetSessionId: sessionId,
        name: name.replace(/\s+/gu, ' ').trim() })
      if (!input.ok || input.value.kind !== 'renameSession'
        || !matchesCodingContext(workspace.client.instanceId, workspace.client.snapshot()?.coding, input.value.context)
        || currentHostBinding().workspaceId === workspaceId
        || readSessionState(dataRoot).archivedSessionIds.includes(`${workspaceId}:${sessionId}`)) return false
      // The registry, state root and write are resolved in one Main turn. The
      // active workspace is owned by CodingService and must use codingAction.
      try {
        const entry = registry().resolveAny(workspaceId)
        const renamed = renameSavedCodingSession(readableStateRoot(entry.workspaceId), sessionId, input.value.name)
        if (renamed) pushWorkspaceCatalogChange()
        return renamed
      } catch { return false }
    })
    ipcMain.handle('desktop:dsh-session-state-set', async (event, payload: unknown) => {
      if (!acceptingOperations || !isLocalDshFrame(event, registeredFrame(event)) || workspace.busy || dataMaintenance || dataRestartPending) throw new Error('Session state is unavailable')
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
      const owner = workspace.client
      const hostInstanceId = owner.instanceId
      workspace.setBusy(true)
      try {
        // 读取会话目录与提交写入之间保持互斥，防止维护或切换插入。
        const entry = registry().resolveAny(workspaceId)
        if (action === 'pin' || action === 'archive') {
          const sessions = await readCodingSessionCatalog(readableStateRoot(entry.workspaceId))
          if (!sessions.some(row => row.id === localSessionId)) throw new Error('Session is unavailable')
        }
        const active = action === 'archive' && await hasArchiveActivity(sessionId, {
          workspaceId: currentHostBinding().workspaceId,
          hasPendingAction: id => [...pendingCodingActions.get(owner) ?? []].some(pending =>
            pending.context.sessionId === id
            || (pending.kind === 'switchSession' || pending.kind === 'renameSession') && pending.targetSessionId === id),
          activeTasks: () => owner.activeTasks(),
        })
        if (!acceptingOperations || !isLocalDshFrame(event, registeredFrame(event)) || dataMaintenance || dataRestartPending
          || workspace.client !== owner || owner.instanceId !== hostInstanceId) {
          throw new Error('Inactive DSH frame')
        }
        if (active) return { code: 'workspace/session-active' as const }
        if (action === 'pin' && readSessionState(dataRoot).archivedSessionIds.includes(sessionId)) {
          return { code: 'workspace/session-archived' as const }
        }
        const next = mutateSessionState(dataRoot, action as SessionStateAction, sessionId)
        for (const candidate of windowsById.values()) {
          if (candidate.isDestroyed() || projectWindows.isHomeWindow(idOf(candidate))) continue
          candidate.webContents.send('desktop:dsh-session-state-changed', next)
        }
        return next
      } finally {
        workspace.setBusy(false)
        if (action === 'archive') pushView()
      }
    })
    ipcMain.handle('desktop:dsh-rename-workspace', (event, workspaceId: unknown, title: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event)) || workspace.busy || dataMaintenance || dataRestartPending) throw new Error('Workspace is unavailable')
      if (typeof workspaceId !== 'string' || typeof title !== 'string') throw new Error('Invalid workspace rename')
      const entry = registry().rename(workspaceId, title)
      pushWorkspaceCatalogChange()
      pushView()
      return entry
    })
    ipcMain.handle('desktop:dsh-delete-workspace', (event, workspaceId: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event)) || workspace.busy || dataMaintenance || dataRestartPending) throw new Error('Workspace is unavailable')
      if (typeof workspaceId !== 'string') throw new Error('Invalid workspace deletion')
      const coding = workspace.client.snapshot()?.coding
      if (coding === undefined) throw new Error('Workspace is unavailable')
      const removed = registry().remove(workspaceId)
      pushWorkspaceCatalogChange()
      pushView()
      return removed
    })
    ipcMain.handle('desktop:dsh-delete-session', async (event, raw: unknown) => {
      if (!acceptingOperations || !isLocalDshFrame(event, registeredFrame(event)) || workspace.busy
        || dataMaintenance || dataRestartPending) return false
      if (typeof raw !== 'string') throw new Error('Invalid session deletion')
      const separator = raw.indexOf(':')
      if (separator <= 0 || separator === raw.length - 1) throw new Error('Invalid session deletion')
      const workspaceId = raw.slice(0, separator)
      const sessionId = raw.slice(separator + 1)
      const coding = workspace.client.snapshot()?.coding
      // Other workspaces may be open in another window; only this window's Host can delete safely.
      if (coding === undefined || coding.workspaceId !== workspaceId) return false
      const wasCurrent = coding.sessionId === sessionId
      const owner = workspace.client
      workspace.setBusy(true)
      try {
        if (!await owner.call('removeSession', { sessionId })) return false
        try { forgetSessionState(dataRoot, raw) }
        catch (error) { diagnostic('session.state-cleanup-failed', diagnosticError(error)) }
        const next = owner.snapshot()?.coding
        const windowId = windowIdForSender(event.sender)
        // Host opens a replacement before returning; make DSH follow it instead of the removed row.
        if (wasCurrent && next !== undefined && windowId !== undefined) {
          selectSessionInWindow(windowId, next.workspaceId, next.sessionId)
        }
        pushWorkspaceCatalogChange()
        pushView()
        return true
      } finally {
        workspace.setBusy(false)
      }
    })
    ipcMain.handle('desktop:dsh-pick-workspace', async (event, context: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event)) || workspace.busy) throw new Error('Workspace chooser is busy')
      fileContext(context)
      registry().clearPick()
      workspace.setBusy(true)
      try {
        const options = { title: '选择工作区', properties: ['openDirectory'] as Array<'openDirectory'> }
        const selected = window === undefined ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(window, options)
        fileContext(context)
        if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Inactive workspace chooser')
        return selected.canceled || selected.filePaths[0] === undefined ? null : registry().picked(selected.filePaths[0])
      } finally { workspace.setBusy(false) }
    })
    const projectConfigWatchers = new WeakMap<Electron.WebContents, Map<string, () => void>>()
    const watchProjectConfig = (sender: Electron.WebContents, projectRoot: string): void => {
      let watchers = projectConfigWatchers.get(sender)
      if (watchers === undefined) {
        watchers = new Map()
        projectConfigWatchers.set(sender, watchers)
        sender.once('destroyed', () => {
          for (const stop of watchers!.values()) stop()
          watchers!.clear()
        })
      }
      if (watchers.has(projectRoot)) return
      watchers.set(projectRoot, watchProjectClockConfig(projectRoot, () => {
        if (!sender.isDestroyed()) sender.send('desktop:project-config-changed', { projectRoot })
      }))
    }
    ipcMain.handle('desktop:project-info', async (event) => {
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined) throw new Error('Unregistered project frame')
      watchProjectConfig(event.sender, projectRoot)
      const projectHook = inspectProjectHook(projectRoot, appPaths.home)
      const projectDetails = readProjectDetailsSnapshot(projectRoot)
      const needsTarget = projectDetails.details.hardware === undefined || projectDetails.details.hardware.part.trim() === ''
      const { detection, buildEntries, metadata } = inspectProjectFiles(projectRoot)
      const summary = { ...metadata, ...projectDetails.metadata }
      const hardwareTargets = installedHardwareTargets(new KnowledgeSkillStore({ root: appPaths.knowledgeDir }))
      return {
        root: projectRoot,
        projectId: projectIdForRoot(projectRoot),
        ...projectDetails,
        ...(projectHook === undefined ? {} : { projectHook }),
        buildEntries,
        metadata: summary,
        displayName: summary.displayName ?? basename(projectRoot),
        ...(needsTarget ? { mcuDetection: detection } : {}),
        ...(hardwareTargets.length === 0 ? {} : { hardwareTargets }),
      }
    })
    ipcMain.handle('desktop:project-hook-enable', async (event, input: unknown) => {
      const root = buildProjectForSender(event)
      const owner = window
      const frame = event.senderFrame
      const available = () => acceptingOperations && !switchingWorkspace() && !dataMaintenance && !dataRestartPending
        && process.env.MCU_SANDBOX_MODE !== 'read-only'
      if (root === undefined || owner === undefined || frame === null || !isStudioFrame(event) || !available()) {
        throw new Error('当前无法修改工程检查器授权')
      }
      if (input === null || typeof input !== 'object' || !('projectRoot' in input) || input.projectRoot !== root
        || !('revision' in input) || typeof input.revision !== 'string' || !/^[a-f0-9]{64}$/u.test(input.revision)
        || !('enabled' in input) || typeof input.enabled !== 'boolean') throw new Error('工程检查器授权请求无效')
      const { revision, enabled } = input
      if (inspectProjectHook(root, appPaths.home)?.revision !== revision) throw new Error('工程检查器已变更，请重新读取')
      if (enabled) {
        const { response } = await dialog.showMessageBox(owner, {
          title: '启用工程检查器', type: 'question', message: '允许此工程在写入文件后自动运行 Node 脚本？',
          detail: root + '\n.claude/settings.json → .claude/hooks/check-peripheral.cjs\n脚本以本地用户权限运行。配置或脚本改动后需重新启用。',
          buttons: ['取消', '启用'], cancelId: 0, defaultId: 0,
        })
        if (response !== 1) return false
        if (owner !== window || frame !== event.senderFrame || buildProjectForSender(event) !== root
          || !isStudioFrame(event) || !available()) return false
      }
      setProjectHookEnabled(root, appPaths.home, revision, enabled)
      return true
    })
    ipcMain.handle('desktop:project-details-save', (event, input: unknown) => {
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined || !isStudioFrame(event)) throw new Error('工程资料窗口不可用')
      if (process.env.MCU_SANDBOX_MODE === 'read-only') throw new Error('当前为只读模式，无法保存工程资料。')
      if (!acceptingOperations || switchingWorkspace() || dataMaintenance || dataRestartPending) throw new Error('当前无法保存工程资料')
      if (typeof input !== 'object' || input === null || !('projectRoot' in input) || input.projectRoot !== projectRoot
        || !('patch' in input)) throw new Error('工程资料所属工作区已切换')
      const revision = 'detailsRevision' in input ? input.detailsRevision : undefined
      if (revision !== undefined && revision !== null && (typeof revision !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(revision))) {
        throw new Error('工程资料版本无效，请重新读取。')
      }
      return saveProjectDetails(projectRoot, input.patch, revision)
    })

    const knowledgeSkillStore = (): KnowledgeSkillStore => new KnowledgeSkillStore({ root: appPaths.knowledgeDir })
    registerBoardImportIpc(ipcMain, {
      store: knowledgeSkillStore,
      isFrame: isStudioFrame,
      canSave: () => process.env.MCU_SANDBOX_MODE !== 'read-only',
      projectRoot: event => acceptingOperations && !switchingWorkspace() && !dataMaintenance && !dataRestartPending
        ? buildProjectForSender(event) : undefined,
      sessionSource: async (event, context, id, projectRoot, proposalId) => {
        const request = parseHostParams('codingBoardImportChunk', { context, id, index: 0 })
        if (!request.ok) throw new Error('会话网表请求无效。')
        const owner = workspace.client
        const currentCoding = () => {
          const snapshot = owner.snapshot()
          const coding = snapshot?.coding
          if (!acceptingOperations || switchingWorkspace() || dataMaintenance || dataRestartPending || owner !== workspace.client
            || buildProjectForSender(event) !== projectRoot || snapshot?.session.status !== 'ready'
            || !matchesCodingContext(owner.instanceId, coding, request.value.context)
            || coding?.boardImport?.id !== request.value.id || coding.boardImport.status !== 'ready'
            || proposalId !== undefined && coding.boardImport.bindingProposal?.id !== proposalId) return undefined
          return { coding, preview: coding.boardImport }
        }
        const current = currentCoding()
        if (current === undefined) throw new Error('会话或网表预览已切换。')
        const proposal = proposalId === undefined ? undefined : current.preview.bindingProposal
        const isCurrent = () => currentCoding() !== undefined
        const canSave = () => {
          const next = currentCoding()?.coding
          return next !== undefined && next.permissionMode !== 'read-only' && !next.planMode
        }
        const source = await readSessionBoardSource(async index => {
          if (!isCurrent()) throw new Error('会话或网表预览已切换。')
          return owner.call('codingBoardImportChunk', { ...request.value, index })
        })
        const saved = async (binding: { name: string; revision: string; componentRef: string }) => {
          await owner.call('codingBoardBindingSaved', {
            context: request.value.context, previewId: request.value.id,
            ...(proposal === undefined ? {} : { proposalId: proposal.id }), ...binding,
          })
        }
        return { source, isCurrent, canSave, ...(proposal === undefined ? {} : { proposal }), saved }
      },
      pick: async (event, options) => {
        const owner = window
        const frame = event.senderFrame
        const host = workspace.client
        if (owner === undefined || frame === null) return null
        const result = await dialog.showOpenDialog(owner, options)
        if (result.canceled || owner !== window || frame !== event.senderFrame || host !== workspace.client) return null
        return result.filePaths[0] ?? null
      },
    })
    const projectReferenceTarget = (projectRoot: string): string => join(workspaceRealPath(projectRoot), 'mcustudio.json')
    const skillView = (store: KnowledgeSkillStore, entry: KnowledgeSkillEntry, pins: readonly { skillId: string; version: string; contentFingerprint: string }[]): KnowledgeSkillView => {
      let manifest: KnowledgeSkillManifest | undefined
      let problem: string | undefined
      try {
        manifest = store.manifest(entry)
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error)
      }
      return {
        skillId: entry.skillId,
        version: entry.version,
        contentFingerprint: entry.contentFingerprint,
        pinned: pins.some(pin => pin.skillId === entry.skillId && pin.version === entry.version
          && pin.contentFingerprint === entry.contentFingerprint),
        installedAt: entry.installedAt,
        ...(manifest === undefined ? {} : {
          title: manifest.title,
          packageId: manifest.package_id,
          domain: manifest.domain,
          target: manifest.target,
          capabilities: manifest.capabilities,
          ...(manifest.distribution === undefined ? {} : { distribution: manifest.distribution }),
          ...(manifest.generator === undefined ? {} : { generator: manifest.generator }),
        }),
        ...(problem === undefined ? {} : { problem }),
      }
    }
    const knowledgeSkillsView = (projectRoot?: string, reconcileReferences = true): KnowledgeSkillsView => {
      const store = knowledgeSkillStore()
      if (projectRoot === undefined) return {
        installed: store.list().map(entry => skillView(store, entry, [])),
        project: [],
        targets: [],
      }
      let recoveryProblem: string | undefined
      let lock: ReturnType<typeof readProjectKnowledgeLock>
      try {
        lock = reconcileReferences ? syncProjectKnowledgeReference(store, workspaceRealPath(projectRoot)) : readProjectKnowledgeLock(projectRoot)
      }
      catch (error) {
        recoveryProblem = error instanceof Error ? error.message : String(error)
        lock = readProjectKnowledgeLock(projectRoot)
      }
      const pins = lock.skills
      return {
        installed: store.list().map(entry => skillView(store, entry, pins)),
        project: pins,
        targets: lock.targets,
        offlineProjects: recoveryProblem === undefined ? offlineProjectKnowledgeReferences(store) : [],
        ...(recoveryProblem === undefined ? {} : { recoveryProblem }),
        ...(lock.problem === undefined ? {} : { lockProblem: lock.problem }),
      }
    }
    const hardwareConfigWatchers = new WeakMap<Electron.WebContents, ReturnType<typeof createProjectClockWatch>>()
    const hardwareConfigWatcher = (sender: Electron.WebContents) => {
      const existing = hardwareConfigWatchers.get(sender)
      if (existing !== undefined) return existing
      const watcher = createProjectClockWatch(sessionId => {
        if (!sender.isDestroyed()) sender.send('desktop:hardware-config-changed', { sessionId })
      })
      sender.once('destroyed', watcher.close)
      hardwareConfigWatchers.set(sender, watcher)
      return watcher
    }
    const readHardwareViewsInWorker = (
      entry: KnowledgeSkillEntry,
      part: string,
      packageName: string,
      clockInputs?: ClockInputs,
    ): Promise<Pick<HardwareViews, 'pack' | 'device' | 'pins' | 'peripheral' | 'clock' | 'health'>> => new Promise((resolve, reject) => {
      const workerData = buildKnowledgeViewWorkerData({
        root: join(appPaths.home, 'knowledge'),
        entry,
        part,
        packageName,
        ...(clockInputs === undefined ? {} : { clockInputs }),
      })
      const worker = new Worker(new URL('./knowledge-view-worker.js', import.meta.url), { workerData })
      let settled = false
      const finish = (action: () => void): void => {
        if (settled) return
        settled = true
        void worker.terminate()
        action()
      }
      worker.once('message', (message: unknown) => {
        if (typeof message !== 'object' || message === null) {
          finish(() => reject(new Error('硬件视图 Worker 返回无效结果')))
          return
        }
        const result = message as Record<string, unknown>
        if (result['ok'] === true && typeof result['views'] === 'object' && result['views'] !== null) {
          finish(() => resolve(result['views'] as Pick<HardwareViews, 'pack' | 'device' | 'pins' | 'peripheral' | 'clock' | 'health'>))
          return
        }
        const code = typeof result['code'] === 'string' && result['code'] !== '' ? `${result['code']}: ` : ''
        finish(() => reject(new Error(`${code}${typeof result['message'] === 'string' ? result['message'] : '硬件视图读取失败'}`)))
      })
      worker.once('error', error => finish(() => reject(error)))
      worker.once('exit', code => {
        if (!settled) finish(() => reject(new Error(`硬件视图 Worker 已退出：${String(code)}`)))
      })
    })
    const hardwareViews = async (event: Electron.IpcMainInvokeEvent, input: unknown): Promise<HardwareViews> => {
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined || !isStudioFrame(event)) throw new Error('工程窗口不可用')
      if (!acceptingOperations || switchingWorkspace() || dataMaintenance || dataRestartPending) throw new Error('当前无法读取硬件视图')
      if (typeof input !== 'object' || input === null || typeof (input as { sessionId?: unknown }).sessionId !== 'string') {
        throw new Error('硬件视图请求缺少会话标识')
      }
      const requestedSession = (input as { sessionId: string }).sessionId
      const hostInstanceId = workspace.client.instanceId
      const coding = workspace.client.snapshot()?.coding
      if (coding === undefined) throw new Error('当前会话尚未就绪')
      if (!sameWorkspace(coding.workspaceRoot, projectRoot)) throw new Error('当前会话不属于该工程')
      if (requestedSession !== `${coding.workspaceId}:${coding.sessionId}`) throw new Error('硬件视图请求与当前会话不一致')
      if (coding.agentPreset !== undefined && coding.agentPreset !== 'mcu') throw new Error('当前预设不提供硬件视图')
      const binding = coding.knowledgeBinding
      if (binding === undefined) throw new Error('当前 Host 未提供知识绑定状态')
      if (binding.status === 'unavailable') throw new Error(binding.problem ?? '当前宿主未启用知识库')
      if (binding.status === 'unbound') throw new Error(binding.problem ?? '当前会话尚未绑定知识包')
      const store = knowledgeSkillStore()
      const preview = binding.status === 'preview'
      const lock = preview ? syncProjectKnowledgeReference(store, projectRoot) : readProjectKnowledgeLock(projectRoot)
      if (preview && lock.status === 'invalid') throw new Error(lock.problem ?? '无法核对当前工程知识锁')
      const target = hardwareKnowledgeTarget(binding, lock)
      if (target === undefined) {
        throw new Error('请先在「工程」登记完整料号和封装')
      }
      const { part, packageName, skills: pins } = target
      const projectPack = lock.status === 'locked' ? projectPackFor(store, lock.skills, lock.part!, lock.packageName!) : undefined
      let match: { readonly skillId: string; readonly version: string; readonly contentFingerprint: string } | undefined
      let integrityError: string | undefined
      const unavailable: string[] = []
      for (const candidate of pins) {
        const entry = store.get(candidate.skillId, candidate.version)
        if (entry === undefined || entry.contentFingerprint !== candidate.contentFingerprint) {
          unavailable.push(`${candidate.skillId}@${candidate.version}`)
          continue
        }
        try {
          const manifest = store.manifest(entry)
          const parts = Array.isArray(manifest.target['parts'])
            ? (manifest.target['parts'] as unknown[]).filter((value): value is string => typeof value === 'string')
            : typeof manifest.target['part'] === 'string' ? [manifest.target['part']] : []
          if (parts.includes(part)) {
            match = candidate
            break
          }
        } catch (error) {
          const code = error instanceof Error && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
            ? (error as { code: string }).code : ''
          integrityError ??= `${code === '' ? '' : `${code}: `}${error instanceof Error ? error.message : String(error)}`
        }
      }
      if (match === undefined) {
        if (integrityError !== undefined) throw new Error(`知识包完整性校验失败：${integrityError}`)
        if (unavailable.length > 0) {
          const projectHint = projectPack === undefined
            ? ''
            : `；工程锁定的 ${projectPack.skillId}@${projectPack.version} 可用，请新建会话后再读取硬件视图`
          throw new Error(`当前会话绑定的知识包 ${unavailable.join('、')} 不在本机或指纹不符${projectHint}`)
        }
        throw new Error('当前工程没有匹配料号的知识包版本')
      }
      const entry = store.requireAvailable(match)
      const { inputs: clockInputs, revision: clockRevision } = hardwareConfigWatcher(event.sender)
        .readSnapshot(projectRoot, requestedSession, () => readProjectClockSnapshot(projectRoot, part, packageName))
      const views = await readHardwareViewsInWorker(entry, part, packageName, clockInputs)
      const latestCoding = workspace.client.snapshot()?.coding
      const latestBinding = latestCoding?.knowledgeBinding
      const latestLock = preview ? readProjectKnowledgeLock(projectRoot) : undefined
      if (!acceptingOperations || switchingWorkspace() || dataMaintenance || dataRestartPending || !isStudioFrame(event)
        || latestCoding === undefined || latestBinding === undefined || latestLock?.status === 'invalid'
        || workspace.client.instanceId !== hostInstanceId || latestCoding.workspaceId !== coding.workspaceId
        || latestCoding.sessionId !== coding.sessionId || latestCoding.agentPreset !== coding.agentPreset
        || latestBinding.status !== binding.status
        || JSON.stringify(hardwareKnowledgeTarget(latestBinding, latestLock)) !== JSON.stringify(target)
        || readProjectClockSnapshot(projectRoot, part, packageName).revision !== clockRevision) {
        throw new Error('硬件视图已过期：Host、知识绑定或工程时钟配置已变化，请重试')
      }
      store.requireAvailable(match)
      return {
        ...views,
        source: preview ? 'project' : 'session',
        sessionId: requestedSession,
        projectRoot,
      }
    }
    ipcMain.handle('desktop:hardware-views', (event, input) => hardwareViews(event, input))
    const projectHardwareViews = async (event: Electron.IpcMainInvokeEvent): Promise<HardwareViews> => {
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined || !isStudioFrame(event)) throw new Error('工程窗口不可用')
      if (!acceptingOperations || switchingWorkspace() || dataMaintenance || dataRestartPending) throw new Error('当前无法读取硬件视图')
      const store = knowledgeSkillStore()
      const lock = syncProjectKnowledgeReference(store, workspaceRealPath(projectRoot))
      if (lock.status === 'invalid') throw new Error(lock.problem ?? '无法核对当前工程知识锁')
      if (lock.part === undefined || lock.packageName === undefined || lock.skills.length === 0) {
        throw new Error('请先在「工程」登记完整料号、封装并锁定知识包')
      }
      const { part, packageName, skills: pins } = lock
      let match: { readonly skillId: string; readonly version: string; readonly contentFingerprint: string } | undefined
      let integrityError: string | undefined
      const unavailable: string[] = []
      for (const candidate of pins) {
        const entry = store.get(candidate.skillId, candidate.version)
        if (entry === undefined || entry.contentFingerprint !== candidate.contentFingerprint) {
          unavailable.push(`${candidate.skillId}@${candidate.version}`)
          continue
        }
        try {
          const manifest = store.manifest(entry)
          const parts = Array.isArray(manifest.target['parts'])
            ? (manifest.target['parts'] as unknown[]).filter((value): value is string => typeof value === 'string')
            : typeof manifest.target['part'] === 'string' ? [manifest.target['part']] : []
          if (parts.includes(part)) {
            match = candidate
            break
          }
        } catch (error) {
          const code = error instanceof Error && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
            ? (error as { code: string }).code : ''
          integrityError ??= `${code === '' ? '' : `${code}: `}${error instanceof Error ? error.message : String(error)}`
        }
      }
      if (match === undefined) {
        if (integrityError !== undefined) throw new Error(`知识包完整性校验失败：${integrityError}`)
        if (unavailable.length > 0) throw new Error(`工程锁定的知识包 ${unavailable.join('、')} 不在本机或指纹不符`)
        throw new Error('当前工程没有匹配料号的知识包版本')
      }
      const entry = store.requireAvailable(match)
      const { inputs: clockInputs, revision: clockRevision } = readProjectClockSnapshot(projectRoot, part, packageName)
      const views = await readHardwareViewsInWorker(entry, part, packageName, clockInputs)
      const latestLock = readProjectKnowledgeLock(projectRoot)
      const latestClock = readProjectClockSnapshot(projectRoot, part, packageName)
      if (!acceptingOperations || switchingWorkspace() || dataMaintenance || dataRestartPending || !isStudioFrame(event)
        || buildProjectForSender(event) !== projectRoot || latestLock.status === 'invalid'
        || latestLock.part !== part || latestLock.packageName !== packageName
        || !latestLock.skills.some(pin => pin.skillId === match!.skillId && pin.version === match!.version
          && pin.contentFingerprint === match!.contentFingerprint)
        || latestClock.revision !== clockRevision) {
        throw new Error('硬件视图已过期：工程、知识锁或时钟配置已变化，请重试')
      }
      return {
        ...views,
        source: 'project',
        projectRoot,
      }
    }
    ipcMain.handle('desktop:hardware-project-views', event => projectHardwareViews(event))
    const requireKnowledgeLibraryFrame = (event: Electron.IpcMainInvokeEvent, access: 'read' | 'write' = 'write'): void => {
      if (!isStudioFrame(event)) throw new Error('应用窗口不可用')
      if (!acceptingOperations || dataMaintenance || dataRestartPending || (access === 'write' && switchingWorkspace())) {
        throw new Error(access === 'read' ? '当前无法读取知识库' : '当前无法修改知识库')
      }
    }
    const requireKnowledgeSkillFrame = (event: Electron.IpcMainInvokeEvent, access: 'read' | 'write' = 'write'): string => {
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined || !isStudioFrame(event)) throw new Error('工程窗口不可用')
      if (!acceptingOperations || dataMaintenance || dataRestartPending || (access === 'write' && switchingWorkspace())) {
        throw new Error(access === 'read' ? '当前无法读取项目知识库' : '当前无法修改项目知识库')
      }
      return projectRoot
    }
    const createdProjectRoots = new WeakMap<Electron.WebFrameMain, string>()
    registerProjectCreationIpc(ipcMain, {
      host: () => projectCreationHost,
      requireFrame: requireKnowledgeLibraryFrame,
      context: event => ({
        windowId: event.sender.id,
        frameId: event.frameId,
        readOnly: process.env.MCU_SANDBOX_MODE === 'read-only',
      }),
      onCreated(event, receipt) {
        const frame = event.senderFrame
        if (frame !== null && isStudioFrame(event)) {
          createdProjectRoots.set(frame, receipt.projectRoot)
        }
      },
    })
    registerVendorWorkspaceIpc(ipcMain, {
      snapshotRoot: join(app.isPackaged ? process.resourcesPath : join(here, '..', 'resources'), vendorWorkspaceResource),
      preferenceRoot: appPaths.home,
      requireFrame(event) {
        requireKnowledgeLibraryFrame(event)
        if (process.env.MCU_SANDBOX_MODE === 'read-only') throw new Error('当前为只读模式，不能创建厂商仓。')
      },
      async pickDirectory(event) {
        const owner = BrowserWindow.fromWebContents(event.sender)
        if (owner === null) throw new Error('应用窗口不可用')
        const selection = await dialog.showOpenDialog(owner, { title: '选择厂商仓父目录', properties: ['openDirectory'] })
        return selection.canceled ? null : selection.filePaths[0] ?? null
      },
      assertRootAllowed: assertWorkspaceRootAllowed,
      onCreated: (frame, path) => createdProjectRoots.set(frame, path),
    })
    const generatorPin = (value: unknown): ProjectGeneratorPin => {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('生成器绑定格式无效')
      const row = value as Record<string, unknown>
      for (const field of ['skillId', 'version', 'contentFingerprint']) {
        if (typeof row[field] !== 'string' || row[field] === '') throw new Error(`生成器绑定缺少 ${field}`)
      }
      return {
        skillId: row['skillId'] as string,
        version: row['version'] as string,
        contentFingerprint: row['contentFingerprint'] as string,
      }
    }
    const generatorTarget = (pin: ProjectGeneratorPin): { directory: string; manifest: KnowledgeSkillManifest } => {
      const store = knowledgeSkillStore()
      const entry = store.resolve(pin.skillId, pin.version, pin.contentFingerprint)
      const manifest = store.manifest(entry)
      const directory = store.directory(entry)
      return { directory, manifest }
    }
    const projectGenerator = createProjectGenerator()
    ipcMain.handle('desktop:project-generator-import', async (event, raw: unknown) => {
      const projectRoot = requireKnowledgeSkillFrame(event)
      const input = raw as { pin?: unknown; request?: unknown }
      const target = generatorTarget(generatorPin(input?.pin))
      const request = input?.request as Record<string, unknown> | undefined
      if (request === null || typeof request !== 'object' || Array.isArray(request)) throw new Error('导入请求格式无效')
      return projectGenerator.import(target.directory, target.manifest, { ...request, projectRoot })
    })
    ipcMain.handle('desktop:project-generator-apply-import', async (event, raw: unknown) => {
      const projectRoot = requireKnowledgeSkillFrame(event)
      const input = raw as { pin?: unknown; request?: unknown }
      const target = generatorTarget(generatorPin(input?.pin))
      const request = input?.request as Record<string, unknown> | undefined
      if (request === null || typeof request !== 'object' || Array.isArray(request)) throw new Error('导入请求格式无效')
      const expectedSha256 = request['expectedSha256']
      const expectedConfiguratorSha256 = request['expectedConfiguratorSha256']
      if (!(expectedSha256 === null || typeof expectedSha256 === 'string' && /^sha256:[a-f0-9]{64}$/u.test(expectedSha256))) {
        throw new Error('导入预览缺少 mcustudio.json 基线摘要')
      }
      if (typeof expectedConfiguratorSha256 !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(expectedConfiguratorSha256)) {
        throw new Error('导入预览缺少配置器摘要')
      }
      const imported = await projectGenerator.import(target.directory, target.manifest, { ...request, projectRoot })
      const merged = imported['merged']
      if (merged === null || typeof merged !== 'object' || Array.isArray(merged)) throw new Error('导入结果缺少合并后的 mcustudio.json')
      const saved = saveProjectConfig(projectRoot, merged, { expectedSha256 })
      return { ...imported, wrote: true, merged: saved }
    })
    const pendingKnowledgeInstalls = new Map<string, {
      readonly frame: Electron.WebFrameMain
      readonly projectRoot: string | undefined
      readonly install: () => unknown
      readonly cleanup: () => void
      readonly timer: NodeJS.Timeout
    }>()
    app.once('before-quit', () => {
      for (const pending of pendingKnowledgeInstalls.values()) {
        clearTimeout(pending.timer)
        pending.cleanup()
      }
      pendingKnowledgeInstalls.clear()
    })
    const installScope = (event: Electron.IpcMainInvokeEvent, scope: 'project' | 'library'): string | undefined => {
      if (scope === 'project') return requireKnowledgeSkillFrame(event)
      requireKnowledgeLibraryFrame(event)
      return undefined
    }
    const beginKnowledgeSkillInstall = (
      event: Electron.IpcMainInvokeEvent,
      sourceDirectory: string,
      source: KnowledgeSkillInstallPreview['source'],
      scope: 'project' | 'library',
      cleanup: () => void = () => {},
      downloaded?: Parameters<typeof prepareKnowledgeSkillInstall>[2],
    ): KnowledgeSkillInstallPreview => {
      const projectRoot = installScope(event, scope)
      const frame = event.senderFrame
      if (!frame) throw new Error('应用窗口不可用')
      const pending = prepareKnowledgeSkillInstall(knowledgeSkillStore(), sourceDirectory, downloaded)
      const token = randomUUID()
      const timer = setTimeout(() => {
        const row = pendingKnowledgeInstalls.get(token)
        if (row === undefined) return
        pendingKnowledgeInstalls.delete(token)
        row.cleanup()
      }, 10 * 60_000)
      timer.unref()
      pendingKnowledgeInstalls.set(token, { frame, projectRoot, install: pending.install, cleanup, timer })
      return { token, source, ...pending.preview }
    }
    const takeKnowledgeInstall = (event: Electron.IpcMainInvokeEvent, raw: unknown, scope: 'project' | 'library') => {
      const projectRoot = installScope(event, scope)
      if (typeof raw !== 'string' || !/^[\da-f-]{36}$/u.test(raw)) throw new Error('无效的安装确认')
      const pending = pendingKnowledgeInstalls.get(raw)
      if (pending === undefined || pending.projectRoot !== projectRoot || pending.frame !== event.senderFrame) {
        throw new Error('安装确认已失效，请重新选择')
      }
      pendingKnowledgeInstalls.delete(raw)
      clearTimeout(pending.timer)
      return pending
    }
    const beginKnowledgeArchiveInstall = async (
      event: Electron.IpcMainInvokeEvent,
      scope: 'project' | 'library',
      temporary: string,
      file: string,
      format: StudioArchiveFormat,
      downloaded?: Omit<DownloadedKnowledgeSkill, 'archiveSha256'>,
    ) => {
      const frame = event.senderFrame
      const projectRoot = installScope(event, scope)
      const archive = await extractStudioArchive(file, join(temporary, 'content'), 'knowledge', format)
      if (event.senderFrame !== frame || installScope(event, scope) !== projectRoot) throw new Error('安装窗口或工程已变化')
      return beginKnowledgeSkillInstall(event, archive.directory, downloaded === undefined ? format : 'download', scope,
        () => rmSync(temporary, { recursive: true, force: true }),
        downloaded === undefined ? undefined : { ...downloaded, archiveSha256: archive.sha256 })
    }
    ipcMain.handle('desktop:studio-assets-catalog', async event => {
      requireKnowledgeLibraryFrame(event, 'read')
      return studioProjectRuntime.catalog()
    })
    ipcMain.handle('desktop:studio-assets-snapshot', event => {
      requireKnowledgeLibraryFrame(event, 'read')
      return studioProjectRuntime.catalogSnapshot()
    })
    ipcMain.handle('desktop:studio-assets-installed', event => {
      requireKnowledgeLibraryFrame(event, 'read')
      return new Promise<StudioAssetLocalState>((resolve, reject) => {
        const worker = new Worker(join(here, 'studio-installed-assets-worker.js'), {
          workerData: { home: appPaths.home, knowledgeDir: appPaths.knowledgeDir },
        })
        worker.once('message', resolve)
        worker.once('messageerror', reject)
        worker.once('error', reject)
        worker.once('exit', code => reject(new Error(`本机资源校验进程已退出（${code}）`)))
      })
    })
    ipcMain.handle('desktop:studio-assets-remove-template', async (event, raw: unknown) => {
      requireKnowledgeLibraryFrame(event)
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('无效的工程模板卸载请求')
      const { templateId, version, contentFingerprint } = raw as Record<string, unknown>
      if (typeof templateId !== 'string' || typeof version !== 'string' || typeof contentFingerprint !== 'string') {
        throw new Error('无效的工程模板卸载请求')
      }
      const owner = window
      const frame = event.senderFrame
      if (owner === undefined || frame === null) return false
      const removal = studioProjectRuntime.prepareTemplateRemoval({ templateId, version, contentFingerprint })
      const { response } = await dialog.showMessageBox(owner, {
        title: '卸载工程模板',
        type: 'question',
        message: `卸载 ${removal.title} ${version}？`,
        detail: '此版本将从本机移除。已生成的工程仍可打开和编译。',
        buttons: ['取消', '卸载'], cancelId: 0, defaultId: 0,
      })
      if (response !== 1 || owner !== window || event.senderFrame !== frame) return false
      requireKnowledgeLibraryFrame(event)
      removal.remove()
      return true
    })
    ipcMain.handle('desktop:studio-assets-download', async (event, raw: unknown) => {
      requireKnowledgeLibraryFrame(event)
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('无效的桌面资源下载请求')
      const input = raw as Record<string, unknown>
      const skillId = input['skillId']
      const version = input['version']
      const contentFingerprint = input['contentFingerprint']
      const sourceId = input['sourceId']
      if (typeof skillId !== 'string' || typeof version !== 'string' || typeof contentFingerprint !== 'string'
        || (sourceId !== undefined && typeof sourceId !== 'string')) {
        throw new Error('无效的桌面资源下载请求')
      }
      const archive = await studioProjectRuntime.knowledgeArchive({ skillId, version, contentFingerprint,
        ...(typeof sourceId === 'string' ? { sourceId } : {}) })
      try {
        return await beginKnowledgeArchiveInstall(event, 'library', archive.temporary, archive.file, archive.entry.archive.archiveFormat, {
          release: { skillId, version, contentFingerprint, sha256: archive.entry.archive.sha256 },
          distribution: archive.entry.distribution,
        })
      } catch (error) {
        rmSync(archive.temporary, { recursive: true, force: true })
        throw error
      }
    })
    for (const [prefix, scope] of [['knowledge-skills', 'project'], ['knowledge-library', 'library']] as const) {
      ipcMain.handle('desktop:' + prefix + '-install-directory', async event => {
        const projectRoot = installScope(event, scope)
        const owner = window
        if (owner === undefined) return null
        const selected = await dialog.showOpenDialog(owner, { title: '选择知识库 Skill 目录', properties: ['openDirectory'] })
        const directory = selected.filePaths[0]
        if (selected.canceled || directory === undefined || owner !== window || !isStudioFrame(event)) return null
        if (installScope(event, scope) !== projectRoot) return null
        return beginKnowledgeSkillInstall(event, directory, 'directory', scope)
      })
      ipcMain.handle('desktop:' + prefix + '-install-zip', async event => {
        const projectRoot = installScope(event, scope)
        const owner = window
        if (owner === undefined) return null
        const selected = await dialog.showOpenDialog(owner, {
          title: '选择知识库归档', properties: ['openFile'],
          filters: [{ name: '知识库归档', extensions: ['7z', 'zip'] }],
        })
        const file = selected.filePaths[0]
        if (selected.canceled || file === undefined || owner !== window || !isStudioFrame(event)) return null
        if (installScope(event, scope) !== projectRoot) return null
        const temporary = mkdtempSync(join(tmpdir(), 'kb-import-'))
        try {
          return await beginKnowledgeArchiveInstall(event, scope, temporary, file, /\.7z$/iu.test(file) ? '7z' : 'zip')
        } catch (error) {
          rmSync(temporary, { recursive: true, force: true })
          throw error
        }
      })
      ipcMain.handle('desktop:' + prefix + '-confirm-install', (event, raw: unknown) => {
        const pending = takeKnowledgeInstall(event, raw, scope)
        try { pending.install() } finally { pending.cleanup() }
        return knowledgeSkillsView(pending.projectRoot)
      })
      ipcMain.handle('desktop:' + prefix + '-cancel-install', (event, raw: unknown) => {
        takeKnowledgeInstall(event, raw, scope).cleanup()
      })
    }
    ipcMain.handle('desktop:knowledge-skills-list', event =>
      knowledgeSkillsView(requireKnowledgeSkillFrame(event, 'read'), !switchingWorkspace()))
    ipcMain.handle('desktop:knowledge-library-list', event => {
      requireKnowledgeLibraryFrame(event, 'read')
      return knowledgeSkillsView()
    })
    ipcMain.handle('desktop:vendor-sources-list', async event => {
      requireKnowledgeLibraryFrame(event, 'read')
      return vendorCatalog.refresh()
    })
    ipcMain.handle('desktop:vendor-sources-suggestions', event => {
      requireKnowledgeLibraryFrame(event, 'read')
      return vendorIndexEntries
    })
    ipcMain.handle('desktop:vendor-sources-pick-directory', async event => {
      requireKnowledgeLibraryFrame(event)
      const owner = BrowserWindow.fromWebContents(event.sender)
      if (owner === null) throw new Error('应用窗口不可用')
      const selection = await dialog.showOpenDialog(owner, { title: '选择本地厂商源目录', properties: ['openDirectory'] })
      return selection.canceled ? null : selection.filePaths[0] ?? null
    })
    ipcMain.handle('desktop:vendor-sources-add', async (event, raw: unknown) => {
      requireKnowledgeLibraryFrame(event)
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('厂商源添加请求无效')
      const input = raw as Record<string, unknown>
      const kind = input['kind']
      const location = input['location']
      const label = input['label']
      if ((kind !== 'https' && kind !== 'directory') || typeof location !== 'string'
        || (label !== undefined && (typeof label !== 'string' || label.length > 80))) throw new Error('厂商源添加请求无效')
      vendorSourceStore.add({ kind, location, ...(typeof label === 'string' ? { label } : {}) })
      return vendorCatalog.refresh(true)
    })
    ipcMain.handle('desktop:vendor-sources-update', async (event, raw: unknown) => {
      requireKnowledgeLibraryFrame(event)
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('厂商源更新请求无效')
      const input = raw as Record<string, unknown>
      const id = input['id']
      const label = input['label']
      const enabled = input['enabled']
      if (typeof id !== 'string' || (label !== undefined && (typeof label !== 'string' || label.length > 80))
        || (enabled !== undefined && typeof enabled !== 'boolean')) throw new Error('厂商源更新请求无效')
      vendorSourceStore.update(id, { ...(typeof label === 'string' ? { label } : {}), ...(typeof enabled === 'boolean' ? { enabled } : {}) })
      return vendorCatalog.refresh(true)
    })
    ipcMain.handle('desktop:vendor-sources-remove', async (event, id: unknown) => {
      requireKnowledgeLibraryFrame(event)
      if (typeof id !== 'string' || id === '') throw new Error('厂商源移除请求无效')
      vendorSourceStore.remove(id)
      return vendorCatalog.refresh(true)
    })
    ipcMain.handle('desktop:vendor-sources-refresh', async event => {
      requireKnowledgeLibraryFrame(event, 'read')
      return vendorCatalog.refresh(true)
    })
    ipcMain.handle('desktop:project-knowledge-associate', (event, raw: unknown) => {
      const projectRoot = requireKnowledgeSkillFrame(event)
      if (process.env.MCU_SANDBOX_MODE === 'read-only') throw new Error('当前为只读模式，无法关联知识包。')
      if (typeof raw !== 'object' || raw === null) throw new Error('无效的知识包关联请求。')
      const input = raw as Partial<ProjectKnowledgeAssociationInput>
      const target = input.target
      const revision = input.detailsRevision
      if (input.projectRoot !== projectRoot || typeof target !== 'object' || target === null
        || typeof target.skillId !== 'string' || typeof target.version !== 'string'
        || typeof target.contentFingerprint !== 'string' || typeof target.part !== 'string' || typeof target.packageName !== 'string'
        || !(revision === null || (typeof revision === 'string' && /^sha256:[a-f0-9]{64}$/u.test(revision)))) {
        throw new Error('工程关联资料无效，请重新读取。')
      }
      const store = knowledgeSkillStore()
      const { part, packageName, skillId, version, contentFingerprint } = target
      store.updateProjectReference(projectReferenceTarget(projectRoot), () => {
        const entry = store.get(skillId, version)
        if (entry === undefined || entry.contentFingerprint !== contentFingerprint) throw new Error('知识包版本不可用。')
        const problem = knowledgeTargetProblem(store, entry, part, packageName)
        if (problem !== undefined) throw new Error(problem)
        return prepareProjectKnowledgeAssociation(projectRoot, { part, packageName }, { skillId, version, contentFingerprint }, revision)
      })
    })
    ipcMain.handle('desktop:knowledge-skills-pin', (event, raw: unknown) => {
      const projectRoot = requireKnowledgeSkillFrame(event)
      if (typeof raw !== 'object' || raw === null) throw new Error('无效的知识库锁定请求')
      const input = raw as Partial<KnowledgeSkillPinInput>
      if (input.projectRoot !== projectRoot || typeof input.skillId !== 'string' || typeof input.version !== 'string'
        || typeof input.contentFingerprint !== 'string') throw new Error('无效的知识库锁定请求')
      const store = knowledgeSkillStore()
      const { skillId, version, contentFingerprint } = input
      store.updateProjectReference(projectReferenceTarget(projectRoot), () => {
        const entry = store.get(skillId, version)
        if (entry === undefined || entry.contentFingerprint !== contentFingerprint) throw new Error('知识库版本不可用')
        const lock = readProjectKnowledgeLock(projectRoot)
        if (lock.status === 'invalid' || lock.part === undefined || lock.packageName === undefined) {
          throw new Error(lock.problem ?? '请先设置工程的 MCU 料号与封装')
        }
        const targetProblem = knowledgeTargetProblem(store, entry, lock.part, lock.packageName)
        if (targetProblem !== undefined) throw new Error(targetProblem)
        const previous = lock.skills
        const next = [...previous.filter(pin => pin.skillId !== skillId), { skillId, version, contentFingerprint }]
        return { previous, next, save: () => { saveProjectKnowledgePins(projectRoot, next, previous) } }
      })
      return knowledgeSkillsView(projectRoot)
    })
    ipcMain.handle('desktop:knowledge-skills-unpin', (event, raw: unknown) => {
      const projectRoot = requireKnowledgeSkillFrame(event)
      if (typeof raw !== 'object' || raw === null) throw new Error('无效的知识库解锁请求')
      const input = raw as { projectRoot?: unknown; skillId?: unknown }
      if (input.projectRoot !== projectRoot || typeof input.skillId !== 'string') throw new Error('无效的知识库解锁请求')
      const store = knowledgeSkillStore()
      store.updateProjectReference(projectReferenceTarget(projectRoot), () => {
        const previous = readProjectKnowledgePins(projectRoot)
        const next = previous.filter(pin => pin.skillId !== input.skillId)
        return { previous, next, save: () => { saveProjectKnowledgePins(projectRoot, next, previous) } }
      })
      return knowledgeSkillsView(projectRoot)
    })
    ipcMain.handle('desktop:knowledge-skills-remove', (event, raw: unknown) => {
      const projectRoot = requireKnowledgeSkillFrame(event)
      if (typeof raw !== 'object' || raw === null) throw new Error('无效的知识库卸载请求')
      const input = raw as Partial<KnowledgeSkillRemoveInput>
      if (input.projectRoot !== projectRoot || typeof input.skillId !== 'string' || typeof input.version !== 'string') {
        throw new Error('无效的知识库卸载请求')
      }
      const store = knowledgeSkillStore()
      const lock = syncProjectKnowledgeReference(store, workspaceRealPath(projectRoot))
      if (lock.status === 'invalid') throw new Error(lock.problem ?? '无法核对当前工程知识锁')
      if (lock.skills.some(pin => pin.skillId === input.skillId && pin.version === input.version)) throw new Error('请先解除当前工程的版本锁定')
      registeredProjectKnowledgeReferences(store)
      store.remove(input.skillId, input.version)
      return knowledgeSkillsView(projectRoot)
    })
    ipcMain.handle('desktop:knowledge-library-remove', async (event, raw: unknown) => {
      requireKnowledgeLibraryFrame(event)
      const pin = generatorPin(raw)
      const owner = window
      const frame = event.senderFrame
      if (owner === undefined || frame === null) return null
      const store = knowledgeSkillStore()
      const syncCurrentProject = () => {
        const projectRoot = buildProjectForSender(event)
        if (projectRoot !== undefined) syncProjectKnowledgeReference(store, workspaceRealPath(projectRoot))
      }
      syncCurrentProject()
      const removal = prepareKnowledgeLibraryRemoval(store, pin)
      const referenced = removal.projectRoots.length > 0
      const { response } = await dialog.showMessageBox(owner, {
        title: '卸载知识包',
        type: referenced ? 'warning' : 'question',
        message: `卸载 ${removal.title} ${pin.version}？`,
        detail: referenced
          ? ['以下工程绑定了此版本。卸载后，这些工程将暂时无法使用该知识包，可重新安装原包或换绑其他版本。', '', ...removal.projectRoots].join('\n')
          : '此版本将从本机知识库移除。',
        buttons: ['取消', '卸载'], cancelId: 0, defaultId: 0,
      })
      if (response !== 1 || owner !== window || event.senderFrame !== frame) return null
      requireKnowledgeLibraryFrame(event)
      syncCurrentProject()
      removal.remove()
      return knowledgeSkillsView()
    })
    ipcMain.handle('desktop:knowledge-skills-forget-offline-project', async (event, raw: unknown) => {
      const projectRoot = requireKnowledgeSkillFrame(event)
      if (typeof raw !== 'object' || raw === null) throw new Error('无效的离线工程登记请求')
      const input = raw as { projectRoot?: unknown; opId?: unknown }
      if (input.projectRoot !== projectRoot || typeof input.opId !== 'string' || !/^[\da-f-]{36}$/u.test(input.opId)) {
        throw new Error('无效的离线工程登记请求')
      }
      const store = knowledgeSkillStore()
      const registration = offlineProjectKnowledgeReferences(store).find(row => row.opId === input.opId)
      if (registration === undefined || sameWorkspace(registration.projectRoot, projectRoot)) {
        throw new Error('该工程的离线登记已变更，请重新读取')
      }
      const owner = window
      if (owner === undefined) return null
      const { response } = await dialog.showMessageBox(owner, {
        title: '解除离线工程知识登记', type: 'question',
        message: '解除此离线工程在本机知识库中的版本保护？',
        detail: [registration.projectRoot, ...registration.pins.map(pin => `${pin.skillId}@${pin.version}`)].join('\n'),
        buttons: ['取消', '解除登记'], cancelId: 0, defaultId: 0,
      })
      if (response !== 1 || owner !== window || requireKnowledgeSkillFrame(event) !== projectRoot) return null
      if (!forgetOfflineProjectKnowledgeReference(store, registration.opId, registration)) {
        throw new Error('该工程的离线登记已变更，请重新读取')
      }
      return knowledgeSkillsView(projectRoot)
    })
    registerWorkspaceIpc(ipcMain, {
      runtime: workspace, windows: projectWindows, workspaces: registry,
      acceptsOperations: () => acceptingOperations, configuringModel: () => configuringModel,
      canReadFiles: () => acceptingOperations && !dataMaintenance && !dataRestartPending,
      isFrame: event => isLocalDshFrame(event, registeredFrame(event)),
      windowId: event => windowIdForSender(event.sender),
      createdRoot: frame => createdProjectRoots.get(frame),
      assertRootAllowed: assertWorkspaceRootAllowed,
      archived: (workspaceId, sessionId) => readSessionState(dataRoot).archivedSessionIds.includes(`${workspaceId}:${sessionId}`),
      hasSavedSession: (workspaceId, sessionId) => readCodingSessionEntries(readableStateRoot(workspaceId)).some(row => row.id === sessionId),
      activeTasks, assertNoPendingBuildSwitch, waitForHostExits: waitForPendingHostExits,
      createHost: (root, workspaceId, sessionId) => createClient('coding', root, workspaceId, sessionId),
      lastSessionInWindow: id => lastWindowSessions.get(id),
      rememberProjectRoot,
      moveWindow: (id, root) => { if (windowsById.has(id)) shell.moveWindowToProject(id, root) },
      pushView, selectSession: selectSessionInWindow, focusWindow: focusWindowById, pushCatalog: pushWorkspaceCatalogChange,
    })
    ipcMain.handle('desktop:coding-knowledge', async (event, payload: unknown) => {
      const input = parseHostParams('codingKnowledge', payload)
      if (!input.ok) throw new Error(input.error.message)
      const owner = workspace.client
      const active = () => acceptingOperations && !workspace.busy && workspace.client === owner
        && isLocalDshFrame(event, registeredFrame(event))
        && matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, input.value.context)
      if (!active()) throw new Error('Inactive knowledge context')
      const result = await owner.call('codingKnowledge', input.value)
      if (!active()) throw new Error('Inactive knowledge context')
      return result
    })
    ipcMain.handle('desktop:coding-action', async (event, payload: unknown): Promise<DshCodingActionResult> => {
      if (!acceptingOperations || !isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      const input = parseHostParams('codingAction', payload)
      if (!input.ok) throw new Error(input.error.message)
      if (input.value.kind === 'revertChanges') throw new Error('Use the Git changes confirmation to revert')
      if (workspace.busy) return workspaceBusyReply
      // 原版权限选择器已持有完全权限风险确认；这里只校验可信 DSH 帧与会话上下文。
      const owner = workspace.client
      if (!matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, input.value.context)) {
        return { error: { code: 'session/inactive', message: '会话已切换，请重试。' } }
      }
      const action = input.value
      const { workspaceId, sessionId } = action.context
      const archived = readSessionState(dataRoot).archivedSessionIds
      const target = action.kind === 'switchSession' || action.kind === 'renameSession' ? action.targetSessionId ?? sessionId : sessionId
      if (archived.includes(`${workspaceId}:${target}`) && action.kind !== 'createSession'
        && action.kind !== 'selectModel' && action.kind !== 'setPermissionMode' && action.kind !== 'abort') {
        throw new Error('会话已归档，请先取消归档。')
      }
      const startupSessionId = workspace.bindingFor(owner)?.startupSessionId
      const request = action.kind === 'createSession' && action.reuseInitial === true && startupSessionId !== undefined
        && archived.includes(`${workspaceId}:${startupSessionId}`) ? { ...action, reuseInitial: false } : action
      const details = { ...action.context, operation: action.kind === 'goal' ? action.operation : undefined, hostPid: owner.pid }
      if (action.kind === 'goal') diagnostic('goal.request', details)
      const pending = pendingCodingActions.get(owner) ?? new Set<CodingAction>()
      pending.add(request)
      pendingCodingActions.set(owner, pending)
      try {
        const result = await owner.call('codingAction', request)
        if (workspace.client !== owner) throw new Error('Inactive Coding Host')
        // 切换即默认：Host 成功切换后把同一模型路由写入全局偏好；失败不影响本次切换。
        if (input.value.kind === 'selectModel') {
          try {
            const model = owner.snapshot()?.coding?.model
            writePreferences(dataRoot, {
              ...readPreferences(dataRoot),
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
      } finally {
        pending.delete(request)
        if (pending.size === 0) pendingCodingActions.delete(owner)
      }
    })
    ipcMain.handle('desktop:coding-attachment', async (event, payload: unknown) => {
      const input = parseHostParams('codingAttachment', payload)
      const owner = workspace.client
      if (!input.ok || workspace.busy || !isLocalDshFrame(event, registeredFrame(event))
        || !matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, input.value.context)) throw new Error('Inactive attachment context')
      const result = await owner.call('codingAttachment', input.value)
      if (workspace.client !== owner || !isLocalDshFrame(event, registeredFrame(event))
        || !matchesCodingContext(owner.instanceId, owner.snapshot()?.coding, input.value.context)) throw new Error('Inactive attachment context')
      return result
    })
    ipcMain.handle('desktop:host-restart', async event => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      return restartHostClient()
    })
  } else {

  ipcMain.handle('desktop:select-workspace', async (event, hostInstanceId: unknown) => {
    if (!acceptingOperations || workspace.busy || (hostInstanceId !== undefined && !sameInstance({ hostInstanceId }))) return false
    workspace.setBusy(true)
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
      assertWorkspaceRootAllowed(next)
      // 目标工程已经开着窗口时只聚焦，不替换全局 client、不改本窗口归属。
      const openWindow = projectWindows.windowForProject(next)
      const senderWindow = windowIdForSender(event.sender)
      if (openWindow !== undefined && openWindow !== senderWindow) {
        focusWindowById(openWindow)
        return true
      }
      const { tasks } = await activeTasks()
      if (tasks.length > 0) return false
      // 目录选择与等待期间都可能被替换成新的 junction 目标；启动 Host 前重新校验边界。
      assertWorkspaceRootAllowed(next)
      await workspace.client.dispose()
      cachedApiKey = loadCredential(next) ?? process.env.MCU_MODEL_API_KEY ?? ''
      const replacement = createClient(sessionMode, next)
      workspace.publish(replacement, next)
      await replacement.start()
      const switched = windowIdForSender(event.sender)
      if (switched !== undefined && shellWiring) shell.moveWindowToProject(switched, workspace.root)
      pushView()
      return true
    } finally {
      workspace.setBusy(false)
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
      const result = await workspace.client.call('prompt', {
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
    return workspace.client.call('decide', parsed.value)
  })

  ipcMain.handle('desktop:human', async (_event, payload: unknown) => {
    const parsed = parseHostParams('human', payload)
    if (!parsed.ok) throw new Error(parsed.error.message)
    if (!sameInstance(payload)) return false
    return workspace.client.call('human', parsed.value)
  })

  ipcMain.handle('desktop:abort', async (_event, payload: unknown) => {
    const parsed = parseHostParams('abort', payload)
    if (!parsed.ok) throw new Error(parsed.error.message)
    if (!sameInstance(payload)) return false
    return workspace.client.call('abort', parsed.value)
  })

  ipcMain.handle('desktop:build-log', async (_event, payload: unknown) => {
    const parsed = parseHostParams('buildLog', payload)
    if (!parsed.ok) throw new Error(parsed.error.message)
    if (!sameInstance(payload)) return undefined
    try {
      return await workspace.client.call('buildLog', parsed.value)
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
    if (apiKey !== undefined) saveCredential(workspace.root, apiKey)
    return workspace.client.call('configureModel', {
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
    const result = await workspace.client.call('createSession', name === undefined || name.trim() === '' ? {} : { name: name.trim() })
    return result.sessionId === '' ? undefined : result.sessionId
  })

  ipcMain.handle('desktop:switch-session', async (_event, sessionId: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    if (typeof sessionId !== 'string' || sessionId === '') throw new Error('invalid session id')
    return workspace.client.call('switchSession', { sessionId })
  })

  ipcMain.handle('desktop:rename-session', async (_event, sessionId: unknown, name: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    if (typeof sessionId !== 'string' || sessionId === '') throw new Error('invalid session id')
    if (typeof name !== 'string' || name.trim() === '') throw new Error('invalid session name')
    return workspace.client.call('renameSession', { sessionId, name: name.trim() })
  })

  ipcMain.handle('desktop:remove-session', async (_event, sessionId: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    if (typeof sessionId !== 'string' || sessionId === '') throw new Error('invalid session id')
    return workspace.client.call('removeSession', { sessionId })
  })

  ipcMain.handle('desktop:list-files', async (_event, path: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return []
    if (path !== undefined && typeof path !== 'string') throw new Error('invalid path')
    const result = await workspace.client.call('listFiles', path === undefined || path === '' ? {} : { path })
    return result.entries
  })

  ipcMain.handle('desktop:read-file', async (_event, path: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return undefined
    if (typeof path !== 'string' || path === '') throw new Error('invalid path')
    return workspace.client.call('readFile', { path })
  })

  ipcMain.handle('desktop:revert-changes', async (_event, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) {
      return { reverted: [], conflicts: [] }
    }
    return workspace.client.call('revertChanges', undefined)
  })

  ipcMain.handle('desktop:compact-context', async (_event, instructions: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    if (instructions !== undefined && typeof instructions !== 'string') throw new Error('invalid instructions')
    return workspace.client.call('compactContext', instructions === undefined || instructions.trim() === '' ? {} : { instructions: instructions.trim() })
  })

  ipcMain.handle('desktop:terminal-open', async (_event, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return { id: '' }
    return workspace.client.call('terminalOpen', undefined)
  })

  ipcMain.handle('desktop:terminal-input', async (_event, data: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    if (typeof data !== 'string') throw new Error('invalid terminal input')
    return workspace.client.call('terminalInput', { data })
  })

  ipcMain.handle('desktop:terminal-resize', async (_event, cols: unknown, rows: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    if (typeof cols !== 'number' || typeof rows !== 'number') throw new Error('invalid terminal size')
    return workspace.client.call('terminalResize', { cols: Math.trunc(cols), rows: Math.trunc(rows) })
  })

  ipcMain.handle('desktop:terminal-close', async (_event, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return false
    return workspace.client.call('terminalClose', undefined)
  })

  ipcMain.handle('desktop:git-status', async (_event, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return { status: '', diff: '' }
    return workspace.client.call('gitStatus', undefined)
  })

  ipcMain.handle('desktop:list-models', async (_event, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return []
    try {
      const result = await workspace.client.call('listModels', undefined)
      return result.models
    } catch {
      return []
    }
  })

  ipcMain.handle('desktop:read-command-output', async (_event, toolCallId: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return undefined
    if (typeof toolCallId !== 'string' || toolCallId === '') throw new Error('invalid toolCallId')
    try {
      return await workspace.client.call('readCommandOutput', { toolCallId })
    } catch {
      return undefined
    }
  })

  ipcMain.handle('desktop:search-files', async (_event, query: unknown, path: unknown, hostInstanceId: unknown) => {
    if (hostInstanceId !== undefined && !sameInstance({ hostInstanceId })) return { matches: [], truncated: false }
    if (typeof query !== 'string' || query.trim() === '') return { matches: [], truncated: false }
    if (path !== undefined && typeof path !== 'string') throw new Error('invalid path')
    return workspace.client.call('searchFiles', {
      query: query.trim(),
      ...(path === undefined || path === '' ? {} : { path }),
    })
  })

  ipcMain.handle('desktop:switch-mode', async (_event, mode: unknown) => {
    // 会话模式在装配时固定：切换等于“结束当前会话，用另一模式开新会话”。
    if (!acceptingOperations || workspace.busy) return false
    if (mode !== 'chat' && mode !== 'task' && mode !== 'coding') throw new Error('invalid session mode')
    workspace.setBusy(true)
    try {
      const { tasks } = await activeTasks()
      if (tasks.length > 0) return false
      const binding = currentHostBinding()
      await workspace.client.dispose()
      const replacement = createClient(mode, binding.root, binding.workspaceId)
      workspace.publish(replacement)
      await replacement.start()
      pushView()
      return true
    } finally {
      workspace.setBusy(false)
    }
  })

  ipcMain.handle('desktop:host-restart', async () => restartHostClient())
  }

  app.whenReady().then(async () => {
    const registry = workspaceRegistry()
    // 新布局不做旧 ID 数据迁移；只把当前登记写回 canonical ID。
    try { registry.persistIndex() }
    catch (error) { diagnostic('workspace.index-write-failed', diagnosticError(error)) }
    loadProjectRoots()
    if (localDsh && existsSync(appPaths.knowledgeDir)) {
      const store = new KnowledgeSkillStore({ root: appPaths.knowledgeDir })
      try {
        store.recover()
        registeredProjectKnowledgeReferences(store)
        // Session pins are no longer an execution input; remove legacy references once.
        for (const reference of store.references()) {
          if (reference.kind !== 'session') continue
          try { store.removeReference(reference.target, 'session') }
          catch (error) { diagnostic('knowledge.session-reference-cleanup-failed', diagnosticError(error)) }
        }
      } catch (error) { diagnostic('knowledge.recovery-failed', diagnosticError(error)) }
    }
    if (localDsh) await configureLocalDshSession(electron.session.fromPartition(localDshPartition), app.isPackaged
      ? join(process.resourcesPath, 'dsh-desktop') : join(here, '../../..', 'dist', 'dsh', 'desktop'),
    { watchRoutes: !app.isPackaged && process.env.MCU_DSH_DEV === '1', getTheme: readLocalDshTheme })
    // 兼容桌面（--compat-desktop）仍可按工作区读取加密凭据；DSH 模式凭据由 Pi auth.json 管理。
    const stored = localDsh ? undefined : loadCredential(workspace.root)
    if (stored !== undefined) {
      cachedApiKey = stored
      workspace.publish(createClient(sessionMode, initialHostRoot))
    }
    if (localDsh && process.platform === 'win32') installWindowsApplicationMenu()
    // 先启动 Host，主窗口可以在握手期间加载。
    void workspace.client.start().catch((error: unknown) => {
      diagnostic('host.start-failed', diagnosticError(error))
      console.error('HOST_START_FAILED', error instanceof Error ? error.message : String(error))
      pushView()
    })
    window = createWindow()
    if (localDsh && !app.isPackaged && process.env.MCU_DSH_DEV === '1' && !e2e && !smoke) {
      startDevReload({
        directory: join(here, '../../..', '.cache', 'dsh-dev'),
        reload: () => {
          if (window === undefined || window.isDestroyed()) return
          window.webContents.reload()
        },
        restartHost: restartHostClient,
        log: message => console.log(`[dev] ${message}`),
      })
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length > 0) return
      if (localDsh) {
        void showStudioWindow()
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
    if (localDsh) {
      void shell.requestQuit()
      return
    }
    // 不再无条件退出：非显式退出时保留应用级协调器并尝试恢复首页。
    void shell.windowsAllClosed()
  })
}
