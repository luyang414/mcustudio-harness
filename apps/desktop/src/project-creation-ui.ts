/** 知识库列表与新建工程表单的数据模型，共用 desktop-protocol 的创建契约。 */
import type { KnowledgeSkillInstallPreview, KnowledgeSkillPin } from './knowledge-skills-contract.js'
import type { VendorCatalogView } from './vendor-sources/contract.js'
import type { ProjectCreationContents, ProjectCreationLibrary, ProjectCreationTemplatePin, ProjectCreationToolchain } from '@mcustudio/desktop-protocol'

export type ProjectCreationKind = 'knowledge' | 'project-template'

export interface StudioAssetSupport {
  readonly series: string
  readonly part: string
  readonly packageName: string
  readonly library: ProjectCreationLibrary
  readonly toolchain: ProjectCreationToolchain
  readonly sdkVersion: string
  readonly devicePack?: string
}

export type StudioAssetContents = ProjectCreationContents

export interface LocalKnowledgeAsset {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
  readonly title?: string
  readonly vendor?: string
  readonly license?: string
  readonly distribution?: 'local_only' | 'distributable'
  readonly target?: Readonly<Record<string, unknown>>
  readonly contents?: StudioAssetContents
}

export interface LocalTemplateAsset {
  readonly templateId: string
  readonly version: string
  readonly contentFingerprint: string
  readonly title?: string
  readonly vendor?: string
  readonly templateKind?: 'starter' | 'reference'
  readonly supports?: readonly StudioAssetSupport[]
}

export interface StudioAssetLocalState {
  readonly knowledge?: readonly LocalKnowledgeAsset[]
  readonly templates?: readonly LocalTemplateAsset[]
}

export interface StudioAssetRow {
  readonly assetId: string
  readonly skillId?: string
  readonly kind: ProjectCreationKind
  readonly version: string
  readonly title: string
  readonly vendor: string
  readonly vendorDisplayName?: string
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
  readonly sourceIds?: readonly string[]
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
} from '@mcustudio/desktop-protocol'

export interface StudioAssetCatalogApi {
  catalog(): Promise<VendorCatalogView | null>
  snapshot(): Promise<VendorCatalogView>
  installed(): Promise<StudioAssetLocalState>
  removeTemplate(input: ProjectCreationTemplatePin): Promise<boolean>
  download(input: KnowledgeSkillPin & { readonly sourceId?: string }):
    Promise<KnowledgeSkillInstallPreview | null>
}

export const MISSING_STUDIO_ASSET_CATALOG = '未添加厂商源，请添加厂商仓库或本地目录。'

export function mergeStudioAssetRows(
  entries: readonly StudioAssetRow[],
  local: StudioAssetLocalState = {},
): StudioAssetRow[] {
  const knowledge = new Map((local.knowledge ?? []).map(row => [`${row.skillId}\u0000${row.version}`, row]))
  const templates = new Map((local.templates ?? []).map(row => [`${row.templateId}\u0000${row.version}`, row]))
  const rows: StudioAssetRow[] = entries.map(entry => {
    const installed = entry.kind === 'knowledge'
      ? knowledge.get(`${entry.skillId ?? entry.assetId}\u0000${entry.version}`)
      : templates.get(`${entry.assetId}\u0000${entry.version}`)
    if (installed === undefined) return { ...entry }
    return {
      ...entry,
      ...(installed.contentFingerprint === entry.contentFingerprint ? { installed: true } : { conflict: true }),
    }
  })
  const known = new Set(rows.map(row => `${row.kind}\u0000${row.kind === 'knowledge' ? row.skillId ?? row.assetId : row.assetId}\u0000${row.version}`))
  for (const row of knowledge.values()) {
    if (known.has(`knowledge\u0000${row.skillId}\u0000${row.version}`)) continue
    rows.push({
      assetId: row.skillId, skillId: row.skillId, kind: 'knowledge', version: row.version,
      title: row.title ?? row.skillId, vendor: row.vendor ?? '其他', contentFingerprint: row.contentFingerprint,
      distribution: row.distribution ?? 'local_only', ...(row.license === undefined ? {} : { license: row.license }),
      tags: [], ...(row.target === undefined ? {} : { target: row.target }),
      ...(row.contents === undefined ? {} : { contents: row.contents }), installed: true, localOnly: true,
    })
  }
  for (const row of templates.values()) {
    if (known.has(`project-template\u0000${row.templateId}\u0000${row.version}`)) continue
    rows.push({
      assetId: row.templateId, kind: 'project-template', version: row.version,
      title: row.title ?? row.templateId, vendor: row.vendor ?? '其他', contentFingerprint: row.contentFingerprint,
      distribution: 'local_only', ...(row.templateKind === undefined ? {} : { templateKind: row.templateKind }),
      tags: [], ...(row.supports === undefined ? {} : { supports: row.supports }), installed: true, localOnly: true,
    })
  }
  return rows.sort((left, right) => left.kind === right.kind
    ? left.vendor.localeCompare(right.vendor) || left.title.localeCompare(right.title) || left.assetId.localeCompare(right.assetId)
      || left.version.localeCompare(right.version, undefined, { numeric: true })
    : left.kind.localeCompare(right.kind))
}
