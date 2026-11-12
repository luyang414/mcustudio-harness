/** 最小 preload：只暴露视图与动作；参数由主进程用协议再校验一次。 */

import { contextBridge, ipcRenderer } from 'electron'
import type { CodingAction, CodingActionResult, CodingAttachmentRequest, CodingAttachmentResult,
  DesktopView, FileEntryView, ModelEntryView, WorkspaceFileRequest, WorkspaceFileResult } from '@agent-desktop/desktop-protocol'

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
  selectWorkspace: (hostInstanceId?: string): Promise<boolean> =>
    ipcRenderer.invoke('desktop:select-workspace', hostInstanceId) as Promise<boolean>,
  restartHost: (): Promise<boolean> => ipcRenderer.invoke('desktop:host-restart') as Promise<boolean>,
  buildLog: (input: BuildLogAction): Promise<BuildLogResult | undefined> =>
    ipcRenderer.invoke('desktop:build-log', input) as Promise<BuildLogResult | undefined>,
})

if (process.argv.includes('--local-dsh-host')) {
  if (process.isMainFrame && location.protocol === 'dsh-local:' && location.host === 'app') {
    contextBridge.exposeInMainWorld('localDshHost', Object.freeze({
      getView: api.getView,
      onView: api.onView,
      ...(process.argv.includes('--dsh-command-go-profile') ? {
        setCommandGoCredential: (value: string, context: unknown): Promise<boolean> => ipcRenderer.invoke('desktop:dsh-command-go-credential', value, context),
      } : {}),
      userTerminal: (input: unknown): Promise<unknown> => ipcRenderer.invoke('desktop:dsh-terminal', input),
      nativeOpen: (input: unknown): Promise<unknown> => ipcRenderer.invoke('desktop:dsh-native-open', input),
      writeClipboard: (text: string): Promise<boolean> => ipcRenderer.invoke('desktop:dsh-copy-text', text),
      listWorkspaces: () => ipcRenderer.invoke('desktop:dsh-workspaces'),
      pickWorkspace: (context: unknown) => ipcRenderer.invoke('desktop:dsh-pick-workspace', context),
      openWorkspace: (input: unknown) => ipcRenderer.invoke('desktop:dsh-open-workspace', input),
      workspaceFiles: (input: WorkspaceFileRequest): Promise<WorkspaceFileResult> =>
        ipcRenderer.invoke('desktop:workspace-files', input) as Promise<WorkspaceFileResult>,
      codingAttachment: (input: CodingAttachmentRequest): Promise<CodingAttachmentResult> =>
        ipcRenderer.invoke('desktop:coding-attachment', input),
      codingAction: (input: CodingAction): Promise<CodingActionResult> =>
        ipcRenderer.invoke('desktop:coding-action', input) as Promise<{ sessionId: string }>,
    }))
  }
} else {
  contextBridge.exposeInMainWorld('mcuDesktop', api)
}
