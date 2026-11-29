/** 项目知识库：用户级内容库、工程锁与执行授权。 */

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
  readonly license?: string
  readonly distribution?: 'local_only' | 'distributable'
  readonly integrity: 'protected' | 'docs-only'
  readonly documentsAuthorized: boolean
  readonly executeAuthorized: boolean
  readonly reviewed: boolean
  readonly review?: {
    readonly reviewer: string
    readonly reviewedAt: string
  }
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
  readonly reviewProblem?: string
  readonly lockProblem?: string
}

export interface KnowledgeSkillPinInput {
  readonly projectRoot: string
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
}

export type KnowledgeSkillAuthorizeInput = KnowledgeSkillPinInput & (
  | { readonly execute: boolean }
  | { readonly documents: boolean }
)

export interface KnowledgeSkillRemoveInput {
  readonly projectRoot: string
  readonly skillId: string
  readonly version: string
}

export interface KnowledgeSkillsApi {
  list(): Promise<KnowledgeSkillsView>
  installDirectory(): Promise<KnowledgeSkillsView | null>
  installZip(): Promise<KnowledgeSkillsView | null>
  pin(input: KnowledgeSkillPinInput): Promise<KnowledgeSkillsView>
  unpin(input: { readonly projectRoot: string; readonly skillId: string }): Promise<KnowledgeSkillsView>
  authorize(input: KnowledgeSkillAuthorizeInput): Promise<KnowledgeSkillsView>
  remove(input: KnowledgeSkillRemoveInput): Promise<KnowledgeSkillsView>
  forgetOfflineProject(input: { readonly projectRoot: string; readonly opId: string }): Promise<KnowledgeSkillsView | null>
}
