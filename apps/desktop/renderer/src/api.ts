/** preload 暴露的只读视图与动作；renderer 不接触 Node 或 IPC 细节。 */

import type {
  CodingKnowledgeRequest, CodingKnowledgeResult, DesktopView, FileEntryView, ModelEntryView,
} from '@mcustudio/desktop-protocol'
import type { KnowledgeHardwareTarget, McuPartDetection, ProjectBuildEntry, ProjectDetailsPatch, ProjectDetailsSaveResult, ProjectDetailsSnapshot, ProjectKnowledgeAssociationInput } from '../../src/project-details.js'
import type { KnowledgeLibraryApi, KnowledgeSkillsApi } from '../../src/knowledge-skills-contract.js'
import type { ProjectGeneratorApi } from '../../src/project-generator-contract.js'
import type { ProjectCreationApi, StudioAssetCatalogApi } from '../../src/project-creation-ui.js'
import type { VendorWorkspaceApi } from '../../src/vendor-workspace-contract.js'
import type { VendorSourcesApi } from '../../src/vendor-sources/contract.js'
import type { HardwareViewsApi } from '../../src/hardware-views-contract.js'
import type { BoardImportApi } from '../../src/board-import/preview-contract.js'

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

/** 工程概览页从主进程读取的只读事实；只含工程资料，不含构建或执行参数。 */
export interface ProjectInfo extends Partial<ProjectDetailsSnapshot> {
  readonly root: string
  readonly projectId: string
  readonly displayName?: string
  readonly buildEntries?: readonly ProjectBuildEntry[]
  readonly mcuDetection?: McuPartDetection
  readonly hardwareTargets?: readonly KnowledgeHardwareTarget[]
  readonly projectHook?: { state: 'enabled' | 'disabled' | 'unavailable'; revision?: string }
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
    listFonts(): Promise<readonly string[]>
    setProjectHookEnabled?(input: { projectRoot: string; revision: string; enabled: boolean }): Promise<boolean>
    onProjectConfigChanged(listener: (projectRoot: string) => void): () => void
    saveProjectDetails(input: { projectRoot: string; patch: ProjectDetailsPatch; detailsRevision?: string | null }): Promise<ProjectDetailsSaveResult>
    associateProjectKnowledge(input: ProjectKnowledgeAssociationInput): Promise<void>
    boardImport?: BoardImportApi
    knowledgeSkills: KnowledgeSkillsApi
    knowledgeLibrary: KnowledgeLibraryApi
    vendorSources?: VendorSourcesApi
    projectGenerator: ProjectGeneratorApi
    projectCreation?: ProjectCreationApi
    vendorWorkspace?: VendorWorkspaceApi
    studioAssets?: StudioAssetCatalogApi
    knowledge(input: CodingKnowledgeRequest): Promise<CodingKnowledgeResult>
    hardware: HardwareViewsApi
  }
}

declare global {
  interface Window {
    mcuDesktop: McuDesktopApi
  }
}
