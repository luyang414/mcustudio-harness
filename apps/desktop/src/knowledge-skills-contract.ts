/** 项目知识库：用户级内容库与工程锁。 */
import type { ProjectCreationContents } from '@agent-desktop/desktop-protocol'

export interface KnowledgeTarget {
  readonly domain: string
  readonly vendor: string
  readonly subject: string
}

export interface KnowledgeSkillPin {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
}

export interface KnowledgeSkillView {
  readonly skillId: string
  readonly version: string
  readonly title?: string
  readonly contentFingerprint: string
  readonly packageId?: string
  readonly domain?: string
  readonly target?: Record<string, unknown>
  readonly capabilities?: readonly string[]
  readonly generator?: {
    readonly runtime: 'node'
    readonly entry: string
    readonly protocol: 'project-generate/1'
    readonly engineVersion: string
    readonly entrySha256: string
    readonly profiles: readonly string[]
    readonly data: string
  }
  readonly distribution?: 'local_only' | 'distributable'
  readonly pinned: boolean
  readonly installedAt: string
  readonly problem?: string
}

export interface KnowledgeSkillsView {
  readonly installed: readonly KnowledgeSkillView[]
  readonly project: readonly KnowledgeSkillPin[]
  readonly targets: readonly KnowledgeTarget[]
  readonly offlineProjects?: readonly {
    readonly opId: string
    readonly projectRoot: string
    readonly pins: readonly KnowledgeSkillPin[]
  }[]
  readonly recoveryProblem?: string
  readonly lockProblem?: string
}

export interface KnowledgeDocumentView {
  readonly kind: 'datasheet' | 'reference-manual' | 'manual' | 'other'
  readonly title: string
  readonly version?: string
}

export interface KnowledgeContentsView {
  readonly documents: readonly KnowledgeDocumentView[]
  readonly sdk?: NonNullable<ProjectCreationContents['sdk']>
  readonly devicePacks: readonly { readonly id: string; readonly version: string }[]
}

export interface KnowledgeSkillInstallPreview {
  readonly token: string
  readonly source: 'directory' | 'zip' | '7z' | 'download'
  readonly title: string
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint?: string
  readonly packageId?: string
  readonly target?: string
  readonly parts?: readonly string[]
  readonly capabilities: readonly string[]
  readonly license?: string
  readonly distribution?: 'local_only' | 'distributable'
  readonly contents?: KnowledgeContentsView
}

export interface KnowledgeSkillPinInput {
  readonly projectRoot: string
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
}

export interface KnowledgeSkillRemoveInput {
  readonly projectRoot: string
  readonly skillId: string
  readonly version: string
}

export interface KnowledgeSkillsApi {
  list(): Promise<KnowledgeSkillsView>
  installDirectory(): Promise<KnowledgeSkillInstallPreview | null>
  installZip(): Promise<KnowledgeSkillInstallPreview | null>
  confirmInstall(token: string): Promise<KnowledgeSkillsView>
  cancelInstall(token: string): Promise<void>
  pin(input: KnowledgeSkillPinInput): Promise<KnowledgeSkillsView>
  unpin(input: { readonly projectRoot: string; readonly skillId: string }): Promise<KnowledgeSkillsView>
  remove(input: KnowledgeSkillRemoveInput): Promise<KnowledgeSkillsView>
  forgetOfflineProject(input: { readonly projectRoot: string; readonly opId: string }): Promise<KnowledgeSkillsView | null>
}

export interface KnowledgeCatalogRelease extends KnowledgeSkillPin {
  readonly title: string
  readonly vendor: string
  readonly series: string
  readonly parts: readonly string[]
  readonly capabilities: readonly string[]
  readonly license: string
  readonly bytes: number
}

export interface KnowledgeCatalogView {
  readonly releases: readonly KnowledgeCatalogRelease[]
  readonly problem?: string
}

export interface KnowledgeLibraryApi extends Pick<KnowledgeSkillsApi, 'list' | 'installDirectory' | 'installZip' | 'confirmInstall' | 'cancelInstall'> {
  catalog(): Promise<KnowledgeCatalogView>
  download(input: KnowledgeSkillPin): Promise<KnowledgeSkillInstallPreview | null>
  remove(input: KnowledgeSkillPin): Promise<KnowledgeSkillsView | null>
}
