/** preload 暴露的只读视图与动作；renderer 不接触 Node 或 IPC 细节。 */

import type {
  BuildRecordView, DesktopView, FileEntryView, ModelEntryView, ProjectKnowledgeView,
} from '@agent-desktop/desktop-protocol'
import type { QuitReviewAction, QuitReviewView } from '../../src/quit-review.js'
import type { ProjectDetails, ProjectDetailsPatch } from '../../src/project-details.js'
import type { KnowledgeBrowserApi } from '../../src/knowledge-browser-contract.js'

export interface ApprovalAction {
  readonly hostInstanceId?: string
  readonly runId: string
  readonly approvalId: string
  readonly decision: 'approved' | 'denied'
}

export interface HumanAction {
  readonly hostInstanceId?: string
  readonly runId: string
  readonly decision: 'approved' | 'rejected'
}

export interface RunAction {
  readonly hostInstanceId?: string
  readonly runId: string
}

export interface BuildLogAction {
  readonly hostInstanceId?: string
  readonly runId: string
  readonly executionId: string
}

export interface BuildLogResult {
  readonly stdout: string
  readonly stderr: string
  readonly truncated: boolean
}

export interface ModelConfigInput {
  providerId: string
  modelId: string
  api: string
  baseUrl?: string
  apiKey?: string
  displayName?: string
}

/** 工程概览页从主进程读取的只读事实；不含执行参数或密钥。 */
export interface ProjectBuildConfig {
  readonly id: string
  readonly revision: number
  readonly displayName: string
  readonly entryType: string
  readonly entryPath: string
  readonly workdir: string
  readonly target: string
  readonly toolchain: string
  readonly default: boolean
}

export interface ProjectInfo {
  readonly root: string
  readonly projectId: string
  readonly details?: ProjectDetails
  readonly displayName?: string
  readonly configs?: readonly ProjectBuildConfig[]
  readonly tool?: { readonly path: string; readonly version: string }
  readonly toolError?: string
  readonly externalRoots?: readonly string[]
  readonly configError?: string
}

export interface McuDesktopApi {
  getView(): Promise<DesktopView>
  onView(listener: (view: DesktopView) => void): () => void
  prompt(text: string, hostInstanceId?: string, attachments?: readonly string[]): Promise<boolean>
  decide(input: ApprovalAction): Promise<boolean>
  human(input: HumanAction): Promise<boolean>
  abort(input: RunAction): Promise<boolean>
  switchMode(mode: 'chat' | 'task' | 'coding'): Promise<boolean>
  configureModel(input: ModelConfigInput, hostInstanceId?: string): Promise<boolean>
  createSession(name?: string, hostInstanceId?: string): Promise<string | undefined>
  switchSession(sessionId: string, hostInstanceId?: string): Promise<boolean>
  renameSession(sessionId: string, name: string, hostInstanceId?: string): Promise<boolean>
  removeSession(sessionId: string, hostInstanceId?: string): Promise<boolean>
  listFiles(path?: string, hostInstanceId?: string): Promise<readonly FileEntryView[]>
  readFile(path: string, hostInstanceId?: string): Promise<{ path: string; text: string; truncated: boolean } | undefined>
  revertChanges(hostInstanceId?: string): Promise<{ reverted: readonly string[]; conflicts: readonly string[] }>
  compactContext(instructions?: string, hostInstanceId?: string): Promise<boolean>
  terminalOpen(hostInstanceId?: string): Promise<{ id: string }>
  terminalInput(data: string, hostInstanceId?: string): Promise<boolean>
  terminalResize(cols: number, rows: number, hostInstanceId?: string): Promise<boolean>
  terminalClose(hostInstanceId?: string): Promise<boolean>
  gitStatus(hostInstanceId?: string): Promise<{ status: string; diff: string }>
  searchFiles(query: string, path?: string, hostInstanceId?: string): Promise<{ matches: readonly string[]; truncated: boolean }>
  readCommandOutput(toolCallId: string, hostInstanceId?: string): Promise<{ command: string; exitCode: number | null; stdout: string; stderr: string } | undefined>
  listModels(hostInstanceId?: string): Promise<readonly ModelEntryView[]>
  selectWorkspace(hostInstanceId?: string): Promise<boolean>
  restartHost(): Promise<boolean>
  buildLog(input: BuildLogAction): Promise<BuildLogResult | undefined>
  mcu: {
    projectInfo(): Promise<ProjectInfo>
    saveProjectDetails(input: { projectRoot: string; patch: ProjectDetailsPatch }): Promise<ProjectDetails>
    projectKnowledge(): Promise<ProjectKnowledgeView>
    setProjectKnowledge(input: { projectRoot: string; expectedRevision: number | null; catalogKey: string }): Promise<ProjectKnowledgeView>
    knowledge: KnowledgeBrowserApi
    quitReview: {
      quitState(): Promise<QuitReviewView | null>
      onQuitView(listener: (view: QuitReviewView | null) => void): () => void
      quitAction(id: string, action: QuitReviewAction): Promise<void>
      quitRecord(id: string, operationId: string): Promise<BuildRecordView>
    }
  }
}

declare global {
  interface Window {
    mcuDesktop: McuDesktopApi
  }
}
