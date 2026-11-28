/** Electron main：单实例、最小 preload、IPC 转发；Host 在独立 utilityProcess 里。 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codingQueryAt, codingQueryResultAt, matchesCodingContext, parseHostParams, type ProjectKnowledgeView, type SessionMode } from '@agent-desktop/desktop-protocol'
import { createElectronHostTransport } from './electron-host.js'
import { createHostClient, type HostClient } from './host-client.js'
import { startReplacementHost } from './workspace-host.js'
import { restartHostWithLock } from './restart-host.js'
import { configureLocalDshSession, isLocalDshFrame, localDshEntry, localDshPartition, localDshScheme } from './local-dsh.js'
import { UserTerminals } from './user-terminals.js'
import { parseMcpServer, readMcpSettings, removeMcpServer, saveMcpServer } from './mcp-settings.js'
import { grantMcpTrust, migrateMcpTrustWorkspaceIds, mcpServerTrusted, revokeMcpTrust } from './mcp-trust.js'
import type { McpServerConfig } from '@agent-desktop/mcp-client'
import { deletePromptTemplate, installStarterPromptTemplates, listPromptTemplates, savePromptTemplate, type PromptTemplateScope } from './prompt-templates.js'
import { NativeOpen } from './native-open.js'
import { LocalWorkspaces, workspaceIdForPath } from './local-workspaces.js'
import { DEFAULT_NOTIFICATION_PREFERENCES, readPreferences, validatePreferencesPatch, writePreferences } from './preferences.js'
import { notificationStatus, parseNotificationEvent, shouldShowNotification, TEST_NOTIFICATION } from './notifications.js'
import { captionLabels, WINDOWS_APPEARANCE_CHANNEL, WINDOWS_MENU_CHANNEL, WINDOWS_TITLEBAR_HEIGHT } from './windows-layout.js'
import type { MenuItemConstructorOptions } from 'electron'
import { readSessionExport } from './session-export.js'
import { migrateSessionStateIds, mutateSessionState, readSessionState, type SessionStateAction } from './session-state.js'
import { readCodingSessionCatalog } from '@agent-desktop/desktop-host/session-catalog'
import { bestHistoricalSessionId, lastSessionIdFor } from './session-start.js'
import { needsQuitConfirmation, quitPrompt } from './quit-guard.js'
import { createLifecycleDiagnostics, diagnosticError } from './lifecycle-diagnostics.js'
import { SettingsDocument } from './settings-document.js'
import { revertCodingChanges } from './change-revert.js'
import { queryCodingSessions, type CodingQueryWorkspace } from '@agent-desktop/desktop-host/coding-session-queries'
import { optionalAbsolutePath } from '@agent-desktop/agent-host/path-safety'
import { canonicalWorkspaceRoot, sameWorkspace, workspaceLegacyId } from '@agent-desktop/agent-host/workspace-identity'
import { ProjectWindowRegistry } from './project-window-registry.js'
import { readProjectDetails, saveProjectDetails } from './project-config.js'
import { planProjectCancellation, samePendingTurn } from './project-cancel.js'
import { ShellLifecycle, type DiagnosticInput, type PendingAgentTurn, type PendingOperation, type PendingSnapshot, type ProjectCloseDecision, type ReleaseEvidence } from './shell-lifecycle.js'
import { renderHomeHtml, type HomeOperationView } from './home-view.js'
import { packagedKnowledgeEnvironment, knowledgeEnabledForSession } from './knowledge-resources.js'
import { detectProjectMcuPart } from './project-mcu.js'
import { syncProjectSkills } from '@agent-desktop/desktop-host/knowledge'
import { importKnowledgePackage, listKnowledgePackages, openKnowledgeBrowserStore, readKnowledgeDocument, readKnowledgeEvidence } from './knowledge-browser.js'
import { KnowledgeReferences } from '@agent-desktop/knowledge-assets'
import { assertWorkspaceRootOutsideData, migrateLegacyUserData, prepareAppPaths, resolveAppPaths } from './app-paths.js'
import { migrateKnowledgeWorkspaceIds, migratePermissionGrantWorkspaceIds, workspaceIdMappings } from './workspace-id-migration.js'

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

let workspaceRoot = initialWorkspaceRoot()
const appPaths = resolveAppPaths({ appData: app.getPath('appData'), argv: process.argv })

function assertWorkspaceRootAllowed(root: string): void {
  // E2E 夹具仍把临时 profile 放在工程内；这是测试隔离目录，不是真实用户数据。
  // 生产与 CDP 路径不豁免。
  if (e2e) return
  assertWorkspaceRootOutsideData(root, appPaths)
}

assertWorkspaceRootAllowed(workspaceRoot)
prepareAppPaths(appPaths)
app.setPath('userData', appPaths.electronProfile)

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
  : appPaths.logsDir
const diagnostic = createLifecycleDiagnostics(diagnosticDirectory)
diagnostic('main.start')
if (configuredWorkspaceRoot === undefined || configuredWorkspaceRoot.trim() === '') {
  diagnostic('workspace.default-root', { reason: app.isPackaged ? 'documents' : 'cwd' })
}

/**
 * 料号或知识绑定变化后同步项目知识库 Skill。
 *
 * 目录清单由 `MCU_KNOWLEDGE_SKILL_CATALOG` 显式提供；未配置时不做任何事，
 * 与知识工具/资产一样保持“可用才接线”。同步失败只记录诊断，不影响工程资料或绑定保存。
 */
function syncKnowledgeSkills(projectRoot: string): void {
  const catalogFile = process.env['MCU_KNOWLEDGE_SKILL_CATALOG']?.trim()
  if (catalogFile === undefined || catalogFile === '') return
  try {
    syncProjectSkills({
      workspaceRoot: projectRoot,
      preferenceDirectory: appPaths.home,
      catalogFile,
    })
  } catch (error) {
    diagnostic('knowledge.skill-sync-failed', { reason: error instanceof Error ? error.message : String(error) })
  }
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
  : require.resolve('@agent-desktop/desktop-host/process')

let client: HostClient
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
  return localWorkspaces ??= new LocalWorkspaces(appPaths.workspacesIndex, workspaceRoot)
}

function persistedWorkspaceId(root: string): string {
  const registry = workspaceRegistry()
  const entry = [...registry.list(), ...registry.listDetached()].find(row => sameWorkspace(row.path, root))
  return entry?.workspaceId ?? workspaceIdForPath(root)
}
let quitConfirmed = false
let quitting: Promise<void> | undefined
let workspaceBusy = false
/** 工程窗与首页的登记表；窗口本身由 main 持有，登记表只做身份与去重。 */
const projectWindows = new ProjectWindowRegistry()
const windowsById = new Map<string, InstanceType<typeof BrowserWindow>>()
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
  const configured = optionalAbsolutePath('MCU_MCP_CONFIG', process.env.MCU_MCP_CONFIG)
  if (configured !== undefined) return configured
  return mode === 'coding' ? join(root, '.mcu-desktop', 'mcp.json') : undefined
}

function configuredPiAgentDir(): string | undefined {
  const configured = readPreferences(appPaths.home).uiEnvironment?.agentDir
  const fromEnv = process.env.MCU_PI_AGENT_DIR
  const value = configured !== undefined && configured.trim() !== '' ? configured
    : fromEnv !== undefined && fromEnv.trim() !== '' ? fromEnv : undefined
  if (value !== undefined && !isAbsolute(value)) throw new Error('MCU_PI_AGENT_DIR must be an absolute path')
  return value
}

function createClient(mode: SessionMode, root = workspaceRoot): HostClient {
  const mcpConfigPath = mcpConfigPathFor(root, mode)
  const piAgentDir = configuredPiAgentDir()
  const packagedRg = app.isPackaged ? join(process.resourcesPath, 'rg.exe') : undefined
  // 打包后知识资源从安装目录读取；缺清单时不注入，知识调用按配置原因失败，普通 Coding 不受影响。
  const packagedKnowledge = app.isPackaged ? packagedKnowledgeEnvironment(process.resourcesPath, process.env) : { env: {} }
  if (app.isPackaged && process.env.MCU_KNOWLEDGE?.trim() === '1' && packagedKnowledge.problem !== undefined) {
    diagnostic('knowledge.resources-unavailable', { reason: packagedKnowledge.problem.slice(0, 300) })
  }
  const knowledgeEnabled = mode === 'coding' && knowledgeEnabledForSession(process.env, packagedKnowledge)
  const next = createHostClient({
    transport: createElectronHostTransport({
      entry: hostEntry,
      diagnostic,
      env: {
        ...process.env,
        ...packagedKnowledge.env,
        ...(knowledgeEnabled ? { MCU_KNOWLEDGE: '1' } : {}),
        ...(packagedRg === undefined || !existsSync(packagedRg) ? {} : { MCU_RG_PATH: packagedRg }),
        MCU_SESSION_MODE: mode,
        // Host 使用 Main 持久化的 workspace ID，不在 Host 内重新推断。
        MCU_WORKSPACE_ID: persistedWorkspaceId(root),
        // 用户级偏好目录：Host 只读，Main 是唯一写入者（见 preferences.ts）。
        MCU_PREFERENCE_DIR: appPaths.home,
        ...(piAgentDir === undefined ? {} : { MCU_PI_AGENT_DIR: piAgentDir }),
        MCU_EVIDENCE_KEY_DIR: appPaths.evidenceKeyDir,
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
    onView: () => {
      if (client !== next) return
      if (!workspaceBusy) pushView()
    },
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
  const owner = client
  const root = workspaceRoot
  if ('projectRoot' in scope && projectIdForRoot(scope.projectRoot) !== projectIdForRoot(root)) return { known: true, items: [] }
  const hostInstanceId = owner.instanceId
  const turn = activeCodingTurn(owner)
  try {
    const tasks = await owner.activeTasks()
    if (client !== owner || owner.instanceId !== hostInstanceId || (!options.ignoreBusy && workspaceBusy)) return { known: false, items: [] }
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
    return { known: client === owner && (options.ignoreBusy === true || !workspaceBusy) && owner.instanceId === undefined && !owner.connected, items: [] }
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
  const owner = client
  const plan = planProjectCancellation(items, { workspaceRoot, turn: activeCodingTurn(owner) })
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
  if (workspaceBusy) throw new Error('工作区正在切换，请完成后重试退出')
  const owner = client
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
    await client.shutdownForExit()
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
    ? [{ root: workspaceRoot, operations: pending.items.map(toOperationView) }]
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
          ...(!e2e ? ['--mcu-studio-shell'] : []),
        ] } : {}),
    },
  })

  windowsById.set(windowId, created)
  if (shellWiring || localDsh) {
    shell.openProjectWindow(workspaceRoot, windowId)
    rememberProjectRoot(workspaceRoot)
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
    void shell.closeProjectWindow(windowId, projectWindows.projectRootForWindow(windowId) ?? workspaceRoot).then((outcome) => {
      if (outcome === 'closed' && !created.isDestroyed()) created.destroy()
    })
  })
  created.on('closed', () => {
    diagnostic('window.closed')
    windowsById.delete(windowId)
    projectWindows.detach(windowId)
    if (window === created) window = undefined
  })

  if (localDsh) void created.loadURL(localDshEntry)
  else void created.loadFile(join(here, '..', 'renderer-dist', 'index.html'))
  return created
}
/** 切换工程期间关闭会创建新窗口/新会话的入口，避免旧根登记后 client 已被替换。 */
function switchingWorkspace(): boolean {
  return workspaceBusy
}

function assertWorkspaceIdle(): void {
  if (switchingWorkspace()) throw new Error('工作区正在切换，请稍后重试')
}

/** 有未完成确认时不能替换活动 Host。 */
async function assertNoPendingBuildSwitch(projectRoot: string): Promise<void> {
  if ((client.snapshot()?.pending?.length ?? 0) > 0) {
    throw new Error('当前会话仍有待处理确认，不能切换工程')
  }
  const pending = await collectCodingPending({ projectRoot }, { ignoreBusy: true })
  if (!pending.known) throw new Error('无法核对当前工程状态，不能切换工程')
  if (pending.items.length > 0) throw new Error('当前工程仍有未完成操作，请先处理后再切换')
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
      const projectWindow = projectWindows.windowForProject(workspaceRoot)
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

  // 迁移放在单实例锁之后，避免两个实例同时写 staging/目标。
  try {
    const migration = migrateLegacyUserData({ paths: appPaths, appData: app.getPath('appData') })
    if (migration.migrated) diagnostic('app-data.migrated', { reason: migration.copied.length === 0 ? 'empty' : 'copied' })
  } catch (error) {
    diagnostic('app-data.migration-failed', diagnosticError(error))
  }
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
        const workspaceId = persistedWorkspaceId(workspaceRoot)
        const sessionId = bestHistoricalSessionId([{ workspaceId, path: workspaceRoot }])
        event.returnValue = { workspaceId, sessionId }
      } catch {
        event.returnValue = undefined
      }
    })
    // Renderer 的 localStorage 里存着按完整 workspaceId:sessionId 命名的草稿/选择；
    // 在页面脚本读取前把旧 ID 替换成 canonical ID。
    ipcMain.on('desktop:workspace-id-aliases', (event) => {
      if (!isLocalDshFrame(event, registeredFrame(event))) { event.returnValue = []; return }
      event.returnValue = [...workspaceIdMappings(workspaceRegistry().workspaceIdentityRows())]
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
    const settingsDocument = new SettingsDocument(dataRoot, file => electron.shell.openPath(file), confirmFullAccess, process.env.MCU_SANDBOX_MODE === 'read-only')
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
      return readPreferences(dataRoot)
    })
    ipcMain.handle('desktop:dsh-set-developer-tools', (event, enabled: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event)) || typeof enabled !== 'boolean') return false
      writePreferences(dataRoot, { ...readPreferences(dataRoot), developerToolsEnabled: enabled })
      return true
    })
    ipcMain.handle('desktop:dsh-set-default-permission', async (event, mode: unknown) => {
      if (!isLocalDshFrame(event, registeredFrame(event))) throw new Error('Untrusted DSH frame')
      if (mode !== 'read-only' && mode !== 'workspace-write' && mode !== 'danger-full-access') return false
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
      if (!isLocalDshFrame(event, registeredFrame(event))) return false
      try {
        const next = validatePreferencesPatch(readPreferences(dataRoot), patch)
        if (next === undefined) return false
        writePreferences(dataRoot, next)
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
      const agentDir = configuredPiAgentDir()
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
      const activeRoot = client.snapshot()?.coding?.workspaceRoot ?? workspaceRoot
      const file = mcpConfigPathFor(activeRoot, 'coding')
      if (file === undefined) throw new Error('MCP config is unavailable')
      const trustFile = appPaths.mcpTrustFile
      const workspaceId = client.snapshot()?.coding?.workspaceId ?? persistedWorkspaceId(activeRoot)
      const legacyWorkspaceId = workspaceLegacyId(activeRoot)
      const effective = (status: ReturnType<typeof readMcpSettings>) => ({
        ...status,
        servers: status.servers.map(server => ({ ...server,
          trusted: mcpServerTrusted(trustFile, workspaceId, server) || mcpServerTrusted(trustFile, legacyWorkspaceId, server) })),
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
          else {
            revokeMcpTrust(trustFile, workspaceId, server.id)
            if (legacyWorkspaceId !== workspaceId) revokeMcpTrust(trustFile, legacyWorkspaceId, server.id)
          }
          return { ...effective(status), health: client.view().snapshot?.mcp ?? [] }
        }
        case 'remove': {
          const serverId = String(input['id'] ?? '')
          const status = removeMcpServer(file, serverId)
          revokeMcpTrust(trustFile, workspaceId, serverId)
          if (legacyWorkspaceId !== workspaceId) revokeMcpTrust(trustFile, legacyWorkspaceId, serverId)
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
      return readSessionState(dataRoot)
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
      return mutateSessionState(dataRoot, action as SessionStateAction, sessionId)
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
    ipcMain.handle('desktop:project-info', async (event) => {
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined) throw new Error('Unregistered project frame')
      return {
        root: projectRoot,
        projectId: projectIdForRoot(projectRoot),
        details: readProjectDetails(projectRoot),
      }
    })
    ipcMain.handle('desktop:project-details-save', (event, input: unknown) => {
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined || !isStudioFrame(event)) throw new Error('工程资料窗口不可用')
      if (!acceptingOperations || switchingWorkspace()) throw new Error('当前无法保存工程资料')
      if (typeof input !== 'object' || input === null || !('projectRoot' in input) || input.projectRoot !== projectRoot
        || !('patch' in input)) throw new Error('工程资料所属工作区已切换')
      const details = saveProjectDetails(projectRoot, input.patch)
      // 料号确认写入后按工程声明同步项目知识库 Skill；没有配置技能目录清单时是空操作。
      syncKnowledgeSkills(projectRoot)
      return details
    })

    const knowledgeStoreFor = (event: Electron.IpcMainInvokeEvent) => {
      if (!isStudioFrame(event)) throw new Error('工程窗口不可用')
      return openKnowledgeBrowserStore(dataRoot, process.env)
    }
    ipcMain.handle('desktop:knowledge-list', event => listKnowledgePackages(knowledgeStoreFor(event)))
    ipcMain.handle('desktop:knowledge-read', (event, ref: unknown, document: unknown) =>
      readKnowledgeDocument(knowledgeStoreFor(event), ref, document))
    ipcMain.handle('desktop:knowledge-evidence', (event, ref: unknown, id: unknown) =>
      readKnowledgeEvidence(knowledgeStoreFor(event), ref, id))
    const references = new KnowledgeReferences(dataRoot, () => openKnowledgeBrowserStore(dataRoot, process.env))
    function requireReferenceFrame(event: Electron.IpcMainInvokeEvent): void {
      if (!isStudioFrame(event)) throw new Error('工程窗口不可用')
    }
    ipcMain.handle('desktop:knowledge-reference-list', event => {
      requireReferenceFrame(event)
      return references.list()
    })
    ipcMain.handle('desktop:knowledge-reference-register', async event => {
      requireReferenceFrame(event)
      const owner = window
      if (owner === undefined) return null
      const selected = await dialog.showOpenDialog(owner, { title: '选择本机系列资料目录', properties: ['openDirectory'] })
      const directory = selected.filePaths[0]
      if (selected.canceled || directory === undefined) return null
      requireReferenceFrame(event)
      return references.register(directory)
    })
    ipcMain.handle('desktop:knowledge-reference-search', (event, bundle: unknown, query: unknown) => {
      requireReferenceFrame(event)
      return references.search(bundle, query)
    })
    ipcMain.handle('desktop:knowledge-reference-read', (event, ref: unknown) => {
      requireReferenceFrame(event)
      return references.open(ref)
    })
    ipcMain.handle('desktop:knowledge-reference-pdf', async (event, ref: unknown) => {
      requireReferenceFrame(event)
      const path = await references.originalPdf(ref)
      requireReferenceFrame(event)
      const error = await electron.shell.openPath(path)
      if (error !== '') throw new Error('无法打开 PDF 原件')
    })
    async function projectKnowledge(event: Electron.IpcMainInvokeEvent, change?: unknown): Promise<ProjectKnowledgeView> {
      const projectRoot = buildProjectForSender(event)
      if (projectRoot === undefined || !isStudioFrame(event)) throw new Error('工程窗口不可用')
      if (!acceptingOperations) throw new Error('应用正在退出')
      assertWorkspaceIdle()
      const owner = client
      const coding = owner.snapshot()?.coding
      const hostInstanceId = owner.instanceId
      if (coding === undefined || hostInstanceId === undefined
        || !sameWorkspace(coding.workspaceRoot, projectRoot)) {
        throw new Error('当前工程的开发会话尚未就绪')
      }
      const context = { hostInstanceId, workspaceId: coding.workspaceId, sessionId: coding.sessionId }
      const declaredPart = readProjectDetails(projectRoot)?.hardware?.part.trim()
      const detection = declaredPart === undefined || declaredPart === '' ? detectProjectMcuPart(projectRoot) : undefined
      const detectedPart = detection?.status === 'detected' ? detection.detected : undefined
      const part = declaredPart !== undefined && declaredPart !== '' ? declaredPart : detectedPart?.part
      let view: ProjectKnowledgeView
      if (change === undefined) {
        view = await owner.call('projectKnowledge', { context })
      } else {
        if (typeof change !== 'object' || change === null || !('projectRoot' in change) || change.projectRoot !== projectRoot
          || !('expectedRevision' in change) || !('catalogKey' in change)) throw new Error('工程知识版本选择已失效')
        if (part === undefined || part === '') throw new Error('请先确认检测到的完整料号或登记完整料号')
        const parsed = parseHostParams('projectKnowledge', {
          context, change: { expectedRevision: change.expectedRevision, catalogKey: change.catalogKey, part },
        })
        if (!parsed.ok) throw new Error('无效的工程知识版本选择')
        workspaceBusy = true
        try {
          view = await owner.call('projectKnowledge', parsed.value as { context: typeof context; change: { expectedRevision: number | null; catalogKey: string; part: string } })
        } finally {
          workspaceBusy = false
        }
      }
      if (owner !== client || buildProjectForSender(event) !== projectRoot || !isStudioFrame(event)) throw new Error('当前工程已切换')
      const choices = part ? view.choices.filter(choice => choice.part.toLowerCase() === part.toLowerCase()) : []
      const detected = declaredPart === undefined || declaredPart === ''
        ? (detectedPart === undefined ? undefined : { part: detectedPart.part, source: detectedPart.source })
        : undefined
      const detectionProblem = detection !== undefined && (detection.status === 'conflict' || detection.status === 'missing')
        ? detection.problem
        : undefined
      const problem = view.problem ?? (part === undefined ? detectionProblem ?? '请先在「工程」登记完整料号' : undefined)
      const result: ProjectKnowledgeView = {
        ...view,
        choices,
        ...(detected === undefined ? {} : { detected }),
        ...(problem === undefined ? {} : { problem }),
      }
      if (change !== undefined && result.status === 'bound') syncKnowledgeSkills(projectRoot)
      return result
    }
    ipcMain.handle('desktop:project-knowledge', event => projectKnowledge(event))
    ipcMain.handle('desktop:project-knowledge-set', (event, change: unknown) => {
      if (change === undefined) throw new Error('缺少工程知识版本选择')
      return projectKnowledge(event, change)
    })
    let knowledgeImportActive = false
    ipcMain.handle('desktop:knowledge-import', async (event) => {
      const owner = window
      if (!isStudioFrame(event) || owner === undefined) throw new Error('工程窗口不可用')
      if (knowledgeImportActive) throw new Error('已有知识包正在导入')
      knowledgeImportActive = true
      try {
        const selected = await dialog.showOpenDialog(owner, { title: '选择包含 manifest.json 的系列包目录', properties: ['openDirectory'] })
        const directory = selected.filePaths[0]
        if (selected.canceled || directory === undefined || !isStudioFrame(event)) return { status: 'cancelled' }
        const store = knowledgeStoreFor(event)
        return await importKnowledgePackage(store, directory, async (plan, record) => {
          if (!isStudioFrame(event)) return false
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
          return response === 1 && isStudioFrame(event)
        })
      } finally {
        knowledgeImportActive = false
      }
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
        const requestedPath = input['path']
        if (typeof requestedPath === 'string') assertWorkspaceRootAllowed(requestedPath)
        const entry = typeof requestedPath === 'string'
          ? registry().adopt(requestedPath, workspaceRoot) : typeof input['workspaceId'] === 'string' ? registry().resolveAny(input['workspaceId']) : undefined
        if (entry === undefined) throw new Error('Unknown workspace')
        assertWorkspaceRootAllowed(entry.path)
        // 持久化 ID 来自 workspaces.json；别名与真实路径共享 canonical ID。
        // 必须按 ID 决定是否切 Host，否则 Renderer 会一直等目标 ID。窗口复用仍用 canonical key。
        const activeWorkspaceId = client.snapshot()?.coding?.workspaceId ?? persistedWorkspaceId(workspaceRoot)
        if (entry.workspaceId === activeWorkspaceId) return entry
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
        if (switched !== undefined) shell.moveWindowToProject(switched, workspaceRoot)
        rememberProjectRoot(workspaceRoot)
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
    if (localDsh) {
      try { mkdirSync(appPaths.draftsDir, { recursive: true }) }
      catch (error) { diagnostic('mcu-evidence.drafts-directory-unavailable', diagnosticError(error)) }
    }
    const registry = workspaceRegistry()
    // 旧索引没有 workspaceId；先写回 canonical ID 和全部别名路径，后续启动仍可迁移旧 ID。
    try { registry.persistIndex() }
    catch (error) { diagnostic('workspace.index-migration-failed', diagnosticError(error)) }
    let mappings = new Map<string, string>()
    try { mappings = workspaceIdMappings(registry.workspaceIdentityRows()) }
    catch (error) { diagnostic('workspace.id-migration-failed', diagnosticError(error)) }
    // 单类旧数据迁移失败只记录诊断，不能阻止 Host 启动或其余数据迁移。
    try { migrateSessionStateIds(appPaths.home, mappings) }
    catch (error) { diagnostic('session-state.workspace-id-migration-failed', diagnosticError(error)) }
    try { migratePermissionGrantWorkspaceIds(appPaths.permissionGrantsFile, mappings) }
    catch (error) { diagnostic('permission-grants.workspace-id-migration-failed', diagnosticError(error)) }
    try { migrateMcpTrustWorkspaceIds(appPaths.mcpTrustFile, mappings) }
    catch (error) { diagnostic('mcp-trust.workspace-id-migration-failed', diagnosticError(error)) }
    try {
      for (const problem of migrateKnowledgeWorkspaceIds(appPaths.knowledgeDir, mappings)) {
        diagnostic('knowledge.workspace-id-migration-failed', { reason: problem })
      }
    } catch (error) { diagnostic('knowledge.workspace-id-migration-failed', diagnosticError(error)) }
    loadProjectRoots()
    if (localDsh) await configureLocalDshSession(electron.session.fromPartition(localDshPartition), app.isPackaged
      ? join(process.resourcesPath, 'dsh-desktop') : join(here, '../../..', '.dsh-reference', 'local-dist', 'desktop'))
    // 兼容桌面（--compat-desktop）仍可按工作区读取加密凭据；DSH 模式凭据由 Pi auth.json 管理。
    const stored = localDsh ? undefined : loadCredential(workspaceRoot)
    if (stored !== undefined) {
      cachedApiKey = stored
      client = createClient(sessionMode)
    }
    if (localDsh && process.platform === 'win32') installWindowsApplicationMenu()
    // 先启动 Host，主窗口可以在握手期间加载。
    void client.start().catch((error: unknown) => {
      diagnostic('host.start-failed', diagnosticError(error))
      console.error('HOST_START_FAILED', error instanceof Error ? error.message : String(error))
      pushView()
    })
    window = createWindow()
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
