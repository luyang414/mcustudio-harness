/**
 * 会话 5 的 UI 合同。正式 IPC 形状由会话 4 的 project-creation 协议提供；
 * 这里保留同构类型，便于独立工作树用测试替身推进，集成时替换为共享协议。
 */
export type ProjectCreationKind = 'knowledge' | 'project-template'

export interface StudioAssetSupport {
  readonly series: string
  readonly part: string
  readonly packageName: string
  readonly library: 'HAL' | 'LL'
  readonly toolchain: 'MDK-ARM' | 'IAR' | 'EIDE' | 'Makefile' | 'CMake'
  readonly sdkVersion: string
  readonly devicePack?: string
}

export interface StudioAssetContents {
  readonly documents: readonly {
    readonly kind: 'datasheet' | 'reference-manual' | 'manual' | 'other'
    readonly title: string
    readonly version?: string
  }[]
  readonly sdk?: { readonly version: string; readonly root: string }
  readonly devicePacks: readonly { readonly id: string; readonly version: string }[]
}

export interface StudioAssetRow {
  readonly assetId: string
  readonly skillId?: string
  readonly kind: ProjectCreationKind
  readonly version: string
  readonly title: string
  readonly vendor: string
  readonly contentFingerprint: string
  readonly distribution: 'local_only' | 'distributable'
  readonly license?: string
  readonly templateKind?: 'starter' | 'reference'
  readonly category?: string
  readonly tags: readonly string[]
  readonly supports?: readonly StudioAssetSupport[]
  readonly target?: Readonly<Record<string, unknown>>
  readonly contents?: StudioAssetContents
  readonly installed?: boolean
  readonly conflict?: boolean
  readonly localOnly?: boolean
}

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

export interface ProjectCreationRequest {
  readonly parentDirectory: string
  readonly projectName: string
  readonly template: ProjectCreationTemplatePin
  readonly knowledge: ProjectCreationKnowledgePin
  readonly part: string
  readonly package: string
  readonly series?: string
  readonly library: 'HAL' | 'LL'
  readonly toolchain: 'MDK-ARM' | 'IAR' | 'EIDE' | 'Makefile' | 'CMake'
}

export interface ProjectCreationPreview {
  readonly previewId: string
  readonly expiresAt: string
  readonly projectRoot: string
  readonly template: ProjectCreationTemplatePin & { readonly title?: string; readonly skillName: string }
  readonly knowledge: ProjectCreationKnowledgePin & {
    readonly title?: string
    readonly license?: string
    readonly distribution?: 'local_only' | 'distributable'
    readonly contents?: StudioAssetContents
  }
  readonly sdk: { readonly version: string; readonly root: string }
  readonly part: string
  readonly package: string
  readonly library: 'HAL' | 'LL'
  readonly toolchain: 'MDK-ARM' | 'IAR' | 'EIDE' | 'Makefile' | 'CMake'
  readonly planHash: string
  readonly fileCount: number
  readonly files: readonly string[]
  readonly warnings: readonly string[]
}

export interface ProjectCreationReceipt {
  readonly projectRoot: string
  readonly template: ProjectCreationTemplatePin & { readonly skillName: string }
  readonly knowledge: ProjectCreationKnowledgePin & {
    readonly title?: string
    readonly license?: string
    readonly distribution?: 'local_only' | 'distributable'
    readonly contents?: StudioAssetContents
  }
  readonly sdk: { readonly version: string; readonly root: string }
  readonly part: string
  readonly package: string
  readonly library: 'HAL' | 'LL'
  readonly toolchain: 'MDK-ARM' | 'IAR' | 'EIDE' | 'Makefile' | 'CMake'
  readonly planHash: string
  readonly files: readonly string[]
  readonly warnings: readonly string[]
  readonly createdAt: string
}

export interface ProjectCreationFailure {
  readonly status: 'failed'
  readonly stage: 'preview' | 'install' | 'generate' | 'verify' | 'config' | 'reference' | 'open'
  readonly message: string
  readonly projectRoot?: string
}

export type ProjectCreationPreviewResult =
  | { readonly status: 'ok'; readonly preview: ProjectCreationPreview }
  | ProjectCreationFailure

export type ProjectCreationResult =
  | { readonly status: 'ok'; readonly receipt: ProjectCreationReceipt; readonly warnings: readonly string[] }
  | { readonly status: 'cancelled' | 'preview_expired' | 'preview_consumed' | 'target_busy'; readonly message: string }
  | ProjectCreationFailure

export interface ProjectCreationApi {
  preview(input: ProjectCreationRequest): Promise<ProjectCreationPreviewResult>
  create(previewId: string): Promise<ProjectCreationResult>
  cancelPreview(previewId: string): Promise<boolean>
  readReceipt(projectRoot: string): Promise<ProjectCreationReceipt | null>
}

export interface StudioAssetCatalogApi {
  catalog(): Promise<readonly StudioAssetRow[]>
}
