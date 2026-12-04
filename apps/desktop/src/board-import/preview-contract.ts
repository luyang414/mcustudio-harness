import type { Protel2Component } from '../altium-protel2.js'
import type { HardwareDraft, ProjectBuildTarget } from '../project-details.js'
import type { BoardMcuConnections } from './mcu-connections.js'

export interface BoardImportContext {
  readonly projectRoot: string
  readonly detailsRevision: string | null
}

export interface BoardImportFields {
  readonly componentRef: string
  readonly target: ProjectBuildTarget | null
  readonly boardName: string
  readonly boardRevision: string
  readonly scopeConfirmed: boolean
}

export interface BoardImportReview {
  readonly scope: 'unknown' | 'project' | 'document'
  readonly scopeBasis: 'unknown' | 'user-confirmed' | 'project-report' | 'document-report'
  readonly targets: readonly ProjectBuildTarget[]
  readonly targetProblem?: string
  readonly componentProblem?: string
  readonly hardware: HardwareDraft | null
  readonly connections: BoardMcuConnections | null
  readonly ready: boolean
}

export interface BoardImportDraft {
  readonly id: string
  readonly projectRoot: string
  readonly fileName: string
  readonly sha256: string
  readonly components: readonly Protel2Component[]
  readonly netCount: number
  readonly report: {
    readonly fileName: string
    readonly scope: 'project' | 'document' | 'unknown'
  } | null
  readonly review: BoardImportReview
}

type DraftContext = BoardImportContext & { readonly id: string }

export interface BoardImportApi {
  pick(input: BoardImportContext): Promise<BoardImportDraft | null>
  setReport(input: DraftContext & { readonly remove: boolean }): Promise<BoardImportDraft | null>
  review(input: DraftContext & BoardImportFields & { readonly confirm: boolean }): Promise<BoardImportReview>
  discard(input: { readonly projectRoot: string; readonly id: string }): Promise<void>
}
