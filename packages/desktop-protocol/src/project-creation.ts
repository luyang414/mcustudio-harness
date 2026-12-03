/** 新建工程弹窗与 Main 创建服务之间的协议。 */

export type ProjectCreationLibrary = 'HAL' | 'LL' | 'STD'
export type ProjectCreationToolchain = 'MDK-ARM' | 'IAR' | 'EIDE' | 'Makefile' | 'CMake'

export interface ProjectCreationTemplatePin {
  readonly templateId: string
  readonly version: string
  readonly contentFingerprint: string
}

export interface ProjectCreationKnowledgePin {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
}

export interface ProjectCreationContents {
  readonly documents: readonly {
    readonly kind: 'datasheet' | 'reference-manual' | 'manual' | 'other'
    readonly title: string
    readonly version?: string
  }[]
  readonly sdk?: {
    readonly version: string
    readonly root: string
    readonly libraries?: readonly string[]
    readonly toolchains?: readonly string[]
  }
  readonly devicePacks: readonly { readonly id: string; readonly version: string }[]
}

export interface ProjectCreationKnowledgeInfo extends ProjectCreationKnowledgePin {
  readonly title?: string
  readonly license?: string
  readonly distribution?: 'local_only' | 'distributable'
  readonly contents?: ProjectCreationContents
}

export interface ProjectCreationSdkInfo {
  readonly version: string
  readonly root: string
}

export interface ProjectCreationRequest {
  /** The desktop form defaults to true. Older callers may omit the option. */
  readonly initializeGit?: boolean
  readonly parentDirectory: string
  readonly projectName: string
  readonly template: ProjectCreationTemplatePin
  readonly knowledge: ProjectCreationKnowledgePin
  readonly part: string
  readonly package: string
  readonly series?: string
  readonly library: ProjectCreationLibrary
  readonly toolchain: ProjectCreationToolchain
  readonly buildAfterCreate?: boolean
}

export interface ProjectCreationPreview {
  readonly previewId: string
  readonly expiresAt: string
  readonly projectRoot: string
  readonly template: ProjectCreationTemplatePin & { readonly title?: string; readonly skillName: string }
  readonly knowledge: ProjectCreationKnowledgeInfo
  readonly sdk: ProjectCreationSdkInfo
  readonly part: string
  readonly package: string
  readonly library: ProjectCreationLibrary
  readonly toolchain: ProjectCreationToolchain
  readonly planHash: string
  readonly fileCount: number
  readonly files: readonly string[]
  readonly warnings: readonly string[]
}

export type ProjectCreationStage = 'preview' | 'install' | 'generate' | 'verify' | 'config' | 'reference' | 'open'

export interface ProjectCreationProgress {
  readonly previewId: string
  readonly stage: 'install' | 'generate' | 'verify' | 'config' | 'reference'
  readonly message?: string
}

export interface ProjectCreationReceipt {
  readonly projectRoot: string
  readonly template: ProjectCreationTemplatePin & { readonly skillName: string }
  readonly knowledge: ProjectCreationKnowledgeInfo
  readonly sdk: ProjectCreationSdkInfo
  readonly part: string
  readonly package: string
  readonly library: ProjectCreationLibrary
  readonly toolchain: ProjectCreationToolchain
  readonly planHash: string
  readonly files: readonly string[]
  readonly warnings: readonly string[]
  readonly createdAt: string
  readonly buildAfterCreate?: boolean
}

export interface ProjectCreationFailure {
  readonly status: 'failed'
  readonly stage: ProjectCreationStage
  readonly message: string
  readonly projectRoot?: string
  readonly receipt?: ProjectCreationReceipt
}

export type ProjectCreationPreviewResult =
  | { readonly status: 'ok'; readonly preview: ProjectCreationPreview }
  | ProjectCreationFailure

export type ProjectCreationResult =
  | {
    readonly status: 'ok'
    readonly receipt: ProjectCreationReceipt
    readonly warnings: readonly string[]
    readonly gitWarning?: string
    readonly canRetryProjectRules?: true
  }
  | { readonly status: 'cancelled' | 'preview_expired' | 'preview_consumed' | 'target_busy'; readonly message: string }
  | ProjectCreationFailure

export interface ProjectCreationApi {
  preview(input: ProjectCreationRequest): Promise<ProjectCreationPreviewResult>
  create(previewId: string): Promise<ProjectCreationResult>
  cancelPreview(previewId: string): Promise<boolean>
  readReceipt(projectRoot: string): Promise<ProjectCreationReceipt | null>
}
