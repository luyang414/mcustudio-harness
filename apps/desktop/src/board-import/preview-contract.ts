import type { CodingActionContext } from '@agent-desktop/desktop-protocol'
import type { BoardBinding } from '@agent-desktop/desktop-host/knowledge'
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
  readonly selectedTarget?: ProjectBuildTarget
  readonly targetProblem?: string
  readonly componentProblem?: string
  readonly hardware: HardwareDraft | null
  readonly connections: BoardMcuConnections | null
  readonly ready: boolean
  readonly previewToken?: string
  readonly saved?: BoardBinding
  readonly difference?: BoardImportDifference
  readonly previousSnapshotUnavailable?: true
}

interface BoardImportIdentity {
  readonly componentRef: string
  readonly part: string
  readonly packageName: string
  readonly exportedPart: string
  readonly netCount: number
}

interface BoardImportPinState {
  readonly netName: string
  readonly peers: readonly { ref: string; pin: string }[]
}

export interface BoardImportDifference {
  readonly before: BoardImportIdentity
  readonly after: BoardImportIdentity
  readonly pins: readonly {
    readonly physicalPin: string
    readonly before: BoardImportPinState | null
    readonly after: BoardImportPinState | null
  }[]
}

export interface BoardImportDraft {
  readonly id: string
  readonly projectRoot: string
  readonly fileName: string
  readonly sha256: string
  readonly components: readonly Protel2Component[]
  readonly netCount: number
  readonly suggestedComponentRef?: string
  readonly report: {
    readonly fileName: string
    readonly scope: 'project' | 'document' | 'unknown'
  } | null
  readonly review: BoardImportReview
}

type DraftContext = BoardImportContext & { readonly id: string }

export interface BoardImportApi {
  pick(input: BoardImportContext): Promise<BoardImportDraft | null>
  sessionDraft(input: DraftContext & { readonly context: CodingActionContext }): Promise<BoardImportDraft>
  setReport(input: DraftContext & { readonly remove: boolean }): Promise<BoardImportDraft | null>
  review(input: DraftContext & BoardImportFields & ({ readonly confirm: false } | {
    readonly confirm: true; readonly previewToken: string
  })): Promise<BoardImportReview>
  discard(input: { readonly projectRoot: string; readonly id: string }): Promise<void>
}
