/**
 * 会话 5 的 UI 合同。正式 IPC 形状由会话 4 的 project-creation 协议提供；
 * 这里保留同构类型，便于独立工作树用测试替身推进，集成时替换为共享协议。
 */
import type { KnowledgeSkillInstallPreview } from './knowledge-skills-contract.js'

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

export type {
  ProjectCreationApi,
  ProjectCreationContents,
  ProjectCreationFailure,
  ProjectCreationKnowledgeInfo,
  ProjectCreationKnowledgePin,
  ProjectCreationPreview,
  ProjectCreationPreviewResult,
  ProjectCreationReceipt,
  ProjectCreationRequest,
  ProjectCreationResult,
  ProjectCreationSdkInfo,
  ProjectCreationTemplatePin,
} from '@agent-desktop/desktop-protocol'

export interface StudioAssetCatalogApi {
  catalog(): Promise<readonly StudioAssetRow[]>
  download(input: { readonly skillId: string; readonly version: string; readonly contentFingerprint: string }):
    Promise<KnowledgeSkillInstallPreview | null>
}
