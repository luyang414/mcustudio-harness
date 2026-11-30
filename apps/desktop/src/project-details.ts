export interface HardwareDraft {
  part: string
  packageName: string
}

export type McuPartSource = 'project-config' | 'keil-device' | 'iar-device' | 'embedded-skill'

export interface DetectedMcuPart {
  readonly part: string
  readonly source: McuPartSource
  readonly evidence: string
}

export type McuPartDetection =
  | { readonly status: 'detected'; readonly detected: DetectedMcuPart; readonly candidates: readonly DetectedMcuPart[] }
  | { readonly status: 'missing'; readonly problem: string; readonly candidates: readonly DetectedMcuPart[] }
  | { readonly status: 'conflict'; readonly problem: string; readonly candidates: readonly DetectedMcuPart[] }

export interface KnowledgeHardwareTarget {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
  readonly part: string
  readonly packageName: string
}

export interface ProjectDetails {
  hardware?: HardwareDraft
}

export interface ProjectDetailsSnapshot {
  readonly details: ProjectDetails
  readonly detailsRevision?: string | null
}

export type ProjectDetailsSaveResult = ProjectDetails & Pick<ProjectDetailsSnapshot, 'detailsRevision'>

export type ProjectDetailsPatch = { hardware: HardwareDraft }

export const PROJECT_DETAIL_TEXT_LIMIT = 256
