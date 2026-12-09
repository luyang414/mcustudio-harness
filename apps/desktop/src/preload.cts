/** 最小 preload：只暴露视图与动作；参数由主进程用协议再校验一次。 */

import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { boardImportPathFromText, isBoardImportPath } from '@mcustudio/desktop-protocol'
import type {
  CodingAction, CodingActionContext, CodingAttachmentRequest, CodingAttachmentResult,
  CodingChangesView, CodingKnowledgeRequest, CodingKnowledgeResult, CodingQuery, CodingQueryResult, CodingTurnChangesDiffResult,
  CodingTurnChangesList, CodingTurnChangesSummaryResult,
  DesktopView, DshCodingActionResult, DshRevertReceipt, DshRevertRequest, FileEntryView, ModelEntryView, ProjectCreationApi, ScopedWorkspaceFileRequest, WorkspaceFileResult } from '@mcustudio/desktop-protocol'
import type { ChatPreferences, DesktopPreferences, EnvironmentPreferences, HiddenModelRef, ModelContextOverride, NotificationPreferences, TerminalPreferences, ThemePreferences } from './preferences.js'
import type { SettingsDocumentRequest, SettingsDocumentResult } from './settings-document.js'
import type { KnowledgeLibraryApi, KnowledgeSkillsApi } from './knowledge-skills-contract.js'
import type { VendorSourcesApi } from './vendor-sources/contract.js'
import type { StudioAssetCatalogApi } from './project-creation-ui.js'
import type { VendorWorkspaceApi } from './vendor-workspace-contract.js'
import type { ProjectGeneratorApi } from './project-generator-contract.js'
import type { HardwareViews, HardwareViewsApi } from './hardware-views-contract.js'
import type { AccountApi } from './account-contract.js'
import { captionLabels, WINDOWS_APPEARANCE_CHANNEL, WINDOWS_MENU_CHANNEL, WINDOWS_TITLEBAR_HEIGHT } from './windows-layout.js'
/** Runtime dependencies are bundled into preload.bundle.cjs before launching the sandbox. */
type CaptionMenuName = 'application' | 'edit'

function boardNetlistPasteText(text: string, file: File): string | undefined {
  if (typeof text !== 'string' || typeof file?.name !== 'string' || !/\.net$/iu.test(file.name)) return undefined
  if (boardImportPathFromText(text) !== undefined) return text
  const clipboardText = text.trim()
  if (clipboardText !== '' && clipboardText !== file.name) return undefined
  try {
    const path = webUtils.getPathForFile(file)
    return isBoardImportPath(path) ? path : undefined
  } catch { return undefined }
}

function installWindowsMenu(): { update(): void; dispose(): void } {
  const host = document.createElement('div')
  host.dataset.windowsMenu = ''
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = `
    :host { position: fixed; top: 0; left: var(--dsh-windows-menu-start, 48px); z-index: 1100;
      height: var(--dsh-windows-titlebar-height); display: flex; align-items: center;
      font-family: var(--dsw-font-family); -webkit-app-region: no-drag; }
    [role=menubar] { display: flex; gap: 2px; }
    button { height: 28px; padding: 0 10px; border: 0; border-radius: 6px;
      background: transparent; color: var(--dsw-alias-label-secondary);
      font: inherit; font-size: 14px; cursor: default; }
    button:hover, button[aria-expanded=true] { background: var(--dsw-alias-interactive-bg-hover);
      color: var(--dsw-alias-label-primary); }
    button:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: -2px; }
    :host-context(html[data-input-modality='pointer']) button:focus-visible { outline-color: transparent; }
  `
  const bar = document.createElement('div')
  bar.setAttribute('role', 'menubar')
  let restoreEditor = (): void => {}
  const rememberEditor = (event: FocusEvent): void => {
    const target = event.composedPath()[0]
    if (!(target instanceof HTMLElement) || target === host || shadow.contains(target)) return
    if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLTextAreaElement)
      && !target.matches('[contenteditable="true"]')) return
    const selection = document.getSelection()
    const ranges = selection === null ? [] : Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange())
    const input = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : undefined
    const start = input?.selectionStart
    const end = input?.selectionEnd
    const direction = input?.selectionDirection
    restoreEditor = () => {
      if (!target.isConnected) return
      target.focus({ preventScroll: true })
      if (input !== undefined && start != null && end != null) input.setSelectionRange(start, end, direction ?? undefined)
      else if (selection !== null && ranges.length > 0) {
        selection.removeAllRanges()
        for (const range of ranges) selection.addRange(range)
      }
    }
  }
  document.addEventListener('focusout', rememberEditor, true)
  const createButton = (name: CaptionMenuName, index: 0 | 1): HTMLButtonElement => {
    const button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('role', 'menuitem')
    button.setAttribute('aria-haspopup', 'menu')
    button.setAttribute('aria-expanded', 'false')
    button.tabIndex = index === 0 ? 0 : -1
    button.addEventListener('pointerdown', (event) => { event.preventDefault() })
    button.addEventListener('mousedown', (event) => { event.preventDefault() })
    const open = async (): Promise<void> => {
      if (button.getAttribute('aria-expanded') === 'true') return
      const rect = button.getBoundingClientRect()
      button.setAttribute('aria-expanded', 'true')
      if (document.activeElement === host) restoreEditor()
      try { await ipcRenderer.invoke(WINDOWS_MENU_CHANNEL, name, rect.left, rect.bottom, document.documentElement.lang) }
      catch (error) { console.error('Desktop caption menu failed', error) }
      finally { button.setAttribute('aria-expanded', 'false') }
    }
    button.addEventListener('click', () => { void open() })
    button.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        const next = buttons[index === 0 ? 1 : 0]
        button.tabIndex = -1
        next.tabIndex = 0
        next.focus()
      } else if (event.key === 'ArrowDown') {
        event.preventDefault()
        void open()
      }
    })
    bar.append(button)
    return button
  }
  const buttons = [createButton('application', 0), createButton('edit', 1)] as const
  shadow.append(style, bar)
  const mount = (): void => {
    if (document.querySelector('[data-shell-overlay]') === null) return
    document.body.append(host)
    observer.disconnect()
  }
  const observer = new MutationObserver(mount)
  observer.observe(document.body, { childList: true, subtree: true })
  mount()
  const update = (): void => {
    const labels = captionLabels(document.documentElement.lang)
    bar.setAttribute('aria-label', labels.menuBar)
    buttons[0].textContent = labels.application
    buttons[1].textContent = labels.edit
  }
  update()
  return {
    update,
    dispose: () => {
      observer.disconnect()
      document.removeEventListener('focusout', rememberEditor, true)
      host.remove()
    },
  }
}

function syncWindowsAppearance(): void {
  if (process.platform !== 'win32') return
  const mark = (): void => {
    const root = document.documentElement
    root.dataset.platform = process.platform
    root.dataset.windowsTitlebar = ''
    root.style.setProperty('--dsh-windows-titlebar-height', `${WINDOWS_TITLEBAR_HEIGHT}px`)
  }
  if ((document.documentElement as HTMLElement | null) !== null) mark()
  const install = (): void => {
    mark()
    const root = document.documentElement
    const menu = installWindowsMenu()
    const probe = document.createElement('span')
    probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;background-color:var(--dsw-specific-sidebar-fill);color:var(--dsw-alias-label-primary)'
    document.body.append(probe)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (context === null) throw new Error('Desktop caption requires a 2D canvas context')
    const nativeColor = (color: string): string => {
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = color
      context.fillRect(0, 0, 1, 1)
      const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data
      return `rgba(${red}, ${green}, ${blue}, ${Number(alpha) / 255})`
    }
    let previous = ''
    const send = (): void => {
      const style = getComputedStyle(probe)
      const color = nativeColor(style.backgroundColor)
      const symbolColor = nativeColor(style.color)
      const values = [root.lang, color, symbolColor]
      const current = JSON.stringify(values)
      if (current === previous) return
      previous = current
      menu.update()
      ipcRenderer.send(WINDOWS_APPEARANCE_CHANNEL, ...values)
    }
    const observer = new MutationObserver(send)
    observer.observe(root, { attributes: true, attributeFilter: ['lang', 'data-windows-titlebar'] })
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style'] })
    observer.observe(document.head, { childList: true, subtree: true, characterData: true })
    document.head.addEventListener('load', send, true)
    window.addEventListener('pagehide', () => {
      observer.disconnect()
      menu.dispose()
      probe.remove()
      document.head.removeEventListener('load', send, true)
    }, { once: true })
    send()
  }
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', install, { once: true })
  else install()
}

export interface ApprovalAction {
  hostInstanceId?: string
  runId: string
  approvalId: string
  decision: 'approved' | 'denied'
}

export interface HumanAction {
  hostInstanceId?: string
  runId: string
  decision: 'approved' | 'rejected'
}

export interface RunAction {
  hostInstanceId?: string
  runId: string
}

export interface BuildLogAction {
  hostInstanceId?: string
  runId: string
  executionId: string
}

export interface BuildLogResult {
  stdout: string
  stderr: string
  truncated: boolean
}

/** 设置页可写偏好补丁；字段白名单与 Main 的 `desktop:dsh-set-preferences` 一致。 */
export interface PreferencesPatch {
  defaultAgentPreset?: 'standard' | 'mcu' | 'knowledge'
  locale?: { preference?: string | null }
  uiTheme?: Partial<ThemePreferences>
  uiConversation?: Partial<{ busyEnter: 'queue' | 'steer' }>
  uiModels?: { hidden?: readonly HiddenModelRef[]; contextOverrides?: readonly ModelContextOverride[] }
  uiTerminal?: Partial<TerminalPreferences>
  uiChat?: Partial<ChatPreferences>
  uiEnvironment?: Partial<EnvironmentPreferences>
  uiNotifications?: Partial<NotificationPreferences>
}

const api = Object.freeze({
  getView: (): Promise<DesktopView> => ipcRenderer.invoke('desktop:get-view') as Promise<DesktopView>,
  onView: (listener: (view: DesktopView) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, view: DesktopView): void => listener(view)
    ipcRenderer.on('desktop:view', handler)
    return () => ipcRenderer.removeListener('desktop:view', handler)
  },
  prompt: (text: string, hostInstanceId?: string, attachments?: readonly string[]): Promise<boolean> =>
    ipcRenderer.invoke('desktop:prompt', text, hostInstanceId, attachments) as Promise<boolean>,
  decide: (input: ApprovalAction): Promise<boolean> =>
    ipcRenderer.invoke('desktop:decide', input) as Promise<boolean>,
  human: (input: HumanAction): Promise<boolean> =>
    ipcRenderer.invoke('desktop:human', input) as Promise<boolean>,
  abort: (input: RunAction): Promise<boolean> => ipcRenderer.invoke('desktop:abort', input) as Promise<boolean>,
  switchMode: (mode: 'chat' | 'task' | 'coding'): Promise<boolean> =>
    ipcRenderer.invoke('desktop:switch-mode', mode) as Promise<boolean>,
  configureModel: (input: {
    providerId: string
    modelId: string
    api: string
    baseUrl?: string
    apiKey?: string
    displayName?: string
  }, hostInstanceId?: string): Promise<boolean> => ipcRenderer.invoke('desktop:configure-model', input, hostInstanceId) as Promise<boolean>,
  createSession: (name?: string, hostInstanceId?: string): Promise<string | undefined> =>
    ipcRenderer.invoke('desktop:create-session', name, hostInstanceId) as Promise<string | undefined>,
  switchSession: (sessionId: string, hostInstanceId?: string): Promise<boolean> =>
    ipcRenderer.invoke('desktop:switch-session', sessionId, hostInstanceId) as Promise<boolean>,
  renameSession: (sessionId: string, name: string, hostInstanceId?: string): Promise<boolean> =>
    ipcRenderer.invoke('desktop:rename-session', sessionId, name, hostInstanceId) as Promise<boolean>,
  removeSession: (sessionId: string, hostInstanceId?: string): Promise<boolean> =>
    ipcRenderer.invoke('desktop:remove-session', sessionId, hostInstanceId) as Promise<boolean>,
  listFiles: (path?: string, hostInstanceId?: string): Promise<readonly FileEntryView[]> =>
    ipcRenderer.invoke('desktop:list-files', path, hostInstanceId) as Promise<readonly FileEntryView[]>,
  readFile: (path: string, hostInstanceId?: string): Promise<{ path: string; text: string; truncated: boolean } | undefined> =>
    ipcRenderer.invoke('desktop:read-file', path, hostInstanceId) as Promise<{ path: string; text: string; truncated: boolean } | undefined>,
  revertChanges: (hostInstanceId?: string): Promise<{ reverted: readonly string[]; conflicts: readonly string[] }> =>
    ipcRenderer.invoke('desktop:revert-changes', hostInstanceId) as Promise<{ reverted: readonly string[]; conflicts: readonly string[] }>,
  compactContext: (instructions?: string, hostInstanceId?: string): Promise<boolean> =>
    ipcRenderer.invoke('desktop:compact-context', instructions, hostInstanceId) as Promise<boolean>,
  terminalOpen: (hostInstanceId?: string): Promise<{ id: string }> =>
    ipcRenderer.invoke('desktop:terminal-open', hostInstanceId) as Promise<{ id: string }>,
  terminalInput: (data: string, hostInstanceId?: string): Promise<boolean> =>
    ipcRenderer.invoke('desktop:terminal-input', data, hostInstanceId) as Promise<boolean>,
  terminalResize: (cols: number, rows: number, hostInstanceId?: string): Promise<boolean> =>
    ipcRenderer.invoke('desktop:terminal-resize', cols, rows, hostInstanceId) as Promise<boolean>,
  terminalClose: (hostInstanceId?: string): Promise<boolean> =>
    ipcRenderer.invoke('desktop:terminal-close', hostInstanceId) as Promise<boolean>,
  gitStatus: (hostInstanceId?: string): Promise<{ status: string; diff: string }> =>
    ipcRenderer.invoke('desktop:git-status', hostInstanceId) as Promise<{ status: string; diff: string }>,
  searchFiles: (query: string, path?: string, hostInstanceId?: string): Promise<{ matches: readonly string[]; truncated: boolean }> =>
    ipcRenderer.invoke('desktop:search-files', query, path, hostInstanceId) as Promise<{ matches: readonly string[]; truncated: boolean }>,
  readCommandOutput: (toolCallId: string, hostInstanceId?: string): Promise<{ command: string; exitCode: number | null; stdout: string; stderr: string } | undefined> =>
    ipcRenderer.invoke('desktop:read-command-output', toolCallId, hostInstanceId) as Promise<{ command: string; exitCode: number | null; stdout: string; stderr: string } | undefined>,
  listModels: (hostInstanceId?: string): Promise<readonly ModelEntryView[]> =>
    ipcRenderer.invoke('desktop:list-models', hostInstanceId) as Promise<readonly ModelEntryView[]>,
  providers: (request: unknown, hostInstanceId?: string): Promise<unknown> =>
    ipcRenderer.invoke('desktop:providers', request, hostInstanceId) as Promise<unknown>,
  selectWorkspace: (hostInstanceId?: string): Promise<boolean> =>
    ipcRenderer.invoke('desktop:select-workspace', hostInstanceId) as Promise<boolean>,
  restartHost: (): Promise<boolean> => ipcRenderer.invoke('desktop:host-restart') as Promise<boolean>,
  buildLog: (input: BuildLogAction): Promise<BuildLogResult | undefined> =>
    ipcRenderer.invoke('desktop:build-log', input) as Promise<BuildLogResult | undefined>,
  mcu: Object.freeze({
    projectInfo: (): Promise<unknown> => ipcRenderer.invoke('desktop:project-info') as Promise<unknown>,
    listFonts: (): Promise<readonly string[]> => ipcRenderer.invoke('desktop:list-fonts') as Promise<readonly string[]>,
    onProjectConfigChanged: (listener: (projectRoot: string) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: unknown): void => {
        if (typeof payload === 'object' && payload !== null && typeof (payload as { projectRoot?: unknown }).projectRoot === 'string') {
          listener((payload as { projectRoot: string }).projectRoot)
        }
      }
      ipcRenderer.on('desktop:project-config-changed', handler)
      return () => ipcRenderer.removeListener('desktop:project-config-changed', handler)
    },
    setProjectHookEnabled: (input: unknown): Promise<boolean> => ipcRenderer.invoke('desktop:project-hook-enable', input),
    saveProjectDetails: (input: unknown): Promise<unknown> => ipcRenderer.invoke('desktop:project-details-save', input) as Promise<unknown>,
    associateProjectKnowledge: (input: unknown): Promise<void> => ipcRenderer.invoke('desktop:project-knowledge-associate', input),
    boardImport: {
      pick: (input: unknown): Promise<unknown> => ipcRenderer.invoke('desktop:board-import-pick', input),
      sessionDraft: (input: unknown): Promise<unknown> => ipcRenderer.invoke('desktop:board-import-session', input),
      setReport: (input: unknown): Promise<unknown> => ipcRenderer.invoke('desktop:board-import-report', input),
      review: (input: unknown): Promise<unknown> => ipcRenderer.invoke('desktop:board-import-review', input),
      discard: (input: unknown): Promise<void> => ipcRenderer.invoke('desktop:board-import-discard', input),
    },
    knowledge: (input: CodingKnowledgeRequest): Promise<CodingKnowledgeResult> => ipcRenderer.invoke('desktop:coding-knowledge', input),
    knowledgeSkills: Object.freeze<KnowledgeSkillsApi>({
      list: () => ipcRenderer.invoke('desktop:knowledge-skills-list'),
      installDirectory: () => ipcRenderer.invoke('desktop:knowledge-skills-install-directory'),
      installZip: () => ipcRenderer.invoke('desktop:knowledge-skills-install-zip'),
      confirmInstall: token => ipcRenderer.invoke('desktop:knowledge-skills-confirm-install', token),
      cancelInstall: token => ipcRenderer.invoke('desktop:knowledge-skills-cancel-install', token),
      pin: input => ipcRenderer.invoke('desktop:knowledge-skills-pin', input),
      unpin: input => ipcRenderer.invoke('desktop:knowledge-skills-unpin', input),
      remove: input => ipcRenderer.invoke('desktop:knowledge-skills-remove', input),
      forgetOfflineProject: input => ipcRenderer.invoke('desktop:knowledge-skills-forget-offline-project', input),
    }),
    knowledgeLibrary: Object.freeze<KnowledgeLibraryApi>({
      list: () => ipcRenderer.invoke('desktop:knowledge-library-list'),
      installDirectory: () => ipcRenderer.invoke('desktop:knowledge-library-install-directory'),
      installZip: () => ipcRenderer.invoke('desktop:knowledge-library-install-zip'),
      confirmInstall: token => ipcRenderer.invoke('desktop:knowledge-library-confirm-install', token),
      cancelInstall: token => ipcRenderer.invoke('desktop:knowledge-library-cancel-install', token),
      remove: input => ipcRenderer.invoke('desktop:knowledge-library-remove', input),
    }),
    vendorSources: Object.freeze<VendorSourcesApi>({
      list: () => ipcRenderer.invoke('desktop:vendor-sources-list'),
      suggestions: () => ipcRenderer.invoke('desktop:vendor-sources-suggestions'),
      pickDirectory: () => ipcRenderer.invoke('desktop:vendor-sources-pick-directory'),
      add: input => ipcRenderer.invoke('desktop:vendor-sources-add', input),
      update: input => ipcRenderer.invoke('desktop:vendor-sources-update', input),
      remove: id => ipcRenderer.invoke('desktop:vendor-sources-remove', id),
      refresh: () => ipcRenderer.invoke('desktop:vendor-sources-refresh'),
    }),
    projectGenerator: Object.freeze<ProjectGeneratorApi>({
      import: input => ipcRenderer.invoke('desktop:project-generator-import', input),
      applyImport: input => ipcRenderer.invoke('desktop:project-generator-apply-import', input),
    }),
    vendorWorkspace: Object.freeze<VendorWorkspaceApi>({
      pickParent: () => ipcRenderer.invoke('desktop:vendor-workspace-pick-parent'),
      create: input => ipcRenderer.invoke('desktop:vendor-workspace-create', input),
    }),
    projectCreation: Object.freeze<ProjectCreationApi>({
      preview: input => ipcRenderer.invoke('desktop:project-creation-preview', input),
      create: previewId => ipcRenderer.invoke('desktop:project-creation-create', { previewId }),
      cancelPreview: previewId => ipcRenderer.invoke('desktop:project-creation-cancel', { previewId }),
      readReceipt: projectRoot => ipcRenderer.invoke('desktop:project-creation-receipt', { projectRoot }),
    }),
    studioAssets: Object.freeze<StudioAssetCatalogApi>({
      catalog: () => ipcRenderer.invoke('desktop:studio-assets-catalog'),
      snapshot: () => ipcRenderer.invoke('desktop:studio-assets-snapshot'),
      installed: () => ipcRenderer.invoke('desktop:studio-assets-installed'),
      removeTemplate: input => ipcRenderer.invoke('desktop:studio-assets-remove-template', input),
      download: input => ipcRenderer.invoke('desktop:studio-assets-download', input),
    }),
    hardware: Object.freeze<HardwareViewsApi>({
      views: (sessionId: string) => ipcRenderer.invoke('desktop:hardware-views', { sessionId }) as Promise<HardwareViews>,
      projectViews: (projectRoot: string) => ipcRenderer.invoke('desktop:hardware-project-views', { projectRoot }) as Promise<HardwareViews>,
      onChanged: (sessionId: string, listener: () => void) => {
        const handler = (_event: Electron.IpcRendererEvent, payload: unknown): void => {
          if (typeof payload === 'object' && payload !== null && (payload as { sessionId?: unknown }).sessionId === sessionId) listener()
        }
        ipcRenderer.on('desktop:hardware-config-changed', handler)
        return () => ipcRenderer.removeListener('desktop:hardware-config-changed', handler)
      },
    }),
  }),
  account: Object.freeze<AccountApi>({
    state: () => ipcRenderer.invoke('desktop:account-state'),
    login: input => ipcRenderer.invoke('desktop:account-login', input),
    register: input => ipcRenderer.invoke('desktop:account-register', input),
    sendMailCode: input => ipcRenderer.invoke('desktop:account-send-mail-code', input),
    validEmailCode: input => ipcRenderer.invoke('desktop:account-valid-email', input),
    forgetPassword: input => ipcRenderer.invoke('desktop:account-forget-password', input),
    updatePassword: input => ipcRenderer.invoke('desktop:account-update-password', input),
    logout: () => ipcRenderer.invoke('desktop:account-logout'),
  }),
})

if (process.argv.includes('--local-dsh-host')) {
  if (process.isMainFrame && location.protocol === 'dsh-local:' && location.host === 'app') {
    const studioDesktop = process.argv.includes('--mcu-studio-shell')
    if (studioDesktop) contextBridge.exposeInMainWorld('mcuDesktop', Object.freeze({ mcu: api.mcu }))
    try {
      const selectionKey = 'dsh.sessions.current'
      const saved = window.localStorage.getItem(selectionKey)
      if (saved === null) {
        const initial = ipcRenderer.sendSync('desktop:dsh-initial-selection') as { sessionId?: string } | undefined
        if (initial?.sessionId !== undefined) window.localStorage.setItem(selectionKey, JSON.stringify({ sessionId: initial.sessionId }))
      } else {
        try {
          const parsed = JSON.parse(saved) as { sessionId?: unknown }
          if (typeof parsed.sessionId === 'string'
            && ipcRenderer.sendSync('desktop:dsh-validate-selection', parsed.sessionId) === false) {
            window.localStorage.removeItem(selectionKey)
          }
        } catch { window.localStorage.removeItem(selectionKey) }
      }
    } catch { /* DSH can still open without a saved selection. */ }
    syncWindowsAppearance()
    contextBridge.exposeInMainWorld('localDshHost', Object.freeze({
      studioDesktop,
      ...(studioDesktop ? { boardNetlistPasteText } : {}),
      getView: api.getView,
      onView: api.onView,
      account: api.account,
      userTerminal: (input: unknown): Promise<unknown> => ipcRenderer.invoke('desktop:dsh-terminal', input),
      nativeOpen: (input: unknown): Promise<unknown> => ipcRenderer.invoke('desktop:dsh-native-open', input),
      sessionExport: (input: unknown): Promise<{ cancelled?: boolean; markdown?: string }> => ipcRenderer.invoke('desktop:dsh-session-export', input),
      getPreferences: (): Promise<DesktopPreferences> =>
        ipcRenderer.invoke('desktop:dsh-preferences') as Promise<DesktopPreferences>,
      settingsDocument: (request: SettingsDocumentRequest): Promise<SettingsDocumentResult> =>
        ipcRenderer.invoke('desktop:dsh-settings-document', request) as Promise<SettingsDocumentResult>,
      codingQuery: (query: CodingQuery): Promise<CodingQueryResult> =>
        ipcRenderer.invoke('desktop:dsh-coding-query', query) as Promise<CodingQueryResult>,
      codingChanges: (): Promise<CodingChangesView> =>
        ipcRenderer.invoke('desktop:dsh-coding-changes') as Promise<CodingChangesView>,
      codingTurnChangesList: (context: CodingActionContext): Promise<CodingTurnChangesList | undefined> =>
        ipcRenderer.invoke('desktop:dsh-turn-changes-list', context) as Promise<CodingTurnChangesList | undefined>,
      codingTurnChangesSummary: (request: CodingActionContext & { seq: number }): Promise<CodingTurnChangesSummaryResult | undefined> =>
        ipcRenderer.invoke('desktop:dsh-turn-changes-summary', request) as Promise<CodingTurnChangesSummaryResult | undefined>,
      codingTurnChangesDiff: (request: CodingActionContext & { seq: number; index: number }): Promise<CodingTurnChangesDiffResult | undefined> =>
        ipcRenderer.invoke('desktop:dsh-turn-changes-diff', request) as Promise<CodingTurnChangesDiffResult | undefined>,
      revertChanges: (request: DshRevertRequest): Promise<DshRevertReceipt> =>
        ipcRenderer.invoke('desktop:dsh-revert-changes', request) as Promise<DshRevertReceipt>,
      setPreferences: (patch: PreferencesPatch): Promise<boolean> =>
        ipcRenderer.invoke('desktop:dsh-set-preferences', patch) as Promise<boolean>,
      setDeveloperToolsEnabled: (enabled: boolean): Promise<boolean> =>
        ipcRenderer.invoke('desktop:dsh-set-developer-tools', enabled) as Promise<boolean>,
      setDefaultPermissionMode: (mode: 'read-only' | 'workspace-write' | 'danger-full-access'): Promise<boolean> =>
        ipcRenderer.invoke('desktop:dsh-set-default-permission', mode) as Promise<boolean>,
      providers: (request: unknown): Promise<unknown> => ipcRenderer.invoke('desktop:providers', request),
      mcp: (request: unknown): Promise<unknown> => ipcRenderer.invoke('desktop:dsh-mcp', request),
      dataStorage: (request: unknown): Promise<unknown> => ipcRenderer.invoke('desktop:dsh-data-storage', request),
      promptTemplates: (request: unknown): Promise<unknown> => ipcRenderer.invoke('desktop:dsh-prompt-templates', request),
      notifications: (request: unknown): Promise<unknown> => ipcRenderer.invoke('desktop:dsh-notifications', request),
      restartHost: (): Promise<boolean> => ipcRenderer.invoke('desktop:host-restart') as Promise<boolean>,
      writeClipboard: (text: string): Promise<boolean> => ipcRenderer.invoke('desktop:dsh-copy-text', text),
      getSessionStates: () => ipcRenderer.invoke('desktop:dsh-session-state'),
      onSessionStateChanged: (listener: (state: unknown) => void): (() => void) => {
        const handler = (_event: Electron.IpcRendererEvent, state: unknown) => listener(state)
        ipcRenderer.on('desktop:dsh-session-state-changed', handler)
        return () => ipcRenderer.removeListener('desktop:dsh-session-state-changed', handler)
      },
      setSessionState: (input: unknown) => ipcRenderer.invoke('desktop:dsh-session-state-set', input),
      renameSavedSession: (input: unknown): Promise<boolean> => ipcRenderer.invoke('desktop:dsh-rename-saved-session', input),
      deleteSession: (sessionId: string): Promise<boolean> => ipcRenderer.invoke('desktop:dsh-delete-session', sessionId),
      listWorkspaces: () => ipcRenderer.invoke('desktop:dsh-workspaces'),
      onWorkspaceCatalogChanged: (listener: () => void): (() => void) => {
        const handler = () => listener()
        ipcRenderer.on('desktop:dsh-workspace-catalog-changed', handler)
        return () => ipcRenderer.removeListener('desktop:dsh-workspace-catalog-changed', handler)
      },
      renameWorkspace: (workspaceId: string, title: string) =>
        ipcRenderer.invoke('desktop:dsh-rename-workspace', workspaceId, title),
      deleteWorkspace: (workspaceId: string) => ipcRenderer.invoke('desktop:dsh-delete-workspace', workspaceId),
      pickWorkspace: (context: unknown) => ipcRenderer.invoke('desktop:dsh-pick-workspace', context),
      openWorkspace: (input: unknown) => ipcRenderer.invoke('desktop:dsh-open-workspace', input),
      onSessionSelected: (listener: (id: string, replacing?: string) => void): (() => void) => {
        const handler = (_event: Electron.IpcRendererEvent, id: string, replacing?: string) => listener(id, replacing)
        ipcRenderer.on('desktop:dsh-select-session', handler)
        return () => ipcRenderer.removeListener('desktop:dsh-select-session', handler)
      },
      workspaceFile: (input: ScopedWorkspaceFileRequest): Promise<WorkspaceFileResult | undefined> =>
        ipcRenderer.invoke('desktop:workspace-files', input) as Promise<WorkspaceFileResult | undefined>,
      onWorkspaceFileTransition: (listener: (workspaceId: string | undefined) => void): (() => void) => {
        const handler = (_event: Electron.IpcRendererEvent, workspaceId: string | undefined) => listener(workspaceId)
        ipcRenderer.on('desktop:dsh-workspace-file-transition', handler)
        return () => ipcRenderer.removeListener('desktop:dsh-workspace-file-transition', handler)
      },
      codingAttachment: (input: CodingAttachmentRequest): Promise<CodingAttachmentResult> =>
        ipcRenderer.invoke('desktop:coding-attachment', input),
      codingAction: (input: CodingAction): Promise<DshCodingActionResult> =>
        ipcRenderer.invoke('desktop:coding-action', input),
    }))
  }
} else {
  contextBridge.exposeInMainWorld('mcuDesktop', api)
}
