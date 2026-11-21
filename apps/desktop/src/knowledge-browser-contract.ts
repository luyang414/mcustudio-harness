import type { DocumentReference, ReferenceBundle, ReferenceDocument, ReferenceMatch } from '@agent-desktop/knowledge-assets/reference-types'

/** JSON responses exposed to the DSH renderer by the knowledge browser. */
export type KnowledgeJson = null | boolean | number | string | readonly KnowledgeJson[] | { readonly [key: string]: KnowledgeJson }

export interface KnowledgePackageRef {
  readonly id: string
  readonly version: string
  readonly content_fingerprint: string
}

export interface KnowledgePackage extends KnowledgePackageRef {
  readonly package?: { readonly title?: string; readonly vendor?: string; readonly family?: string }
  readonly sections?: readonly {
    readonly id: string
    readonly kind: 'system' | 'peripheral'
    readonly files: readonly string[]
    readonly coverage: 'partial' | 'complete'
  }[]
  readonly evidence_file?: string
  readonly notice?: string
  readonly distribution: { readonly status: 'distributable' | 'local_only' }
}

export type KnowledgeDocument =
  | { readonly format: 'json'; readonly data: KnowledgeJson }
  | { readonly format: 'text'; readonly text: string }

export interface KnowledgeEvidence {
  readonly evidence: {
    readonly source_ref: string
    readonly locator: string
    readonly anchor?: string
    readonly review?: string
  }
  readonly source: { readonly title?: string; readonly version?: string } | null
  readonly original: { readonly available: boolean }
}

export type KnowledgeImport =
  | { readonly status: 'installed' | 'reused'; readonly ref: KnowledgePackageRef }
  | { readonly status: 'cancelled' }

export interface KnowledgeBrowserApi {
  list(): Promise<readonly KnowledgePackage[]>
  read(ref: KnowledgePackageRef, document: string): Promise<KnowledgeDocument>
  evidence(ref: KnowledgePackageRef, id: string): Promise<KnowledgeEvidence>
  importPackage(): Promise<KnowledgeImport>
  referenceBundles(): Promise<readonly ReferenceBundle[]>
  registerReferences(): Promise<ReferenceBundle | null>
  searchReferences(bundle: string, query: string): Promise<readonly ReferenceMatch[]>
  readReference(ref: DocumentReference): Promise<ReferenceDocument>
  openReferencePdf(ref: DocumentReference): Promise<void>
}
